const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {webcrypto,createHash} = require('node:crypto');
const fabId = '12345678-abcd-abcd-abcd-123456789012';
const personalOffer = 'd'.repeat(32);
const personalCheckout = 'https://www.fab.com/payment/web/purchase?merchantGroup=UE_MKT&offers=1-' + 'c'.repeat(32) + '-' + personalOffer + '--';
const personalListing = {uid:fabId,licenses:[{slug:'personal',offerId:personalOffer}]};
const base = path.join(__dirname, '../app/src/main/assets');
const vaultSandbox = 'a'.repeat(32), vaultOffer = 'b'.repeat(32);
const vaultSku = vaultSandbox + ':' + vaultOffer;
const vaultAccount = 'e'.repeat(32);
const vaultProduct = {'@type':'Product', name:'Test Game', sku:vaultSku, url:'https://store.epicgames.com/p/test-game'};
const vaultPrice = {price:{rawPrice:0,type:'CLAIM'},discount:{discountAmountDisplay:'-100%',discountEndDate:'2099-01-01T00:00:00Z'}};
const vaultRow = {sandboxId:vaultSandbox,offerId:vaultOffer,status:'AVAILABLE'};
function element(text, overrides = {}) {
  return {innerText:text,textContent:text,disabled:false,getBoundingClientRect:()=>({width:100,height:40}),
    querySelector:()=>null,querySelectorAll:()=>[],click(){this.clicks=(this.clicks||0)+1;},...overrides};
}
async function run({mode='check',category='pc',ctaText='Get',paymentText=null,library=[],fetchError=false,
  libraryPages=null,failLibraryPage=-1,urlOverride=null,authBody='',itemOverrides={},separatePurchaseCard=false,ambiguousCards=false,
  storeCheckout=false,submitText='Place Order',fabProduct=false,permitActions=true,accountId='',meUid='user-a',fabTier='personal',selectedTier='Personal',checkoutTier='Personal',fabTierVerified=true,nativeSelect=false,selectedPrice='Free -100%',fabListing=null,topLevel=true,requiredConsent=false,ownedWithoutWishlist=false, vaultOptions=null, productPermitted=false} = {}) {
  const messages = [], ticks = [], requests = [];
  let libraryPage = 0;
  let promotionActive = true;
  const cta = element(ctaText);
  const h1 = element('Test Game');
  const licenseControl=element(nativeSelect ? 'Personal Free -100% Professional $99' : selectedTier + ' '+selectedPrice,
    {getAttribute:()=>null,tagName:nativeSelect?'SELECT':'BUTTON',selectedOptions:[element(selectedTier+' '+selectedPrice)]});
  const main = element('', {querySelector: selector => selector==='h1' ? h1 : selector==='#license-select'?licenseControl:cta});
  h1.parentElement = main;
  if (ownedWithoutWishlist) {
    main.querySelector = selector => selector==='h1' ? h1 : null;
    main.querySelectorAll = selector => selector.startsWith('button') ? [cta] : [];
  }
  if (separatePurchaseCard) {
    h1.parentElement = element('', {parentElement:main});
    const wishlist = element('Wishlist');
    const card = element('Base Game\nFree', {querySelectorAll:selector=>selector.startsWith('button')?[cta,wishlist]:[]});
    const another = element('Base Game\nFree', {querySelectorAll:selector=>selector.startsWith('button')?[element('Get'),element('Wishlist')]:[]});
    main.querySelector = selector => selector==='h1' ? h1 : null;
    main.querySelectorAll = selector => selector==='section' ? (ambiguousCards ? [card,another] : [card]) : [];
  }
  let libraryVisible = false;
  if (fabProduct) {
    main.innerText = 'PERSONAL Free -100%';
    cta.innerText = 'Buy now';
    const link = element('View in My Library', {href:'https://www.fab.com/library'});
    main.querySelectorAll = selector => {
      if (selector.startsWith('button') || selector.startsWith('select,')) return [cta,element(selectedTier)];
      if (selector==='a[href]' && libraryVisible) return [link];
      return [];
    };
  }
  const submit = element(submitText);
  const payment = paymentText === null ? null : element((category==='fab'?checkoutTier+'\n':'')+paymentText, {
    querySelector:selector=>selector==='#license-select'&&checkoutTier?element(checkoutTier):null,
    querySelectorAll:selector=>{
      if(selector.startsWith('button')) return [submit];
      if(selector==='input[type="checkbox"][required]' && requiredConsent) return [{checked:false}];
      return [];
    }});
  const doc = {body:storeCheckout&&payment?payment:element(authBody), cookie:vaultOptions?'egs-csrf=fixture':'',
    querySelector:selector=>selector==='main'?main:null,
    querySelectorAll:selector=>selector.startsWith('script[') && vaultOptions ?
      (vaultOptions.products ?? [vaultProduct]).map(product=>({textContent:JSON.stringify(product)})) :
      selector.includes('dialog')&&payment?[payment]:[]};
  const url = category==='fab' ? 'https://www.fab.com/listings/12345678-abcd-abcd-abcd-123456789012?lang=en' : 'https://store.epicgames.com/en-US/p/test-game';
  const context = {console,URL,AbortController,TextEncoder,Uint8Array,crypto:webcrypto,location:new URL(urlOverride || url),document:doc,getComputedStyle:()=>({visibility:'visible',display:'block'}),
    setInterval:fn=>ticks.push(fn),setTimeout:fn=>ticks.push(fn),addEventListener:()=>{},
    clearTimeout:()=>{},
    PocketStore:{postMessage:data=>{
      const message=JSON.parse(data); messages.push(message);
      if (permitActions && message.type==='actionReady') context.PocketStore.onmessage({data:JSON.stringify({type:'actionPermit',nonce:'test',stage:message.stage,fabTierVerified:true})});
    }},
    fetch:async (request, options)=>{
      requests.push(request);
      if (vaultOptions && request === '/proxy/api/purchase/session') {
        return {ok:true,clone:()=>({json:async()=>({checkoutUrl:'https://store.epicgames.com/checkout?purchaseToken=fixture'})})};
      }
      if (vaultOptions && request.startsWith('/proxy/api/')) {
        const result = value=>({ok:true,json:async()=>value});
        if (request === '/proxy/api/account') return result({id:vaultOptions.account ?? vaultAccount,displayName:vaultOptions.displayName ?? 'Fixture User'});
        assert.equal(options.method,'POST');
        assert.equal(options.headers['x-csrf-token'],'fixture');
        assert.deepEqual(JSON.parse(options.body).offers,[{sandboxId:vaultSandbox,offerId:vaultOffer}]);
        if (request.endsWith('/offer-entitlements')) return result({results:vaultOptions.rows ?? [vaultRow]});
        if (request.endsWith('/bulk-pricing')) return result({pricing:{[vaultSku]:vaultOptions.price ?? vaultPrice}});
      }
      if (request.includes('/blades/')) return {ok:true,json:async()=>({isLimitedFreeContent:promotionActive,blockContentType:'listings',
        tiles:[{listing:{uid:'12345678-abcd-abcd-abcd-123456789012',title:'Test asset'}}]})};
      if (request.includes('/users/me')) return {ok:!fetchError,status:fetchError?401:200,json:async()=>({uid:meUid,displayName:'Test Fab'})};
      if (fabListing && request === '/i/listings/12345678-abcd-abcd-abcd-123456789012') return {ok:true,json:async()=>fabListing};
      const index=libraryPage++;
      return {ok:!fetchError&&index!==failLibraryPage,status:fetchError?401:index===failLibraryPage?503:200,
        json:async()=>libraryPages?libraryPages[index]:{results:library,cursors:{next:null}}};
    }};
  context.window = context; context.top = topLevel ? context : {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(base,'domain.js'),'utf8')+'\n'+fs.readFileSync(path.join(base,'automation.js'),'utf8'), context);
  context.runPocketTask({nonce:'test',mode,category,country:'CN',accountId,fabTier,fabTierVerified,productPermitted,item:{id:fabId,title:'Test Game',url,...itemOverrides}});
  await ticks[0]();
  if (permitActions) { await ticks[0](); await ticks[0](); }
  return {messages,cta,submit,payment,licenseControl,tick:ticks[0],requests,showFabLibrary:()=>{libraryVisible=true;},
    endPromotion:()=>{promotionActive=false;},
    purchaseSession:lineOffers=>context.fetch('/proxy/api/purchase/session',{method:'POST',body:JSON.stringify({lineOffers})}),
    permit:stage=>context.PocketStore.onmessage({data:JSON.stringify({type:'actionPermit',nonce:'test',stage})})};
}

