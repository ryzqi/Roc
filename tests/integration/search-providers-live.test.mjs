import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
// Explicit opt-in only; this file never reads Roc's profile or stored credentials.
const enabled=process.env.ROC_SEARCH_LIVE==='1';
const providerNames=['tavily','firecrawl','exa'];
for(const id of providerNames) test(`opt-in ${id} minimal free-profile search`,{
  skip:!enabled||!process.env[`ROC_SEARCH_${id.toUpperCase()}_KEY`]?.trim(),timeout:30000
},async()=>{
  const key=process.env[`ROC_SEARCH_${id.toUpperCase()}_KEY`];
  assert(key,'Supply the explicitly requested test credential in its ROC_SEARCH_*_KEY variable');
  assert.equal(process.env.ROC_SEARCH_FREE_ACCOUNT_CONFIRMED,'1','Confirm PAYG and automatic recharge are disabled');
  const {createSearchProviderRegistry}=await importTypeScriptModule('src/main/services/search/providers/provider-registry.ts',{platform:'node'});
  const provider=createSearchProviderRegistry().get(id);
  const request={query:'Electron safeStorage documentation',intent:id==='exa'?'semantic':'documentation',depth:'basic',maxResults:1};
  assert(provider.estimateUsage(request)<={tavily:1,firecrawl:2,exa:.004}[id]);
  let value;
  try {value=await provider.search(request,{id:'explicit-live-test',plaintext:key},AbortSignal.timeout(20000));}
  catch(error){throw new Error(`Provider test failed: ${typeof error?.kind==='string'?error.kind:'unavailable'}`);}
  assert(value.items.length>0,'Provider must return a nonempty result, not only HTTP 200');
  assert(value.items.every(item=>/^https?:\/\//u.test(item.url)&&item.title.trim()));
  assert(!JSON.stringify(value).includes(key),'Result must not echo the credential');
});
