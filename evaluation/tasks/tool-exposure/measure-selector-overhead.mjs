import {build} from 'esbuild';
import {z} from 'zod';
import {tool} from 'langchain';
import {performance} from 'node:perf_hooks';
import {join, resolve} from 'node:path';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Run from the repository root. Offline: fixture MCP contracts, no model calls.
const runtimeDir = resolve('.runtime');
await mkdir(runtimeDir, {recursive: true});
const directory = await mkdtemp(join(runtimeDir, 'selector-overhead-'));
const out = join(directory, 'api.mjs');
try {
  await build({stdin:{contents:`
    export * from './src/main/services/deep-agent/model-tool-exposure';
    export {createMcpToolContract, modelVisibleMcpToolName} from './src/main/plugins/mcp/mcp-tool-contract';
  `,resolveDir:process.cwd()},outfile:out,bundle:true,packages:'external',platform:'node',format:'esm',logLevel:'silent'});
  const api=await import(pathToFileURL(out).href);
  const bytes=s=>Buffer.byteLength(s,'utf8');
  const schema=z.object({query:z.string().min(1),limit:z.number().min(1).max(20).optional()}).strict();
  const builtin=name=>({canonicalIdentity:`builtin:${name}`,modelVisibleName:name,toolVersion:'bench-v1',provenance:{kind:'builtin',source:'roc'},
   executionScopes:['main'],effectClass:'none',riskLevel:'low',approvalPolicy:{kind:'none'},idempotencyStrategy:'none',reconcileStrategy:'none',resourceScope:'workspace'});
  const queryNames=['lookup_publication','read_publication','list_dataset','search_abstract','inspect_doi','get_metadata','validate_citation'];
  for(const n of [0,70,350]) {
   const contracts=['read_file','ls','glob','grep','ask_user','select_tools'].map(builtin);
   const runtime=contracts.filter(c=>c.modelVisibleName!=='select_tools').map(c=>tool(async()=>'',{name:c.modelVisibleName,description:'Read fixture',schema}));
   for(let i=0;i<n;i++) {
     const serverId=`public_library_${Math.floor(i/70)}`;
     const remoteToolName=`${queryNames[i%queryNames.length]}_${String(i).padStart(4,'0')}`;
     const modelVisibleName=api.modelVisibleMcpToolName(serverId,remoteToolName);
     const description='Look up a public bibliographic fixture.';
     const mcpContract=api.createMcpToolContract({serverId,remoteToolName,runtimeToolName:`${serverId}_${remoteToolName}`,transport:'stdio',inputSchema:z.toJSONSchema(schema,{io:'input'}),description});
     contracts.push({...builtin(modelVisibleName),canonicalIdentity:`mcp:${serverId}:${remoteToolName}`,provenance:{kind:'mcp',serverId},mcpContract});
     runtime.push(tool(async()=>'',{name:modelVisibleName,description,schema,metadata:{mcpContract}}));
   }
   const policy=api.createEffectiveToolPolicy({tools:contracts},'main','run',{runId:'benchmark'}); const selector=policy.createSelectToolsTool(); runtime.push(selector);
   const md=api.createRocToolExposureMiddleware(policy); const frame={tools:runtime,messages:[],state:{}};
   const run=()=>md.wrapModelCall(frame,async x=>x); const first=await run(); const selection=JSON.stringify(z.toJSONSchema(selector.schema,{io:'input'}));
   for(let i=0;i<7;i++)await run();
   const runs=[]; for(let i=0;i<25;i++){const a=performance.now();await run();runs.push(performance.now()-a)}
   runs.sort((a,b)=>a-b);
   const a=performance.now(); for(let i=0;i<400;i++)policy.isToolInCurrentGroup('read_file',{});const dispatchMs=(performance.now()-a)/400;
   console.log(JSON.stringify({registeredMcp:n,visible:first.tools.length,selectorBytes:bytes(selection),bindMedianMs:Number(runs[12].toFixed(3)),bindP95Ms:Number(runs[23].toFixed(3)),dispatchCheckMs:Number(dispatchMs.toFixed(4))}));
  }
} finally {
  await rm(directory, {recursive: true, force: true});
}