test('Fab waits without rereading the offer and checks it again before opening checkout', async () => {
  const result = await run({mode:'claim', category:'fab', fabProduct:true, accountId:'user-a', permitActions:false});
  for (let i = 0; i < 9; i++) await result.tick();
  const activityReads = () => result.requests.filter(url => url.includes('/blades/')).length;
  assert.equal(activityReads(), 1);
  assert.equal(result.cta.clicks, undefined);
  result.endPromotion();
  result.permit('product');
  await result.tick();
  assert.equal(activityReads(), 2);
  assert.equal(result.cta.clicks, undefined);
  assert.equal(result.messages.at(-1).status, 'expired');
});

test('claim actions wait for the native durable checkpoint before any click', async () => {
  const result=await run({mode:'claim',paymentText:'Test Game\nTotal $0.00',permitActions:false});
  assert.equal(result.cta.clicks,undefined);assert.equal(result.submit.clicks,undefined);
  assert.ok(result.messages.some(m=>m.type==='actionReady'&&m.stage==='submit'));
  result.permit('product');result.permit('submit');await result.tick();await result.tick();
  assert.equal(result.cta.clicks,1);assert.equal(result.submit.clicks,1);
  result.permit('submit');await result.tick();assert.equal(result.submit.clicks,1);
});

