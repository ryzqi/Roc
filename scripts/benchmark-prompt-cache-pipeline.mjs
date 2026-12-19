// Local host-side benchmark. The embeddings below are simulated, not a model evaluation.
import {build} from 'esbuild';
import {frozenV1SourcePlugin, frozenV1Commit} from '../evaluation/lib/tool-exposure/frozen-v1-source.mjs';
import {mkdir, mkdtemp, rm, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {HumanMessage} from '@langchain/core/messages';

await mkdir('.runtime', {recursive:true});
const dir = await mkdtemp('.runtime/prompt-cache-pipeline-');
try {
  await symlink(join(process.cwd(), 'node_modules'), join(dir,'node_modules'), 'dir');
  const outfile = join(dir,'api.mjs');
  await build({stdin:{resolveDir:process.cwd(),contents:`
    export {createDynamicToolMenu} from './src/main/services/deep-agent/tools/dynamic-menu';
    export {createRuntimeToolCatalog} from './src/main/services/deep-agent/tools/runtime-catalog';
    export {createUsageAccumulator,updateUsageAccumulator} from './src/main/services/deep-agent/stream-usage-accumulator';
  `}, outfile, bundle:true, platform:'node', format:'esm', packages:'external', logLevel:'silent',plugins:[frozenV1SourcePlugin()]});
  const api = await import(new URL('../'+outfile, import.meta.url));
  const clauseNames = ['spectroscopy','chromatography','calorimetry','microscopy','replication','histology','observations','pressure'];
  const tools = Array.from({length:72},(_,index)=>({name:`fixture_read_${index}`,
    description:`Read ${clauseNames[index%clauseNames.length]} calibration samples and uncertainty. ` +
      ('Measure made on the primary instrument before testing comparison conditions. '.repeat(3)),
    schema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}}));
  const allowed = new Set(tools.map(tool=>tool.name));
  const contracts = tools.map(({name})=>({canonicalIdentity:`builtin:${name}`,modelVisibleName:name,toolVersion:'v1',
    provenance:{kind:'builtin',source:'roc'},executionScopes:['main','subagent'],riskLevel:'low',effectClass:'none',
    approvalPolicy:{kind:'none'},idempotencyStrategy:'none',reconcileStrategy:'none',resourceScope:'app'}));
  const catalog = api.createRuntimeToolCatalog(contracts,tools,allowed);
  const ambient = [];
  let explicitCalls;
  for(let i=0;i<7;i++) {
    let embeddingCalls=0;
    const menu=api.createDynamicToolMenu({scope:'main',allowedTools:allowed,dense:{
      version:'fixture-v1', dimensions:2, async embed({texts,signal}) {
        embeddingCalls++;
        await sleep(12,undefined,{signal});
        return {version:'fixture-v1',vectors:texts.map(()=>[1,0])};
      }
    }});
    menu.bind(catalog);
    const query=clauseNames.map(name=>`Find ${name} calibration samples`).join('; ');
    const start=performance.now();
    const result=await menu.select([new HumanMessage({content:query,id:'fresh'})]);
    ambient.push({ms:performance.now()-start,embeddingCalls,visible:result.size});
    if(i===6) {
      const before=embeddingCalls;
      await menu.searchTool.invoke({query:'spectroscopy error',topK:2});
      explicitCalls=embeddingCalls-before;
    }
  }
  const snapshots = [];
  for(let iteration=0;iteration<7;iteration++){
    const acc=api.createUsageAccumulator();
    const start=performance.now();
    for(let n=0;n<2000;n++){
      api.updateUsageAccumulator(acc,`call-${n}`,{inputTokens:200, outputTokens:0,totalTokens:200,cacheReadTokens:100,cacheCreationTokens:null});
      api.updateUsageAccumulator(acc,`call-${n}`,{inputTokens:null,outputTokens:50,totalTokens:250,cacheReadTokens:null,cacheCreationTokens:null});
    }
    if (acc.totalTokens!==500000 || acc.cacheReadTokens!==200000) throw new Error('benchmark_usage_changed');
    snapshots.push(performance.now()-start);
  }
  const median = values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
  console.log(JSON.stringify({evidenceClass:'historical-v1-engineering',sourceCommit:frozenV1Commit,fixtureTools:tools.length,clauses:clauseNames.length,simulatedEmbeddingDelayMs:12,
    ambientMedianMs:median(ambient.map(result=>result.ms)),ambientEmbeddingCalls:ambient.at(-1).embeddingCalls,
    ambientVisible:ambient.at(-1).visible,explicitEmbeddingCalls:explicitCalls,usageEvents:4000,
    usageMedianMs:median(snapshots)},null,2));
}finally{await rm(dir,{recursive:true,force:true});}
