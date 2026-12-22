// Reference implementations for the archived web UI and shared regression fixtures.
(function (root) {
  'use strict';
  const production = typeof module !== 'undefined'
    ? require('../app/src/main/assets/domain.js') : root.PocketDomain;
  const {imageUrl, totalState} = production;
  function array(value, label) {
    if (!Array.isArray(value)) throw new Error(label + '返回格式已变化');
    return value;
  }
  function productUrl(slug) {
    if (typeof slug !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(slug)) throw new Error('商品地址无效');
    return 'https://store.epicgames.com/en-US/p/' + slug;
  }
  function plainText(value) {
    return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 3000) : '';
  }
  function optimizedImageUrl(value, width, height) {
    const safe = imageUrl(value);
    if (!safe) return '';
    const url = new URL(safe);
    // Epic's public image CDN supports server-side thumbnails; preserve signed/other-provider URLs.
    if (url.hostname === 'cdn1.epicgames.com' && !url.search) {
      url.searchParams.set('resize', '1');
      url.searchParams.set('w', String(width));
      if (height) url.searchParams.set('h', String(height));
      url.searchParams.set('quality', 'medium');
    }
    return url.href;
  }
  function coverUrl(value) { return optimizedImageUrl(value, 720, 405); }
  function previewUrl(value) { return optimizedImageUrl(value, 960); }
  function epicMedia(images = []) {
    const wide = images.find(image => ['OfferImageWide', 'DieselStoreFrontWide', 'DieselGameBox'].includes(image.type));
    const cover = imageUrl(wide?.url) || images.map(image => imageUrl(image.url)).find(Boolean) || '';
    const screenshots = images.filter(image => ['featuredMedia', 'GalleryImage', 'Screenshot'].includes(image.type))
      .map(image => imageUrl(image.url)).filter(Boolean);
    return {cover, screenshots: [...new Set(screenshots)]};
  }
  // Legacy Web-UI regression oracle. Native production PC discovery uses CatalogRules.parsePc.
  function parsePc(data, now = Date.now()) {
    const items = array(data?.data?.Catalog?.searchStore?.elements, 'Epic 活动');
    return items.flatMap(item => {
      const promotions = [...(item.promotions?.promotionalOffers || []), ...(item.promotions?.upcomingPromotionalOffers || [])]
        .flatMap(group => group.promotionalOffers || []).filter(p =>
          p.discountSetting?.discountPercentage === 0 && Number.isFinite(Date.parse(p.startDate)) && now < Date.parse(p.endDate))
        .sort((a, b) => Date.parse(a.startDate) - Date.parse(b.startDate));
      const promotion = promotions.find(p => Date.parse(p.startDate) <= now) || promotions[0];
      if (!promotion) return [];
      const upcoming = Date.parse(promotion.startDate) > now;
      if (!upcoming && item.price?.totalPrice?.discountPrice !== 0) return [];
      const slug = item.offerMappings?.find(m => m.pageType === 'productHome')?.pageSlug ||
        item.catalogNs?.mappings?.[0]?.pageSlug || item.productSlug || item.urlSlug;
      if (!slug || !item.id || !item.namespace || !item.title) return [];
      return [{key: 'pc:' + item.namespace + ':' + item.id, category: 'pc', title: item.title,
        url: productUrl(slug), id: item.id, namespace: item.namespace, start: promotion.startDate, end: promotion.endDate,
        availability: upcoming ? 'upcoming' : 'active', status: 'unknown',
        catalogItems: (item.items || []).filter(entry => entry.id && entry.namespace)
          .map(entry => ({id: entry.id, namespace: entry.namespace})),
        originalPrice: item.price?.totalPrice?.fmtPrice?.originalPrice || '', description: plainText(item.description),
        publisher: item.seller?.name || '', ...epicMedia(item.keyImages)}];
    });
  }
  // Legacy Web-UI oracle; current native inventory decisions use CatalogRules.applyOwnership.
  function applyOwnership(items, snapshot, fresh = true, category = null) {
    if (!snapshot?.accountId || !Number.isFinite(snapshot.checkedAt)) throw new Error('账号库存身份或同步时间缺失');
    const owned = new Set(array(snapshot.owned, '账号库存').map(entry => entry.namespace + ':' + entry.id));
    const checks = new Map(array(snapshot.checks || [], '商品拥有权限').map(entry => [entry.namespace + ':' + entry.id, entry.owned]));
    for (const [id, hasItem] of checks) if (hasItem === true) owned.add(id);
    return items.map(item => {
      if (item.category === 'fab' || (category && item.category !== category)) return item;
      const ids = item.catalogItems || [];
      if (!ids.length) return {...item, status: 'unknown', statusReason: '该商品暂时无法匹配账号库存，请查看官方商品页面'};
      const matches = ids.filter(entry => owned.has(entry.namespace + ':' + entry.id)).length;
      const hasAll = matches === ids.length;
      let status = 'unknown';
      if (hasAll) status = 'owned';
      const fullyChecked = ids.every(entry => owned.has(entry.namespace + ':' + entry.id) || checks.get(entry.namespace + ':' + entry.id) === false);
      if (!hasAll && fresh && fullyChecked) status = matches ? 'partial' : 'unowned';
      let reason = '等待重新同步';
      if (hasAll) reason = '账号拥有凭证已确认';
      else if (fresh && fullyChecked) reason = matches ? '组合商品中仅部分已拥有' : '官方商品拥有权限查询确认未拥有';
      else if (fresh) reason = '直接凭证未匹配，仍需查询该版本的商品拥有权限';
      return {...item, status,
        ownershipAccount: snapshot.accountId, checkedAt: snapshot.checkedAt, cached: !fresh,
        statusReason: reason};
    });
  }
  // Legacy tri-state wrapper retained for regression tests; checkout adapter calls totalState.
  function zeroTotal(text, productTitle = '') {
    const state = totalState(text, productTitle);
    if (state === 'zero') return true;
    if (state === 'nonzero') return false;
    return null;
  }
  const api = {...production, parsePc, applyOwnership, coverUrl, previewUrl, zeroTotal};
  if (typeof module !== 'undefined') module.exports = api;
  else root.PocketDomain = api;
})(globalThis);
