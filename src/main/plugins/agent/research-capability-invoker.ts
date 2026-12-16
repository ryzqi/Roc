import type {RocCapabilityRegistry} from '../../kernel/types';

/** 只复用调用守卫；命名空间、项目绑定校验和业务合同留在工具工厂。 */
export function createResearchCapabilityInvoker(input: {
  capabilities: RocCapabilityRegistry;
  signal: AbortSignal;
  assertActive?: () => void;
}, scope?: {projectId: string}) {
  const active = () => {
    input.signal.throwIfAborted();
    input.assertActive?.();
  };
  const invoke = async <TOutput = unknown>(
    name: string,
    request: Record<string, unknown>,
    // impact 原先先解析输出再检查取消，保留其错误优先级。
    decodeBeforeGuard?: (value: unknown) => TOutput
  ): Promise<TOutput> => {
    active();
    const value = await input.capabilities.invoke<Record<string, unknown>, TOutput>(name,
      scope === undefined ? request : {...request, projectId: scope.projectId}, input.signal);
    const result = decodeBeforeGuard === undefined ? value : decodeBeforeGuard(value);
    active();
    return result;
  };
  const parse = async <TOutput>(name: string, request: Record<string, unknown>, output: {parse(value: unknown): TOutput}): Promise<TOutput> =>
    output.parse(await invoke(name, request));
  return {active, invoke, parse};
}
