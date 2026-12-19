/** V2 草稿由真实宿主身份提交；不再伪造已退出的模型工具或效果租约。 */
export function proposalHost(api, fixture) {
  const windowId = 72;
  let sequence = 0;
  return {actor: {kind: 'user', id: `window:${windowId}`}, operation() {
    return {idempotencyKey: `proposal-host-${++sequence}`, submit: action =>
      api.withResearchHumanContext({projectId: fixture.project.id, windowId,
        capability: 'research.proposals.submit'}, action)};
  }};
}