test('checkout rechecks price after the checkpoint reply rather than clicking a stale zero total', async () => {
  const result=await run({mode:'claim',paymentText:'Test Game\nTotal $0.00',permitActions:false});
  result.payment.innerText='Total $5.00';result.permit('submit');await result.tick();
  assert.equal(result.submit.clicks,undefined);assert.ok(result.messages.some(m=>m.type==='blocked'));
});

test('Fab identity changes stop both the product action and the checkout submit', async () => {
  for (const options of [{fabProduct:true}, {storeCheckout:true,urlOverride:personalCheckout,fabListing:personalListing,paymentText:'Test Game\nTotal $0.00'}]) {
    const result=await run({mode:'claim',category:'fab',accountId:'user-a',meUid:'user-b',...options});
    assert.equal(result.cta.clicks,undefined);assert.equal(result.submit.clicks,undefined);
    assert.ok(result.messages.some(message=>message.type==='error'));
  }
});

test('Fab checkout preserves one-time submission for the bound account', async () => {
  const result=await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,urlOverride:personalCheckout,fabListing:personalListing,paymentText:'Test Game\nTotal $0.00'});
  assert.equal(result.submit.clicks,1);await result.tick();assert.equal(result.submit.clicks,1);
});
test('Epic: main CTA confirms owned without touching checkout', async () => {
  const result = await run({ctaText:'In Library'});
  assert.equal(result.messages[0].status,'owned'); assert.equal(result.cta.clicks,undefined);
});
test('Epic: a Get CTA means unowned in check mode, without clicking', async () => {
  const result = await run(); assert.equal(result.messages[0].status,'unowned'); assert.equal(result.cta.clicks,undefined);
});
test('Epic: paid main CTA is never clicked', async () => {
  const result = await run({mode:'claim',ctaText:'Buy Now',paymentText:'Test Game\nTotal $0.00'});
  assert.equal(result.messages[0].status,'expired'); assert.equal(result.cta.clicks,undefined);
  assert.equal(result.submit.clicks,undefined);
});
test('Epic: current mobile layout finds the product action outside its title header', async () => {
  const result=await run({mode:'claim',separatePurchaseCard:true});
  assert.equal(result.cta.clicks,1);
  assert.ok(!result.messages.some(message=>message.type==='ordered'));
});
test('Epic: owned purchase card is recognized and ambiguous product cards are not clicked', async () => {
  const owned=await run({separatePurchaseCard:true,ctaText:'In Library'});
  assert.equal(owned.messages[0].status,'owned');
  const ambiguous=await run({mode:'claim',separatePurchaseCard:true,ambiguousCards:true});
  assert.equal(ambiguous.cta.clicks,undefined);
  assert.ok(ambiguous.messages.some(message=>message.type==='waiting'));
});
test('checkout: missing total never places an order', async () => {
  const result = await run({mode:'claim',paymentText:'Free game'});
  assert.equal(result.submit.clicks,undefined); assert.ok(result.messages.some(m=>m.type==='waiting'));
});
test('checkout: nonzero total stops automation', async () => {
  const result = await run({mode:'claim',paymentText:'Total $5.00'});
  assert.equal(result.submit.clicks,undefined); assert.ok(result.messages.some(m=>m.type==='blocked'));
});
test('checkout: a zero total submits once, and never marks owned from the click', async () => {
  const result = await run({mode:'claim',paymentText:'Test Game\nTotal $0.00'}); await result.tick();
  assert.equal(result.submit.clicks,1); assert.ok(result.messages.some(m=>m.type==='ordered'));
  assert.ok(!result.messages.some(m=>m.status==='owned'));
});
test('current Epic checkout: explicit zero-price free card submits Add to library once', async () => {
  const result=await run({mode:'claim',storeCheckout:true,submitText:'Add to library',urlOverride:'https://store.epicgames.com/checkout',
    itemOverrides:{title:'Bad Cheese'},paymentText:'Bad Cheese\nHK$0.00\nThis is free. Add it to your library to get started.'});
  await result.tick();
  assert.equal(result.submit.clicks,1);
  assert.ok(result.messages.some(message=>message.type==='ordered'));
  assert.ok(!result.messages.some(message=>message.status==='owned'));
});
test('current Epic checkout: nonzero or malformed free-card amounts never submit', async () => {
  for(const price of ['HK$0.01','HK$zero','0.00','HK$0.00\nTotal HK$5.00']){
    const result=await run({mode:'claim',storeCheckout:true,submitText:'Add to library',urlOverride:'https://store.epicgames.com/checkout',
      paymentText:'Game\n'+price+'\nThis is free. Add it to your library to get started.'});
    assert.equal(result.submit.clicks,undefined);
  }
});
test('Fab checkout: exact official free checkout submits once and rejects other paths', async () => {
  for (const paymentPath of ['/payment/web/purchase','/unrelated']) {
    const result=await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,submitText:'Add to library',
      urlOverride:personalCheckout.replace('/payment/web/purchase',paymentPath),fabListing:personalListing,
      paymentText:'Ready Map Vol 2\nHK$0.00\nThis is free. Add it to your library to get started.'});
    await result.tick();
    assert.equal(result.submit.clicks,paymentPath==='/payment/web/purchase'?1:undefined);
    assert.ok(!result.messages.some(message=>message.status==='owned'));
  }
});

