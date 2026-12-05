import {z} from 'zod';
import {importTypeScriptModule} from './bundle-ts.mjs';
const {normalizeSearchUrl} = await importTypeScriptModule('src/main/services/search/results/result-normalizer.ts', {platform:'node'});
export const corpusSchema = z.object({schemaVersion:z.literal(1), queries:z.array(z.object({
  id:z.string().min(1), query:z.string().min(1), intent:z.enum(['general','news','documentation','academic','semantic']),
  language:z.enum(['zh','en']), category:z.enum(['documentation','news','academic','official','exact','natural_language']),
  relevanceGuidance:z.string().min(1)
}).strict()).min(50).max(100)}).strict().refine(value=>new Set(value.queries.map(row=>row.id)).size===value.queries.length,'Duplicate query ID');
const observationSchema=z.object({queryId:z.string(),provider:z.string().min(1),ok:z.boolean(),
  fallbackAttempted:z.boolean().default(false),cacheHit:z.boolean().default(false),latencyMs:z.number().nonnegative(),
  results:z.array(z.object({url:z.string(),title:z.string(),snippet:z.string(),
    // A live URL reachability observation is separate from syntax validation; never inferred.
    reachable:z.boolean().nullable().optional(),relevance:z.number().int().min(0).max(2).nullable().optional()
  }).strict())
}).strict();
export const observationsSchema=z.array(observationSchema);
const ratio=(numerator,denominator)=>denominator===0?null:numerator/denominator;
/** Offline only: no fetch, no guessed labels or assumed URL reachability. */
export function evaluateSearchQuality(corpusInput,observationsInput) {
  const corpus=corpusSchema.parse(corpusInput), observations=observationsSchema.parse(observationsInput);
  const ids=new Set(corpus.queries.map(query=>query.id));
  if(observations.some(item=>!ids.has(item.queryId))) throw new Error('Unknown query ID');
  const group=rows=>{
    let total=0,valid=0,duplicates=0,reachable=0,checked=0,labelled=0,relevant=0;
    for(const row of rows){
      const seen=new Set();
      for(const result of row.results){
        total++;
        const url=normalizeSearchUrl(result.url);
        if(url){valid++;if(seen.has(url.canonicalUrl))duplicates++;seen.add(url.canonicalUrl);}
        if(typeof result.reachable==='boolean'){checked++;if(result.reachable)reachable++;}
        if(typeof result.relevance==='number'){labelled++;if(result.relevance>=1)relevant++;}
      }
    }
    const successes=rows.filter(row=>row.ok&&row.results.some(result=>normalizeSearchUrl(result.url)&&result.title.trim()&&result.snippet.trim())).length;
    const fallback=rows.filter(row=>row.fallbackAttempted);
    const latencies=rows.map(row=>row.latencyMs).sort((a,b)=>a-b);
    return {requests:rows.length,successes,nonemptySuccessRate:ratio(successes,rows.length),
      fallbackRequests:fallback.length,fallbackSuccessRate:ratio(fallback.filter(row=>row.ok&&row.results.some(result=>normalizeSearchUrl(result.url)&&result.title.trim()&&result.snippet.trim())).length,fallback.length),
      resultCount:total,syntaxValidUrlRate:ratio(valid,total),duplicateUrlRate:ratio(duplicates,total),
      reachabilityChecked:checked,reachableUrlRate:ratio(reachable,checked),
      manuallyLabelled:labelled,manualRelevantRate:ratio(relevant,labelled),
      cacheHitRate:ratio(rows.filter(row=>row.cacheHit).length,rows.length),
      p95LatencyMs:latencies.length?latencies[Math.ceil(latencies.length*.95)-1]:null};
  };
  return {schemaVersion:1,corpusQueries:corpus.queries.length,coveredQueries:new Set(observations.map(row=>row.queryId)).size,
    overall:group(observations),providers:Object.fromEntries([...new Set(observations.map(row=>row.provider))].sort().map(provider=>[provider,group(observations.filter(row=>row.provider===provider))]))};
}
