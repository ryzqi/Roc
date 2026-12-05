import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {corpusSchema,evaluateSearchQuality} from '../../../scripts/lib/search-quality.mjs';
const corpus=JSON.parse(await readFile(new URL('../../../evaluation/corpora/search/queries.json',import.meta.url),'utf8'));
const result=(url,extra={})=>({url,title:'Relevant page',snippet:'Supporting facts',...extra});
const observation=(extra={})=>({queryId:corpus.queries[0].id,provider:'fixture',ok:true,latencyMs:10,results:[],...extra});
test('fixed corpus covers both languages and six query categories',()=>{
  assert.equal(corpusSchema.parse(corpus).queries.length,60);
  assert.equal(new Set(corpus.queries.map(row=>row.category)).size,6);
  assert.equal(corpus.queries.filter(row=>row.language==='zh').length,30);
});
test('quality separates structural success, duplicate URLs, live reachability and human relevance',()=>{
  const metrics=evaluateSearchQuality(corpus,[observation({fallbackAttempted:true,results:[
    result('https://example.com/page?utm_source=a',{reachable:true,relevance:2}),
    result('https://example.com/page#fragment'),result('http://127.0.0.1/private'),
    result('https://example.com/other',{reachable:false,relevance:0})
  ]}),observation({ok:true}),observation({ok:false})]).overall;
  assert.equal(metrics.nonemptySuccessRate,1/3);
  assert.equal(metrics.fallbackSuccessRate,1);
  assert.equal(metrics.syntaxValidUrlRate,.75);
  assert.equal(metrics.duplicateUrlRate,.25);
  assert.equal(metrics.reachableUrlRate,.5);
  assert.equal(metrics.manualRelevantRate,.5);
});
test('no observations or no labels never imply quality targets passed',()=>{
  const empty=evaluateSearchQuality(corpus,[]);
  assert.equal(empty.coveredQueries,0);
  assert.equal(empty.overall.nonemptySuccessRate,null);
  assert.equal(empty.overall.fallbackSuccessRate,null);
  assert.equal(empty.overall.reachableUrlRate,null);
  assert.equal(empty.overall.manualRelevantRate,null);
  assert.throws(()=>evaluateSearchQuality(corpus,[observation({queryId:'unknown'})]));
  assert.throws(()=>evaluateSearchQuality(corpus,[observation({results:[result('https://example.com',{relevance:3})]})]));
});