test('Fab checkout: nonzero amounts never submit', async () => {
  const result=await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,submitText:'Add to library',
    urlOverride:personalCheckout,fabListing:personalListing,
    paymentText:'Material\nHK$0.01\nThis is free. Add it to your library to get started.'});
  assert.equal(result.submit.clicks,undefined);
  assert.ok(result.messages.some(message=>message.type==='blocked'));
});

test('current Epic receipt triggers inventory verification without treating the receipt as ownership', async () => {
  const result=await run({mode:'claim',paymentText:"It's all yours\nThanks for your order.",submitText:'Continue Browsing'});
  assert.equal(result.messages.at(-1).type,'checkoutComplete');
  assert.equal(result.submit.clicks,undefined);
  assert.ok(!result.messages.some(message=>message.status==='owned'));
});
test('partial receipt text cannot skip straight to a completed checkout', async () => {
  for(const text of ["It's all yours",'Thanks for your order.']){
    const result=await run({mode:'claim',paymentText:text,submitText:'Continue Browsing'});
    assert.ok(!result.messages.some(message=>message.type==='checkoutComplete'));
  }
});
test('Fab closes checkout into a library link and requests fresh ownership verification', async () => {
  const result=await run({mode:'claim',category:'fab',fabProduct:true});
  assert.equal(result.cta.clicks,1);
  await result.tick();
  assert.ok(!result.messages.some(message=>message.type==='checkoutComplete'));
  result.showFabLibrary();
  await result.tick();
  await result.tick();
  assert.equal(result.messages.filter(message=>message.type==='checkoutComplete').length,1);
  assert.equal(result.cta.clicks,1);
  assert.ok(!result.messages.some(message=>message.status==='owned'));
});

test('Fab: acquired listing ID confirms ownership', async () => {
  const result = await run({category:'fab',library:[{listing:{uid:'12345678-abcd-abcd-abcd-123456789012'}}]});
  assert.equal(result.messages[0].status,'owned');
});
test('Fab: an empty authenticated library means unowned', async () => {
  const result = await run({category:'fab'}); assert.equal(result.messages[0].status,'unowned');
});

