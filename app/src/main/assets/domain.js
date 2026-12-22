(function (root) {
  'use strict';
  function array(value, label) {
    if (!Array.isArray(value)) throw new Error(label + '返回格式已变化');
    return value;
  }
  function productUrl(slug) {
    if (typeof slug !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(slug)) throw new Error('商品地址无效');
    return 'https://store.epicgames.com/en-US/p/' + slug;
  }
  function imageUrl(value) {
    if (typeof value !== 'string') return '';
    try {
      const url = new URL(value);
      const allowed = ['epicgames.com', 'unrealengine.com', 'fab.com', 'sketchfab.com'];
      const official = allowed.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ||
        url.hostname === 'cdn1-epicgames-1251447533.file.myqcloud.com';
      return url.protocol === 'https:' && official ? url.href : '';
    } catch { return ''; }
  }
  function plainText(value) {
    return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 3000) : '';
  }
  function parseMobile(data, now = Date.now()) {
    return array(data?.data, '安卓活动').filter(s => s.type === 'freeGame').flatMap(section =>
      array(section.offers, '安卓商品').flatMap(offer => {
        const content = offer.content;
        const claims = (content?.purchase || []).filter(p => p.purchaseType === 'Claim' && p.price?.decimalPrice === 0 &&
          (!p.purchaseStateEffectiveDate || Number.isFinite(promotionTime(p.purchaseStateEffectiveDate))) &&
          (!p.discount?.discountEndDate || now < promotionTime(p.discount.discountEndDate)))
          .sort((a, b) => promotionTime(a.purchaseStateEffectiveDate) - promotionTime(b.purchaseStateEffectiveDate));
        const claim = claims.find(p => promotionTime(p.purchaseStateEffectiveDate) <= now) || claims[0];
        if (!claim) return [];
        const slug = content.mapping?.slug;
        if (!slug || !content.title) return [];
        return [{key: 'android:' + slug, category: 'android', title: content.title, url: productUrl(slug),
          slug, id: claim.purchasePayload?.offerId, namespace: claim.purchasePayload?.sandboxId,
          start: claim.purchaseStateEffectiveDate, end: claim.discount?.discountEndDate,
          availability: promotionTime(claim.purchaseStateEffectiveDate) > now ? 'upcoming' : 'active', status: 'unknown',
          catalogItems: content.catalogItemId && claim.purchasePayload?.sandboxId ?
            [{id: content.catalogItemId, namespace: claim.purchasePayload.sandboxId}] : [],
          cover: imageUrl(content.media?.card16x9?.imageSrc || content.media?.coverImage?.imageSrc),
          screenshots: [imageUrl(content.media?.coverImage?.imageSrc)].filter(Boolean),
          description: plainText(content.description || content.shortDescription), originalPrice: claim.discount?.originalPriceDisplay || ''}];
      }));
  }
  function promotionTime(value) {
    if (!value) return 0;
    return typeof value === 'number' ? value : Date.parse(value);
  }
  function parseFab(data) {
    if (typeof data?.isLimitedFreeContent !== 'boolean' || !data.blockContentType) throw new Error('Fab 活动返回格式已变化');
    if (!data.isLimitedFreeContent) return [];
    if (data.blockContentType !== 'listings') throw new Error('Fab 活动内容格式已变化');
    return array(data.tiles, 'Fab 素材').flatMap(tile => {
      const listing = tile.listing;
      if (!listing?.uid || !/^[a-f0-9-]{36}$/i.test(listing.uid) || !listing.title) return [];
      return [{key: 'fab:' + listing.uid, id: listing.uid, category: 'fab', title: listing.title,
        url: 'https://www.fab.com/listings/' + listing.uid + '?lang=en', status: 'unknown', ...fabDetail(listing)}];
    });
  }
  function fabDetail(listing) {
    const images = (listing.thumbnails || []).map(thumbnail => imageUrl(thumbnail.mediaUrl)).filter(Boolean);
    return {cover: images[0] || '', screenshots: [...new Set(images)],
      description: plainText(listing.description), publisher: listing.user?.sellerName || '', originalPrice: ''};
  }
  // Order totals and explicit free-checkout amounts are checked separately; savings are not totals.
  function moneyValue(text, requireCurrency = false) {
    const amount = text.match(/^(?:(USD|EUR|GBP|CNY|HKD|JPY|RMB|US\$|HK\$|CN¥|[$€£¥￥])\s*)?([0-9]+(?:[.,][0-9]{1,2})?)(?:\s*(USD|EUR|GBP|CNY|HKD|JPY|RMB|[$€£¥￥]))?$/i);
    if (!amount || (requireCurrency && !amount[1] && !amount[3])) return null;
    return Number(amount[2].replace(',', '.'));
  }
  function totalState(text, productTitle = '') {
    const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const totals = [];
    for (let i = 0; i < lines.length; i++) {
      const label = lines[i].match(/^(?:(?:order|grand)\s+)?(?:total\b|总计|合计|總計)\s*[:：]?\s*(.*)$/i);
      if (!label) continue;
      // Never exclude a bare Total label or a monetary amount, even if it matches the title.
      if (productTitle && lines[i] === productTitle.trim() && label[1] && moneyValue(label[1]) === null) continue;
      totals.push(label[1] || lines[i + 1] || '');
    }
    if (!totals.length) return 'missing';
    if (totals.length !== 1) return 'ambiguous';
    const amount = moneyValue(totals[0]);
    if (amount === null) return 'unreadable';
    return amount === 0 ? 'zero' : 'nonzero';
  }
  function fabCheckoutTier(text) {
    const tiers = [];
    for (const line of String(text).split(/\r?\n/)) {
      const summary = line.trim().match(/^(?:(?:license(?: type)?|许可(?:类型)?|授权(?:类型)?)\s*[:：]\s*(personal|professional)|(personal|professional)\s+license)$/i);
      if (summary) tiers.push((summary[1] || summary[2]).toLowerCase());
    }
    return tiers.length === 1 ? tiers[0] : '';
  }
  function zeroFreeCheckout(text) {
    const lines = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const freeCard = /This is free\. Add it to your library to get started\.|这是免费的[。.]\s*将其添加到您的游戏库即可开始[。.]|此内容免费[。.]\s*添加到游戏库即可开始[。.]/i;
    if (!freeCard.test(lines.join(' '))) return null;
    // An existing total must be handled by totalState, never bypassed by the free-card layout.
    if (lines.some(line => /^(?:(?:order|grand)\s+)?(?:total\b|总计|合计|總計)/i.test(line))) return null;
    const prices = lines.filter(line => /\b(?:USD|EUR|GBP|CNY|HKD|JPY|RMB)\b|US\$|HK\$|CN¥|[$€£¥￥]/i.test(line));
    if (prices.length !== 1) return null;
    const amount = moneyValue(prices[0], true);
    return amount === null ? null : amount === 0;
  }
  function singleEpicOrder(text, productTitle, accountName = '') {
    const title = (productTitle || '').trim().replace(/\s+/g, ' ');
    let summary = String(text);
    // The verified Epic checkout adds its own header, identity and standard checkout terms.
    // Do not drop arbitrary text, game names or amounts.
    if (accountName) {
      summary = summary.replace(/By selecting [‘'’]Add to library[‘'’],\s*you certify that you are over 18,\s*are authorized to use this payment method,\s*and agree to the\s*End User License Agreement\s*\./g, '');
    }
    const lines = summary.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, ' ')).filter(Boolean);
    // Checkout includes the account's first-character avatar immediately before its full display name.
    const accountIndex = accountName ? lines.indexOf(accountName) : -1;
    if (accountIndex > 0 && lines[accountIndex - 1] === Array.from(accountName)[0]) lines.splice(accountIndex - 1, 1);
    if (!title || lines.filter(line => line === title).length !== 1) return false;
    const totalLabel = /^(?:(?:order|grand)\s+)?(?:total\b|总计|合计|總計)\s*[:：]?\s*(.*)$/i;
    const freeMessage = /^(?:This is free\. Add it to your library to get started\.|这是免费的[。.]\s*将其添加到您的游戏库即可开始[。.]|此内容免费[。.]\s*添加到游戏库即可开始[。.])$/i;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === title || labels.submitOrder.test(line) || freeMessage.test(line)) continue;
      if (accountName && (line === accountName || /^(?:Checkout|Payment by Epic Games|Close|Notifications(?: \(F8\))?)$/.test(line))) continue;
      const total = line.match(totalLabel);
      if (total) {
        if (moneyValue(total[1] || lines[++i] || '') === 0) continue;
        return false;
      }
      if (moneyValue(line, true) === 0) continue;
      return false;
    }
    return true;
  }
  function availabilityAt(item, now = Date.now()) {
    if (item.end && promotionTime(item.end) <= now) return 'expired';
    if (typeof item.key === 'string' && item.key.startsWith('teaser:')) return 'upcoming';
    if (item.start) return promotionTime(item.start) > now ? 'upcoming' : 'active';
    return item.availability || 'active';
  }
  function queue(items, keys) {
    const wanted = new Set(keys);
    return items.filter(item => wanted.has(item.key) && !['owned', 'expired'].includes(item.status) &&
      !['upcoming', 'expired'].includes(availabilityAt(item)) && (!item.start || promotionTime(item.start) <= Date.now()) &&
      (!item.end || Date.parse(item.end) > Date.now()));
  }
  function fabTier(text) {
    const personal = /\bpersonal\b|个人(?:版|许可)/i.test(text);
    const professional = /\bprofessional\b|专业(?:版|许可)/i.test(text);
    if (personal === professional) return "";
    return personal ? "personal" : "professional";
  }
  // Official-page button vocabulary, grouped by claim intent so each stage has one place to extend.
  // claim/owned/wishlistAnchor/fabBuy/submitOrder/receiptDone/continueBrowsing/viewInLibrary are
  // exact-match controls; unavailable is a substring guard; receiptAllYours/receiptThanks are markers.
  const labels = {
    claim: /^(get|获取|领取)$/i,
    owned: /^(in library|owned|已在库中|已拥有)$/i,
    unavailable: /buy|购买|unavailable|不可用|即将|coming/i,
    wishlistAnchor: /^(wishlist|add to wishlist|加入愿望单|添加至愿望单|願望清單)$/i,
    fabBuy: /^(buy now|立即购买)$/i,
    submitOrder: /^(place order|add to library|下单|下订单|加入库|添加到库)$/i,
    viewInLibrary: /^view in my library$/i,
    receiptDone: /^(thank you[!.]?|thanks for (your purchase|buying)[!.]?|order complete[!.]?|感谢购买[！!]?|订单完成[！!]?)$/i,
    receiptAllYours: /\bit['’]s all yours\b/i,
    receiptThanks: /thanks for your order[.!]?/i,
    continueBrowsing: /^continue browsing$/i
  };
  const api = {fabTier, labels, parseMobile, parseFab, fabDetail, imageUrl, promotionTime, availabilityAt, totalState, zeroFreeCheckout, singleEpicOrder, fabCheckoutTier, queue};
  if (typeof module !== 'undefined') module.exports = api;
  root.PocketDomain = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
