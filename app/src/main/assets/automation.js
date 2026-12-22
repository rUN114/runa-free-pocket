function runPocketTask(task) {
  'use strict';
  const D = PocketDomain;
  let finished = false, busy = false, clickedGet = false, ordered = false, lastNotice = '';
  let authChecked = false;
  let fabItemOwnership = null;
  let fabCheckoutOfferId;
  let vaultSessionObserved = false;
  let vaultAccountName = "";
  const send = (type, data = {}) => PocketStore.postMessage(JSON.stringify({nonce: task.nonce, type, path: location.pathname, ...data}));
  const finish = (type, data) => { if (!finished) { finished = true; send(type, data); } };
  const notice = text => { if (text !== lastNotice) { lastNotice = text; send('waiting', {message: text}); } };
  const visible = el => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const label = el => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  function licenseText(control) {
    if (control.tagName === 'SELECT') return control.selectedOptions[0]?.textContent || '';
    return label(control);
  }
  const buttons = scope => [...scope.querySelectorAll('button, a[role="button"]')].filter(visible);
  const requestedActions = new Set(), permittedActions = new Set();
  let selectedFabTier = "";
  PocketStore.onmessage = event => {
    let reply;
    try { reply = JSON.parse(event.data); } catch { return; }
    if (reply.nonce !== task.nonce || reply.type !== 'actionPermit') return;
    if (reply.error) { finish('error', {message: reply.error}); return; }
    if (requestedActions.has(reply.stage)) {
      permittedActions.add(reply.stage);
      if (reply.stage === 'product') {
        task.productPermitted = true;
        if (reply.fabTierVerified === true) task.fabTierVerified = true;
      }
    }
  };
  function requestAction(stage, button, beforeClick, evidence = {}) {
    if (permittedActions.delete(stage)) {
      beforeClick();
      button.click();
      if (stage === 'submit') send('ordered');
    } else if (!requestedActions.has(stage)) {
      requestedActions.add(stage);
      const identity = task.item?.vault ? {vaultSku: task.item.vaultSku, accountId: task.accountId} : {};
      send('actionReady', {stage, fabTier: selectedFabTier, ...identity, ...evidence});
    }
  }
  async function json(url, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const credentials = new URL(url, location.href).origin === location.origin ? 'include' : 'omit';
      const options = {credentials, headers: {Accept: 'application/json'}, signal: controller.signal};
      if (body !== undefined) {
        const cookie = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('egs-csrf='));
        if (!cookie || credentials !== 'include') throw new Error('Epic 官网页面授权尚未准备好，请重新连接。');
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.headers['x-csrf-token'] = decodeURIComponent(cookie.slice('egs-csrf='.length));
        options.body = JSON.stringify(body);
      }
      const response = await fetch(url, options);
      if (!response.ok) throw new Error('请求失败 HTTP ' + response.status + '；请确认登录或完成网页验证');
      return await response.json();
    } finally { clearTimeout(timeout); }
  }
  async function discover() {
    let items;
    if (task.category === 'fab') {
      items = D.parseFab(await json('/i/blades/free_content_blade'));
      await Promise.all(items.map(async item => {
        if (item.cover) return;
        try { Object.assign(item, D.fabDetail(await json('/i/listings/' + item.id))); }
        catch { item.mediaError = '素材图片暂未能读取，可在官方页面查看'; }
      }));
    } else if (task.category === 'android') {
      items = D.parseMobile(await json('https://egs-platform-service.store.epicgames.com/api/v2/public/discover/home?count=10&country=' + task.country + '&locale=en&platform=android&start=0&store=EGS'));
    } else throw new Error('此网页任务不支持该活动分类');
    finish('catalogue', {items});
  }
  async function fabLibrary() {
    const me = await json('/i/users/me');
    if (!me || typeof me !== 'object') throw new Error('Fab 登录状态无法确认');
    if (task.accountId && me.uid !== task.accountId) throw new Error('Fab 账号已变化，请返回列表并重新核实账号');
    const owned = new Set(), cursors = new Set(), tiersByListing = new Map();
    let url = '/i/library/search?count=100&source=acquired';
    for (let page = 0; page < 200; page++) {
      const data = await json(url);
      if (!Array.isArray(data.results)) throw new Error('Fab 素材库格式已变化，无法确认拥有状态');
      for (const entry of data.results) {
        const listingId = entry?.listing?.uid;
        if (typeof listingId !== 'string' || !listingId.trim())
          throw new Error('Fab 素材库缺少商品标识，暂不能判断拥有状态');
        owned.add(listingId);
        const licenses = entry.entitlement?.licenses;
        if (!Array.isArray(licenses)) continue;
        const tiers = licenses.filter(license => license?.group?.slug === 'standard' &&
          (license.slug === 'personal' || license.slug === 'professional')).map(license => license.slug);
        if (tiers.length) tiersByListing.set(listingId, [...new Set([...(tiersByListing.get(listingId) || []), ...tiers])]);
      }
      const next = data.cursors?.next;
      if (!next) {
        if (data.results.length === 100 && !data.cursors) throw new Error('素材库缺少分页信息，暂不能判定未拥有');
        if (typeof me.uid !== 'string' || !me.uid) throw new Error('Fab 账号标识缺失，无法安全绑定领取记录');
        return {owned, tiersByListing, accountId: me.uid, displayName: me.displayName || me.username || me.sellerName || 'Fab 账号'};
      }
      if (cursors.has(next)) throw new Error('素材库分页重复，暂不能确认拥有状态');
      cursors.add(next);
      url = '/i/library/search?count=100&source=acquired&cursor=' + encodeURIComponent(next);
    }
    throw new Error('素材库分页数量超出本次核实范围');
  }
  async function fabOwnership() {
    const library = await fabLibrary();
    return {owned: library.owned.has(task.item.id), fabOwnedTiers: library.tiersByListing.get(task.item.id) || []};
  }
  async function auth() {
    if (task.category === 'fab' && location.hostname === 'www.fab.com') {
      if (authChecked) return;
      authChecked = true;
      try {
        const me = await json('/i/users/me');
        if (!me || typeof me !== 'object' || Array.isArray(me)) throw new Error('Fab 登录状态无法确认');
        finish('authenticated', {displayName: me.displayName || me.username || me.sellerName || 'Fab 账号'});
      } catch { notice('请完成 Fab 官方登录及首次协议，完成后将自动刷新并同步素材库'); }
      return;
    }
    if (task.category !== 'fab' && location.hostname === 'www.epicgames.com' && location.pathname === '/id/api/redirect') {
      try {
        const data = JSON.parse(document.body.innerText);
        if (typeof data.authorizationCode === 'string' && /^[a-zA-Z0-9_-]{16,1024}$/.test(data.authorizationCode)) {
          finish('authorized', {code: data.authorizationCode});
        } else notice('未取得库存授权，请在官方登录页面完成账号验证');
      } catch { notice('正在等待 Epic 官方授权完成'); }
    }
  }
  function productScope() {
    const main = document.querySelector('main');
    if (!main) return null;
    const heading = main.querySelector('h1');
    if (!heading || !visible(heading)) return null;
    return main;
  }
  function epicCta(scope) {
    // This product's explicit CTA takes precedence over recommendation cards.
    const exact = scope.querySelector('button[data-testid="purchase-cta-button"]');
    if (exact && visible(exact)) return exact;
    // New layouts put the product action beside the main heading, before recommendations.
    const h1 = scope.querySelector('h1');
    let parent = h1.parentElement;
    for (let depth = 0; parent && parent !== scope && depth < 5; depth++, parent = parent.parentElement) {
      const candidates = buttons(parent).filter(b => D.labels.claim.test(label(b)) || D.labels.owned.test(label(b)));
      if (candidates.length === 1) return candidates[0];
    }
    // The current mobile layout separates the purchase card from the title header.
    // Pair the action with this product's Wishlist control, and refuse ambiguous cards.
    const actions = new Set();
    for (const section of scope.querySelectorAll('section')) {
      const controls = buttons(section);
      if (!controls.some(button => D.labels.wishlistAnchor.test(label(button)))) continue;
      const candidates = controls.filter(button => D.labels.claim.test(label(button)) || D.labels.owned.test(label(button)));
      if (candidates.length === 1) actions.add(candidates[0]);
    }
    return actions.size === 1 ? [...actions][0] : null;
  }
  async function checkoutDigest(url) {
    const checkout = new URL(url, location.href);
    const tokens = checkout.searchParams.getAll('purchaseToken');
    if (checkout.origin !== 'https://store.epicgames.com' || checkout.pathname !== '/checkout' || tokens.length !== 1 || !tokens[0]) return '';
    const bytes = new TextEncoder().encode(tokens[0]);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  // Observe the official purchase session initiated by the product CTA. We never create the session or expose its token.
  function observeVaultCheckout() {
    const originalFetch = window.fetch;
    window.fetch = async function(input, options) {
      const url = new URL(typeof input === 'string' ? input : input.url || input, location.href);
      if (!clickedGet || vaultSessionObserved || url.origin !== location.origin ||
          url.pathname !== '/proxy/api/purchase/session') return originalFetch.call(this, input, options);
      let matching = false;
      try {
        const method = options?.method || input.method;
        if (method?.toUpperCase() === 'POST') {
          const body = options?.body ?? (typeof input.clone === 'function' ? await input.clone().text() : '');
          const lines = JSON.parse(body).lineOffers;
          const [sandboxId, offerId] = task.item.vaultSku.split(':');
          matching = Array.isArray(lines) && lines.length === 1 && lines[0].sandboxId === sandboxId &&
            lines[0].offerId === offerId && lines[0].quantity === 1 && !lines[0].giftId && !lines[0].isProductBundle;
        }
      } catch { notice('无法读取官网结算商品'); }
      const response = await originalFetch.call(this, input, options);
      if (!matching || !response.ok) { notice('官网结算商品未能匹配'); return response; }
      try {
        const data = await response.clone().json();
        const digest = await checkoutDigest(data.checkoutUrl);
        if (digest) {
          vaultSessionObserved = true;
          send('vaultCheckout', {vaultSku:task.item.vaultSku, accountId:task.accountId, checkoutDigest:digest});
        } else notice('官网结算凭证尚未核实');
      } catch { notice('无法核实官网结算会话，请查看官方页面。'); }
      return response;
    };
  }
  function productPath(url) {
    return new URL(url).pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, '');
  }
  function vaultSku(scope) {
    const heading = scope.querySelector('h1');
    if (!heading || label(heading) !== task.item.title) return '';
    const matches = new Set();
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      let product;
      try { product = JSON.parse(script.textContent); } catch { continue; }
      if (product?.['@type'] !== 'Product' || product.name !== task.item.title ||
          typeof product.sku !== 'string' || !/^[a-f0-9]{32}:[a-f0-9]{32}$/.test(product.sku) ||
          typeof product.url !== 'string') continue;
      const url = new URL(product.url);
      if (url.origin === 'https://store.epicgames.com' && productPath(url) === productPath(task.item.url)) matches.add(product.sku);
    }
    return matches.size === 1 ? [...matches][0] : '';
  }
  async function verifyVaultAccount() {
    const me = await json('/proxy/api/account');
    if (!task.accountId || me?.id !== task.accountId) throw new Error('Epic 官网登录账号与应用账号不一致，请重新连接账号。');
    vaultAccountName = typeof me.displayName === 'string' ? me.displayName.trim() : '';
  }
  async function readVaultOffer(sku, checkPrice) {
    await verifyVaultAccount();
    const [sandboxId, offerId] = sku.split(':');
    const offers = [{sandboxId, offerId}];
    const data = await json('/proxy/api/purchase/offer-entitlements', {offers});
    const row = Array.isArray(data?.results) && data.results.length === 1 ? data.results[0] : null;
    if (row?.sandboxId !== sandboxId || row?.offerId !== offerId || !['OWNED', 'AVAILABLE'].includes(row.status))
      throw new Error('Epic 真实商品拥有状态无法确认，请重新同步。');
    if (row.status !== 'OWNED' && checkPrice) {
      const data = await json('/proxy/api/purchase/bulk-pricing', {offers, country:task.country, locale:'en-US'});
      const price = data?.pricing?.[sku];
      const expires = Date.parse(price?.discount?.discountEndDate);
      if (price?.price?.rawPrice !== 0 || price?.price?.type !== 'CLAIM' ||
          price?.discount?.discountAmountDisplay !== '-100%' || !Number.isFinite(expires) || expires <= Date.now())
        throw new Error('Epic 未确认该商品当前限时免费，已停止自动领取。');
    }
    await verifyVaultAccount();
    return row.status === 'OWNED' ? 'owned' : 'unowned';
  }
  async function inspectVaultProduct(scope) {
    const sku = vaultSku(scope);
    if (!sku) { if (task.mode === 'claim') notice('正在等待神秘游戏的真实商品编号'); return; }
    if (task.item.vaultSku && task.item.vaultSku !== sku && (task.mode !== 'check' || !task.item.cached))
      throw new Error('神秘游戏真实商品编号已变化，请刷新活动。');
    if (task.mode === 'check') {
      const status = await readVaultOffer(sku, false);
      finish('result', {status, vaultSku:sku, accountId:task.accountId});
      return;
    }
    // The product page's quick-purchase flow may finish without opening a checkout frame.
    if (clickedGet) {
      const cta = epicCta(scope) || buttons(scope).find(button => D.labels.owned.test(label(button)));
      if (cta && D.labels.owned.test(label(cta))) {
        const status = await readVaultOffer(sku, false);
        if (status === 'owned') finish('result', {status, vaultSku:sku, accountId:task.accountId});
      }
      return;
    }
    if (requestedActions.has('product') && !permittedActions.has('product')) return;
    const cta = epicCta(scope);
    if (!cta) { notice('正在等待神秘游戏主按钮'); return; }
    // Re-read the exact offer and price after the durable permit and before the click.
    const status = await readVaultOffer(sku, true);
    if (status === 'owned') { finish('result', {status, vaultSku:sku, accountId:task.accountId}); return; }
    if (vaultSku(scope) !== sku || epicCta(scope) !== cta || !visible(cta) ||
        !D.labels.claim.test(label(cta)) || cta.disabled) { notice('官网暂未显示可领取按钮，请查看商品页面'); return; }
    requestAction('product', cta, () => { observeVaultCheckout(); clickedGet = true; notice('正在打开官方零元结算'); });
  }
  async function inspectProduct() {
    if (productPath(location.href) !== productPath(task.item.url)) return;
    const scope = productScope();
    if (!scope) return;
    if (task.item.vault) { await inspectVaultProduct(scope); return; }
    if (task.category === 'fab') {
      if (clickedGet) {
        const currentLicense = scope.querySelector('#license-select');
        if (currentLicense && D.fabTier(licenseText(currentLicense)) !== task.fabTier) {
          finish('licenseInvalidated'); return;
        }
        // Fab closes its checkout on success and replaces Buy now with this library link.
        // It only requests a fresh acquired-library check; the link does not prove ownership.
        const libraryLink = [...scope.querySelectorAll('a[href]')].find(link => visible(link) &&
          D.labels.viewInLibrary.test(label(link)) && new URL(link.href, location.href).pathname === '/library');
        if (libraryLink) finish('checkoutComplete');
        return;
      }
      if (fabItemOwnership === null) fabItemOwnership = await fabOwnership();
      if (fabItemOwnership.owned) { finish('result', {status: 'owned', fabOwnedTiers: fabItemOwnership.fabOwnedTiers}); return; }
      if (task.mode === 'check') { finish('result', {status: 'unowned'}); return; }
      // Read the offer before asking for permission and again before using it.
      if (requestedActions.has('product') && !permittedActions.has('product')) return;
      const current = D.parseFab(await json('/i/blades/free_content_blade'));
      if (!current.some(x => x.id === task.item.id)) { finish('result', {status: 'expired', message: '该素材已不在限时免费活动中'}); return; }
      const buy = buttons(scope).find(b => D.labels.fabBuy.test(label(b)));
      const freeLabel = /-100%|100% off/i.test(scope.innerText) && /\bfree\b|免费/i.test(scope.innerText);
      if (!buy || !freeLabel) { notice('未能确认当前素材免费；请查看官方页面后手动处理'); return; }
      const license = scope.querySelector('#license-select');
      if (!task.fabTier || !license || !visible(license)) {
        notice('未找到明确的 Fab 许可选择控件，请检查设置和官方页面；未点击领取');
        return;
      }
      const selectedLicense = licenseText(license);
      const chosen = D.fabTier(selectedLicense);
      if (chosen !== task.fabTier) {
        if (license.getAttribute('aria-expanded') !== 'true') license.click();
        const options = [...document.querySelectorAll('[role="option"]')].filter(option => visible(option) &&
          option.getAttribute('aria-disabled') !== 'true' && D.fabTier(label(option)) === task.fabTier);
        if (options.length === 1) options[0].click();
        notice('正在选择 Fab ' + task.fabTier + ' 许可；选择确认后才继续');
        return;
      }
      if (!/-100%|100% off/i.test(selectedLicense) || !/\bfree\b|免费/i.test(selectedLicense)) {
        notice('所选许可档位未明确显示限时免费，未打开结算');
        return;
      }
      selectedFabTier = chosen;
      requestAction('product', buy, () => { clickedGet = true; });
      notice('正在打开 Fab 零元结算；首次使用如出现许可协议，请阅读并确认');
    } else {
      const cta = epicCta(scope);
      if (!cta) { notice('正在等待商品主按钮；若网页要求登录或验证，请先完成'); return; }
      const text = label(cta);
      if (D.labels.owned.test(text)) { finish('result', {status: 'owned'}); return; }
      if (!D.labels.claim.test(text)) {
        if (D.labels.unavailable.test(text)) finish('result', {status: 'expired', message: '该商品当前无法免费领取'});
        return;
      }
      if (task.mode === 'check') { finish('result', {status: 'unowned'}); return; }
      if (!clickedGet && !cta.disabled) requestAction('product', cta, () => {
        clickedGet = true;
        notice('正在打开官方结算。若出现验证码请在网页完成；当前尚未确认领取成功。');
      });
    }
  }
  async function fabListingOfferId() {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(task.item.id)) return null;
    const listing = await json('/i/listings/' + task.item.id);
    if (listing?.uid !== task.item.id || !Array.isArray(listing.licenses)) return null;
    const tiers = listing.licenses.filter(license => license?.slug === task.fabTier);
    if (tiers.length !== 1) return null;
    const offerId = tiers[0].offerId;
    if (typeof offerId !== 'string' || !/^[0-9a-f]{32}$/i.test(offerId)) return null;
    const normalized = offerId.toLowerCase();
    const matching = listing.licenses.filter(license =>
      typeof license?.offerId === 'string' && license.offerId.toLowerCase() === normalized);
    return matching.length === 1 ? normalized : null;
  }
  async function checkout() {
    if (finished || task.mode !== 'claim') return;
    const inPaymentFrame = location.hostname === 'www.epicgames.com' && location.pathname.startsWith('/payment/');
    const inStoreCheckout = location.hostname === 'store.epicgames.com' && location.pathname === '/checkout';
    const inFabCheckout = location.hostname === 'www.fab.com' && location.pathname === '/payment/web/purchase';
    const scope = (inPaymentFrame || inStoreCheckout || inFabCheckout) ? document.body : [...document.querySelectorAll('[role="dialog"], dialog')].find(visible);
    if (!scope) return;
    const heading = [...scope.querySelectorAll('h1,h2,h3')].find(el => visible(el) &&
      D.labels.receiptDone.test(label(el)));
    const receiptText = scope.innerText.replace(/\s+/g, ' ');
    const currentReceipt = D.labels.receiptAllYours.test(receiptText) && D.labels.receiptThanks.test(receiptText) &&
      buttons(scope).some(button => D.labels.continueBrowsing.test(label(button)));
    if (heading || currentReceipt) { finish('checkoutComplete'); return; }
    if (ordered) return;
    const candidates = buttons(scope).filter(b => D.labels.submitOrder.test(label(b)));
    if (candidates.length !== 1) return;
    const submit = candidates[0];
    const addToLibrary = submit && /^(add to library|加入库|添加到库)$/i.test(label(submit));
    if (task.category === 'fab') {
      const orderLicense = scope.querySelector('#license-select');
      let orderTier = orderLicense ? D.fabTier(licenseText(orderLicense)) : D.fabCheckoutTier(scope.innerText);
      const url = new URL(location.href);
      const offers = url.searchParams.getAll('offers');
      const offer = offers.length === 1 && /^1-[0-9a-f]{32}-([0-9a-f]{32})--$/i.exec(offers[0]);
      if (!inFabCheckout || url.origin !== 'https://www.fab.com' || !task.accountId || !task.fabTierVerified ||
          !offer || url.searchParams.getAll('merchantGroup').join() !== 'UE_MKT') {
        notice('无法确认 Fab 商品报价或许可，请核实官网订单');
        return;
      }
      if (fabCheckoutOfferId === undefined) {
        fabCheckoutOfferId = await fabListingOfferId();
        return;
      }
      if (offer[1].toLowerCase() !== fabCheckoutOfferId) {
        notice('Fab 结算报价与选中商品或档位不符，已暂停');
        return;
      }
      if (!orderLicense && !orderTier && addToLibrary &&
          !/\b(?:licen[sc]e|personal|professional)\b|许可|授权|个人|专业/i.test(scope.innerText) &&
          D.zeroFreeCheckout(scope.innerText) === true) orderTier = task.fabTier;
      if (!task.fabTier || !task.fabTierVerified || orderTier !== task.fabTier) {
        notice('商品页许可尚未确认，或结算许可缺失、不明确、与所选档位不一致；已暂停自动提交');
        return;
      }
    }
    if (submit.disabled) return;
    const totalState = D.totalState(scope.innerText, task.item.title);
    let free = null;
    if (totalState === 'zero') free = true;
    else if (totalState === 'nonzero') free = false;
    if (free === null && (inStoreCheckout || inFabCheckout) && addToLibrary)
      free = D.zeroFreeCheckout(scope.innerText);
    if (free !== true) {
      if (free === false) finish('blocked', {message: '订单合计不为零，已停止自动下单'});
      else {
        const reason = {missing:'结算页缺少可确认的合计', ambiguous:'结算页出现多条合计，无法确认订单金额', unreadable:'结算合计金额无法识别'}[totalState];
        notice(reason + '；已暂停。请查看订单，必要时手动领取，再点“核实结果”');
      }
      return;
    }
    // Consent, age, and marketing choices belong to the user; never tick them automatically.
    const unchecked = [...scope.querySelectorAll('input[type="checkbox"][required]')].some(x => !x.checked);
    if (unchecked) { notice('请阅读并处理官方许可协议，然后程序会继续'); return; }
    let evidence = {};
    if (task.category !== 'fab') {
      if (task.item.vault) {
        // A payment frame is only safe to automate when it can confirm the store account and offer.
        if (location.origin !== 'https://store.epicgames.com' || !inStoreCheckout ||
            !task.productPermitted || !task.item.vaultSku) {
          notice('等待可核实账号的 Epic 官方结算页');
          return;
        }
        if (requestedActions.has('submit') && !permittedActions.has('submit')) return;
        const status = await readVaultOffer(task.item.vaultSku, true);
        if (status !== 'unowned') { finish('checkoutComplete'); return; }
        const digest = await checkoutDigest(location.href);
        if (!digest) { notice('无法核实官网结算凭证'); return; }
        const current = buttons(scope).filter(button => D.labels.submitOrder.test(label(button)));
        const currentText = scope.innerText;
        const currentTotal = D.totalState(currentText, task.item.title);
        const stillFree = currentTotal === 'zero' || (currentTotal === 'missing' && addToLibrary && D.zeroFreeCheckout(currentText) === true);
        if (current.length !== 1 || current[0] !== submit || submit.disabled || !stillFree ||
            [...scope.querySelectorAll('input[type="checkbox"][required]')].some(input => !input.checked)) return;
        if (!D.singleEpicOrder(currentText, task.item.title, vaultAccountName)) {
          notice('结算页未能唯一匹配所选游戏和账号，请核对官网订单');
          return;
        }
        evidence = {checkoutDigest:digest};
      } else if (!D.singleEpicOrder(scope.innerText, task.item.title)) {
        notice('结算页未能唯一匹配所选游戏名称，请核对官网订单');
        return;
      }
    }
    requestAction('submit', submit, () => { ordered = true; }, evidence);
  }
  async function tick() {
    if (finished || busy || !document.body) return;
    busy = true;
    try {
      if (task.mode === 'claim' && !D.queue([task.item], [task.item.key]).length) {
        finish('blocked', {message: '该商品尚未开始限免、活动已结束或已经拥有，未提交订单'});
        return;
      }
      const isTop = window === window.top;
      const fab = location.hostname === 'www.fab.com';
      const epic = location.hostname === 'store.epicgames.com';
      if (isTop && task.mode === 'auth') {
        await auth();
      } else if (isTop && task.mode === 'syncFab' && fab) {
        const library = await fabLibrary();
        finish('ownership', {owned: [...library.owned], fabTiersByListing: Object.fromEntries(library.tiersByListing),
          checkedAt: Date.now(), accountId: library.accountId, displayName: library.displayName});
      } else if (isTop && task.mode === 'discover' && ((task.category === 'fab' && fab) || (task.category !== 'fab' && epic))) {
        await discover();
      } else if (task.mode === 'check' || task.mode === 'claim') {
        if (fab && task.accountId) {
          const me = await json('/i/users/me');
          if (me.uid !== task.accountId) throw new Error('Fab 账号已变化，已停止当前项目的自动操作');
        }
        if (isTop && ((task.category === 'fab' && fab) || (task.category !== 'fab' && epic))) await inspectProduct();
        await checkout();
      }
    } catch (error) {
      finish('error', {message: error.message});
    } finally { busy = false; }
  }
  setInterval(tick, 1600);
  addEventListener('DOMContentLoaded', tick, {once: true});
  setTimeout(tick, 50);
}