test('Fab publishes acquired license tiers for the exact listing, including multiple tiers', async () => {
  const id='12345678-abcd-abcd-abcd-123456789012';
  const grant=slug=>({slug,group:{slug:'standard'}});
  const libraryPages=[
    {results:[{uid:'acquisition-a',listing:{uid:id},entitlement:{licenses:[grant('professional'),grant('future-tier')]}}],cursors:{next:'next'}},
    {results:[{uid:'acquisition-b',listing:{uid:id},entitlement:{licenses:[grant('personal'),grant('professional')]}},
      {uid:'other-acquisition',listing:{uid:'other-listing'},licenses:[grant('professional')]}],cursors:{next:null}}
  ];
  const synced=await run({category:'fab',mode:'syncFab',libraryPages});
  assert.deepEqual(synced.messages[0].fabTiersByListing,{[id]:['professional','personal']});
  const checked=await run({category:'fab',libraryPages});
  assert.equal(checked.messages[0].status,'owned');
  assert.deepEqual(checked.messages[0].fabOwnedTiers,['professional','personal']);
});
test('Fab: HTTP 401 is a failure, never an empty library or an unowned result', async () => {
  const result = await run({category:'fab',fetchError:true});
  assert.equal(result.messages[0].type,'error'); assert.match(result.messages[0].message,/401/);
});
test('Epic authorization accepts the code only on the exact official redirect page', async () => {
  const code='test-authorization-code-1234567890';
  const result=await run({mode:'auth',urlOverride:'https://www.epicgames.com/id/api/redirect',authBody:JSON.stringify({authorizationCode:code})});
  assert.equal(result.messages[0].type,'authorized'); assert.equal(result.messages[0].code,code);
  const unrelated=await run({mode:'auth',urlOverride:'https://www.epicgames.com.evil.test/id/api/redirect',authBody:JSON.stringify({authorizationCode:code})});
  assert.equal(unrelated.messages.length,0);
  const differentPage=await run({mode:'auth',urlOverride:'https://www.epicgames.com/id/login',authBody:JSON.stringify({authorizationCode:code})});
  assert.equal(differentPage.messages.length,0);
});
test('Epic authorization error text never becomes a successful connection', async () => {
  const result=await run({mode:'auth',urlOverride:'https://www.epicgames.com/id/api/redirect',authBody:'Incorrect response. Please refresh the page.'});
  assert.ok(result.messages.every(message=>message.type!=='authorized'));
});
test('Fab sign-in confirms its own session before returning to the app', async () => {
  const result=await run({mode:'auth',category:'fab'});
  assert.equal(result.messages[0].type,'authenticated');
  const signedOut=await run({mode:'auth',category:'fab',fetchError:true});
  assert.ok(signedOut.messages.every(message=>message.type!=='authenticated'));
});
test('Fab batch ownership reads every page once and publishes the complete acquired set', async () => {
  const result=await run({mode:'syncFab',category:'fab',libraryPages:[
    {results:[{listing:{uid:'asset-a'}}],cursors:{next:'page-2'}},
    {results:[{listing:{uid:'asset-b'}}],cursors:{next:null}}]});
  const batch=result.messages.find(message=>message.type==='ownership');
  assert.deepEqual([...batch.owned],['asset-a','asset-b']);
  assert.equal(result.requests.filter(url=>url.startsWith('/i/library/search')).length,2);
});
test('Fab pagination failure does not publish incomplete ownership as a completed library', async () => {
  const result=await run({mode:'syncFab',category:'fab',failLibraryPage:1,libraryPages:[
    {results:[{listing:{uid:'asset-a'}}],cursors:{next:'page-2'}}]});
  assert.ok(result.messages.some(message=>message.type==='error'));
  assert.ok(!result.messages.some(message=>message.type==='ownership'));
});
test('Fab repeated cursors fail explicitly instead of repeatedly loading the library', async () => {
  const result=await run({mode:'syncFab',category:'fab',libraryPages:[
    {results:[],cursors:{next:'again'}},{results:[],cursors:{next:'again'}}]});
  assert.ok(result.messages.some(message=>message.type==='error'&&/重复/.test(message.message)));
  assert.ok(!result.messages.some(message=>message.type==='ownership'));
});
test('upcoming or expired tasks cannot click Get or place even a zero order', async () => {
  for (const itemOverrides of [{availability:'upcoming'}, {start:'2099-01-01T00:00:00Z'}, {end:'2000-01-01T00:00:00Z'}]) {
    const result=await run({mode:'claim',paymentText:'Test Game\nTotal $0.00',itemOverrides});
    assert.equal(result.messages[0].type,'blocked');
    assert.equal(result.cta.clicks,undefined);
    assert.equal(result.submit.clicks,undefined);
  }
});

