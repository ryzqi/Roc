import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

// 只构造历史快照，验证旧拥有者/任务账本的恢复；不注册任何 V2 模型入口。
export function compileLegacyResearchManifest(api, input) {
  const result = api.compileRunCapabilityManifest(input);
  const names = ['research_run_stage','research_review_execute_query','research_review_get_query','research_review_cancel_query'];
  for (const name of names) assert.equal(result.manifest.tools.some(tool => tool.modelVisibleName === name), false);
  const {manifestHash:_manifestHash, ...body} = structuredClone(result.manifest);
  body.tools.push(...names.map(name => ({canonicalIdentity:`research:${name}`, toolVersion:'roc-research-tool-v1',
    modelVisibleName:name, provenance:{kind:'builtin',source:'roc'}, executionScopes:['main'],
    riskLevel:name==='research_review_get_query'?'low':'medium',
    effectClass:name==='research_review_get_query'?'none':'external_call', approvalPolicy:{kind:'none'},
    idempotencyStrategy:name==='research_review_get_query'?'none':'tool_call',
    reconcileStrategy:name==='research_review_get_query'?'none':'manual_confirmation', resourceScope:'app'})));
  return {...result,manifest:{...body,manifestHash:createHash('sha256').update(JSON.stringify(body)).digest('hex')}};
}