test('Fab refuses a missing or mismatched product license before opening checkout', async()=>{
 for(const choice of ['', 'professional']) {
 const r=await run({mode:'claim',category:'fab',fabProduct:true,fabTier:choice});
 assert.equal(r.cta.clicks,undefined);
 assert.ok(r.messages.some(m=>m.type==='waiting'));
 }
});
test('Fab rejects unknown and mismatched checkout tiers even with a zero total',async()=>{
 for(const tier of ['Professional','Personal Professional']) {
 const r=await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,checkoutTier:tier,
 urlOverride:personalCheckout,fabListing:personalListing,paymentText:'Test Game\nTotal $0.00'});
 assert.equal(r.submit.clicks,undefined);
 }
});

test('Fab checkout without this task native product-license confirmation cannot submit',async()=>{
 const r=await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,fabTierVerified:false,checkoutTier:'',
 urlOverride:personalCheckout,fabListing:personalListing,paymentText:'Test Game\nTotal $0.00'});
 assert.equal(r.submit.clicks,undefined);
 assert.ok(!r.messages.some(m=>m.type==='actionReady'&&m.stage==='submit'));
});

test('Fab rechecks a changed product license after native permission and before click',async()=>{
 const r=await run({mode:'claim',category:'fab',fabProduct:true,permitActions:false});
 r.permit('product'); r.licenseControl.innerText='Professional Free -100%';
 await r.tick(); assert.equal(r.cta.clicks,undefined);
});
test('Fab clears approval if the product license changes after opening checkout',async()=>{
 const r=await run({mode:'claim',category:'fab',fabProduct:true});
 assert.equal(r.cta.clicks,1); r.licenseControl.innerText='Professional Free -100%';
 await r.tick(); assert.ok(r.messages.some(m=>m.type==='licenseInvalidated'));
});

test('Fab native select reads only the selected option for the tier and free price',async()=>{
 const free=await run({mode:'claim',category:'fab',fabProduct:true,nativeSelect:true});
 assert.equal(free.cta.clicks,1);
 await free.tick(); assert.ok(!free.messages.some(m=>m.type==='licenseInvalidated'));
 const paid=await run({mode:'claim',category:'fab',fabProduct:true,nativeSelect:true,
 fabTier:'professional',selectedTier:'Professional',selectedPrice:'$99'});
 assert.equal(paid.cta.clicks,undefined);
});


test('Fab missing checkout license cannot rely on product approval alone', async () => {
  const r = await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,checkoutTier:'',
    urlOverride:personalCheckout,fabListing:personalListing,paymentText:'Test Game\nTotal $0.00'});
  assert.equal(r.submit.clicks, undefined);
  assert.ok(r.messages.some(m => m.type==='waiting' && /许可/.test(m.message)));
});
test('Fab checkout without a selector accepts only an explicit matching summary', async () => {
  for (const summary of ['License: Personal', 'License: Professional', 'Personal\nProfessional', 'Personal', 'License: Personal\nLicense: Personal']) {
    const r = await run({mode:'claim',category:'fab',accountId:'user-a',storeCheckout:true,checkoutTier:'',
      urlOverride:personalCheckout,fabListing:personalListing,paymentText:summary+'\nTotal $0.00'});
    assert.equal(r.submit.clicks, summary==='License: Personal' ? 1 : undefined);
  }
});

test('Fab free checkout binds the single official offer to the requested listing and license', async () => {
  const id='12345678-abcd-abcd-abcd-123456789012';
  const professional='a'.repeat(32), personal='b'.repeat(32), namespace='c'.repeat(32);
  const fabListing={uid:id,licenses:[{slug:'professional',offerId:professional},{slug:'personal',offerId:personal}]};
  const checkout='https://www.fab.com/payment/web/purchase';
  const offers='1-'+namespace+'-'+professional+'--';
  const url=checkout+'?merchantGroup=UE_MKT&offers='+offers;
  const freeCard='HK$0.00\nThis is free. Add it to your library to get started.';
  const options={mode:'claim',category:'fab',accountId:'user-a',fabTier:'professional',storeCheckout:true,
    checkoutTier:'',submitText:'Add to library',paymentText:freeCard,urlOverride:url,fabListing,topLevel:false};
  const accepted=await run(options);
  assert.equal(accepted.submit.clicks,1);
  await accepted.tick();
  assert.equal(accepted.submit.clicks,1);
  for (const override of [
    {urlOverride:url.replace(professional,personal)},
    {urlOverride:url.replace(professional,personal),checkoutTier:'Professional'},
    {urlOverride:url+'&offers='+offers},
    {urlOverride:url+','+offers},
    {urlOverride:url.replace('offers=1-','offers=2-')},
    {urlOverride:url.replace('UE_MKT','other')},
    {urlOverride:url.replace('www.fab.com','www.epicgames.com').replace('/payment/web/purchase','/payment/order')},
    {fabListing:{...fabListing,uid:'other-listing'}},
    {fabListing:{...fabListing,licenses:[...fabListing.licenses,{slug:'personal',offerId:professional}]}},
    {accountId:''},
    {requiredConsent:true},
    {fabTierVerified:false},
    {checkoutTier:'Personal'},
    {paymentText:'License: Personal\n'+freeCard},
    {paymentText:'License: Professional\nLicense: Personal\n'+freeCard},
    {paymentText:freeCard.replace('HK$0.00','HK$1.00')},
    {paymentText:freeCard+'\nTotal HK$1.00'}
  ]) {
    const rejected=await run({...options,...override});
    assert.equal(rejected.submit.clicks,undefined,JSON.stringify(override));
  }
  const changed=await run({...options,permitActions:false});
  await changed.tick();
  assert.ok(changed.messages.some(m=>m.type==='actionReady'&&m.stage==='submit'));
  changed.payment.innerText=freeCard.replace('HK$0.00','HK$1.00');
  changed.permit('submit');
  await changed.tick();
  assert.equal(changed.submit.clicks,undefined);
});
test('checkout explains missing, ambiguous and unreadable totals without submitting', async () => {
  for (const [text,reason] of [['Game','缺少'], ['Total $0.00\nTotal $1.00','多条'], ['Total Unavailable','金额']]) {
    const r = await run({mode:'claim',paymentText:text});
    assert.equal(r.submit.clicks, undefined);
    assert.ok(r.messages.some(m => m.type==='waiting' && m.message.includes(reason)));
  }
});

test('checkout requests identify the page path and product progress does not imply an order', async () => {
  const checkout = await run({mode:'claim',storeCheckout:true,
    urlOverride:'https://store.epicgames.com/checkout',paymentText:'Test Game\nTotal $0.00'});
  assert.equal(checkout.messages.find(m=>m.type==='actionReady'&&m.stage==='submit').path,'/checkout');
  const product = await run({mode:'claim'});
  assert.equal(product.cta.clicks,1);
  assert.ok(product.messages.some(m=>m.type==='waiting'&&/正在打开官方结算/.test(m.message)));
  assert.ok(!product.messages.some(m=>m.type==='ordered'));
});

test('Fab malformed acquired rows cannot provide positive or negative ownership', async () => {
  for (const row of [{}, {uid:fabId}, {listing:{uid:''}}]) {
    const result = await run({category:'fab',library:[row]});
    assert.equal(result.messages[0].type,'error');
  }
});
test('Epic cannot submit an unrelated zero total', async () => {
  for (const order of ['Another Game', 'Test Game\nAnother Game', 'Test Game\nUSD Game', 'Test Game\n$100 Dollar Game']) {
    const result = await run({mode:'claim',paymentText:order+'\nTotal $0.00'});
    assert.equal(result.submit.clicks,undefined);
    assert.ok(!result.messages.some(m=>m.stage==='submit'));
  }
});

test('vault checks the real store offer instead of using the promotional placeholder or the button label', async () => {
  const options = {mode:'check',accountId:vaultAccount,itemOverrides:{vault:true},ownedWithoutWishlist:true};
  const owned = await run({...options,ctaText:'In Library',vaultOptions:{rows:[{...vaultRow,status:'OWNED'}]}});
  assert.equal(owned.messages[0].status,'owned');
  assert.equal(owned.messages[0].vaultSku,vaultSku);
  const unowned = await run({...options,ctaText:'In Library',vaultOptions:{}});
  assert.equal(unowned.messages[0].status,'unowned');
  assert.equal(owned.cta.clicks,undefined);
  assert.equal(unowned.cta.clicks,undefined);
});

test('vault rejects account drift, incorrect offers and unknown entitlement states', async () => {
  for (const vaultOptions of [{account:'other'}, {rows:[{...vaultRow,offerId:'c'.repeat(32)}]}, {rows:[{...vaultRow,status:'UNKNOWN'}]}, {rows:[]}]) {
    const result = await run({accountId:vaultAccount,itemOverrides:{vault:true},vaultOptions});
    assert.equal(result.messages[0].type,'error');
    assert.equal(result.cta.clicks,undefined);
  }
});

test('vault product requires its own SKU, two zero-price checks and an explicit permit', async () => {
  const options = {mode:'claim',accountId:vaultAccount,itemOverrides:{vault:true,vaultSku},vaultOptions:{}};
  const result = await run(options);
  assert.equal(result.cta.clicks,1);
  assert.equal(result.requests.filter(url=>url.endsWith('/bulk-pricing')).length,2);
  assert.equal(result.messages.find(m=>m.stage==='product').vaultSku,vaultSku);
  for (const vaultOptions of [{price:{...vaultPrice,price:{rawPrice:1,type:'CLAIM'}}},
    {price:{...vaultPrice,discount:{discountAmountDisplay:'-100%',discountEndDate:'2020-01-01T00:00:00Z'}}},
    {products:[{...vaultProduct,url:'https://store.epicgames.com/p/unrelated'}]},
    {products:[{...vaultProduct,sku:'c'.repeat(32)+':'+vaultOffer}]}]) {
    const rejected = await run({...options,vaultOptions});
    assert.equal(rejected.cta.clicks,undefined);
    assert.ok(!rejected.messages.some(m=>m.stage==='product'));
  }
});

test('vault can automatically submit the exact free store checkout after product authorization', async () => {
  const options = {mode:'claim',accountId:vaultAccount,itemOverrides:{vault:true,vaultSku},vaultOptions:{},
    storeCheckout:true,urlOverride:'https://store.epicgames.com/checkout?purchaseToken=fixture',productPermitted:true,
    submitText:'Add to library',paymentText:'Test Game\nHK$0.00\nThis is free. Add it to your library to get started.'};
  const result = await run(options);
  assert.equal(result.submit.clicks,1);
  assert.equal(result.messages.find(m=>m.stage==='submit').vaultSku,vaultSku);
  assert.equal(result.messages.find(m=>m.stage==='submit').checkoutDigest,createHash('sha256').update('fixture').digest('hex'));
  assert.ok(!result.messages.some(m=>m.status==='owned'));
  for (const change of [{productPermitted:false},{paymentText:'Wrong Game\nTotal $0.00'},
    {paymentText:'Test Game\nTotal $1.00'},{vaultOptions:{account:'other'}},{vaultOptions:{rows:[{...vaultRow,status:'OWNED'}]}},
    {urlOverride:'https://www.epicgames.com/payment/checkout'}]) {
    const rejected = await run({...options,...change});
    assert.equal(rejected.submit.clicks,undefined);
    assert.ok(!rejected.messages.some(m=>m.stage==='submit'));
  }
});


test('vault observes only the real official purchase session after the authorized product click', async () => {
  const result = await run({mode:'claim',accountId:vaultAccount,itemOverrides:{vault:true,vaultSku},vaultOptions:{}});
  const line = {sandboxId:vaultSandbox,offerId:vaultOffer,quantity:1};
  await result.purchaseSession([{...line,offerId:'c'.repeat(32)}]);
  await result.purchaseSession([line,line]);
  assert.equal(result.messages.filter(m=>m.type==='vaultCheckout').length,0);
  await result.purchaseSession([line]);
  const message = result.messages.find(m=>m.type==='vaultCheckout');
  assert.equal(message.checkoutDigest,createHash('sha256').update('fixture').digest('hex'));
  assert.equal(message.vaultSku,vaultSku);
  assert.ok(!JSON.stringify(message).includes('purchaseToken=fixture'));
});


test('vault accepts observed checkout headers and standard agreement text, with actual account and one free game', async () => {
  const paymentText = "Checkout\nF\n\nFixture User\n\nDemonic Mahjong\nHK$0.00\nThis is free. Add it to your library to get started.\nAdd to library\nBy selecting ‘Add to library’, you certify that you are over 18, are authorized to use this payment method, and agree to the\nEnd User License Agreement\n.";
  const options = {mode:'claim',accountId:vaultAccount,itemOverrides:{vault:true,vaultSku,title:'Demonic Mahjong'},vaultOptions:{},
    storeCheckout:true,urlOverride:'https://store.epicgames.com/checkout?purchaseToken=fixture',productPermitted:true,
    submitText:'Add to library',paymentText};
  const result = await run(options);
  assert.equal(result.submit.clicks,1);
  for (const text of [paymentText.replace('Fixture User','Another User'),paymentText.replace('HK$0.00','HK$2.00'),paymentText+'\nAnother Game']) {
    assert.equal((await run({...options,paymentText:text})).submit.clicks,undefined);
  }
});
