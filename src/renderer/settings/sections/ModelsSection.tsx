import {DetailsMotion} from '../../shared/DetailsMotion';
import {DesktopIcon} from '../../shared/DesktopIcon';
import {ChoiceField} from '../../shared/ChoiceField';
import {AnchoredPopover} from '../../shell/AnchoredPopover';
import {inferProviderType} from '../provider-inference';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {ChevronRight} from 'reicon-react/icons/ChevronRight';
import {Plus} from 'reicon-react/icons/Plus';
import {Refresh} from 'reicon-react/icons/Refresh';
import {Trash2} from 'reicon-react/icons/Trash2';
import type { ProviderConfig, ProviderTestResult, RemoteModelEntry } from '../../../shared/types';
import { buildProviderModelKey, parseProviderModelKey } from '../../../shared/provider-model-key';
import { useAsyncAction } from '../../app/use-async-resource';
import {ConfirmDialog} from '../../shell/ConfirmDialog';
import {
  CREATABLE_PROVIDER_TYPES,
  DEFAULT_PROVIDER_ENDPOINTS,
  PROVIDER_TYPE_LABELS,
  createModelDraft,
  createModelDraftFromRemote,
  createProviderDraft,
  credentialRefFor,
  modelOptions,
  testableModelOptions
} from '../settings-rules';
import type { SettingsStore } from '../settings-scope';
import { RemoteModelPicker } from '../RemoteModelPicker';
import { clearProviderSecret, setProviderSecret, testProvider } from '../settings-store';
import { useSettingsEditorBusy, useSettingsEditorTransition, useTransientSettingsEditor } from '../settings-editor-guard';
import {
  ActionButton,
  CheckboxField,
  NumberField,
  SelectField,
  FormNote,
  FormSection,
  TextField,
  formButtonClass,
  formInputClass,
  formSecondaryButtonClass
} from '../../shared/form-ui';

function onlyModel(providers: ProviderConfig[]) {
  const enabled = modelOptions(providers.filter(provider => provider.enabled)).filter(option => option.enabled);
  return enabled.length === 1 && enabled[0].modelId.trim() ? enabled[0] : null;
}

export function ModelsSection({ store }: { store: SettingsStore }): React.JSX.Element {
  const providers = store.draft?.providers ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const transition = useSettingsEditorTransition();
  const busy = useSettingsEditorBusy();
  const provider = providers.find((entry) => entry.id === selectedId) ?? providers[0] ?? null;
  const suggestion = onlyModel(providers);

  if (store.draft === null) {
    return <FormNote testId="settings-models-unavailable">设置尚未读取完成。</FormNote>;
  }

  return (
    <FormSection title="模型与服务" testId="settings-section-models-body">
      {provider === null ? <p className="text-ink-muted" data-testid="settings-models-empty">尚未添加供应商</p> : null}
      <div className="form-action-row">
        {provider === null ? null : (
          <label className="flex min-w-0 flex-col gap-2">
            <span className="text-ink-muted text-[length:var(--font-meta-size)]">供应商</span>
            <ChoiceField value={provider.id} disabled={busy} onChange={choiceValue => {
              const id = choiceValue;
              if (id !== provider.id) transition(() => setSelectedId(id));
            }}
              data-testid="settings-provider-select" className={formInputClass}>
              {providers.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name || entry.id}{entry.enabled ? '' : '（已停用）'}
                </option>
              ))}
            </ChoiceField>
          </label>
        )}
        <button type="button" data-testid="settings-provider-add" className={formButtonClass}
          disabled={busy}
          onClick={() => transition(() => {
            const created = createProviderDraft(CREATABLE_PROVIDER_TYPES[0] ?? 'custom', providers.map((entry) => entry.id));
            store.update((next) => { next.providers.push(created); });
            setSelectedId(created.id);
          })}>
          <DesktopIcon glyph={Plus} />新增供应商
        </button>
      </div>
      {/* Provider identity owns sensitive inputs and async feedback. Switching providers
          unmounts this editor; async writes still target an ID, never a mutable array index. */}
      {provider === null ? null : <ProviderEditor key={provider.id} provider={provider} store={store} />}
      {suggestion === null || (store.draft.defaultModelId !== null && store.draft.defaultModelId !== suggestion.key) ? null :
        <CheckboxField label={`将 ${suggestion.label} 设为默认模型`} testId="settings-only-model"
          checked={store.draft.defaultModelId === suggestion.key} disabled={busy}
          onChange={checked => store.update(next => {
            if (onlyModel(next.providers)?.key !== suggestion.key || next.defaultModelId !== (checked ? null : suggestion.key)) return;
            next.defaultModelId = checked ? suggestion.key : null;
          })}/>}
    </FormSection>
  );
}

function ModelAdvancedOptions({ hasIssue, testId, children }: {
  hasIssue: boolean;
  testId: string;
  children: ReactNode;
}): React.JSX.Element {
  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // Reveal invalid options without closing the editor when the user fixes them.
    if (hasIssue && disclosure.current !== null) disclosure.current.open = true;
  }, [hasIssue]);
  return (
    <DetailsMotion ref={disclosure} className="group" data-testid={testId}>
      <summary className="flex w-fit cursor-default list-none items-center gap-1 rounded-control py-1 text-ink-muted hover:text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring">
        <DesktopIcon glyph={ChevronRight} className="group-open:rotate-90" />参数与能力
      </summary>
      {children}
    </DetailsMotion>
  );
}

function ProviderEditor({ provider, store }: { provider: ProviderConfig; store: SettingsStore }): React.JSX.Element {
  const [protocolOpen, setProtocolOpen] = useState(false);
  const [manualProtocol, setManualProtocol] = useState(() => {
    const inferred = inferProviderType(provider.endpoint);
    return inferred !== provider.type;
  });
  const editorBusy = useSettingsEditorBusy();
  // Validation paths use array positions; resolve the selected identity on every
  // render so replacing or reordering the shared draft cannot move its feedback.
  const providerIndex = store.draft?.providers.findIndex((entry) => entry.id === provider.id);
  const issueFor = (field: string): string | undefined =>
    store.issues?.find((issue) => issue.path === `providers.${providerIndex}.${field}`)?.message;
  const [secretInput, setSecretInput] = useState('');
  const secretInFlight = useRef(false);
  const lifetime = useRef(0);
  useEffect(() => () => { lifetime.current++; secretInFlight.current = false; }, [store.client]);
  const [clearSecretOpen, setClearSecretOpen] = useState(false);
  const [removeProviderOpen, setRemoveProviderOpen] = useState(false);
  const [removeModelIndex, setRemoveModelIndex] = useState<number | null>(null);
  const [selectedTestModel, setSelectedTestModel] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ modelId: string; config: string; result: ProviderTestResult } | null>(null);
  const [pullModelsOpen, setPullModelsOpen] = useState(false);
  const patchProvider = (mutator: (entry: ProviderConfig) => void): void => {
    store.update((next) => {
      const target = next.providers.find((entry) => entry.id === provider.id);
      if (target !== undefined) mutator(target);
    });
  };
  const patchModel = (index: number, mutator: (model: ProviderConfig['models'][number]) => void): void => {
    patchProvider((entry) => {
      const model = entry.models[index];
      if (model !== undefined) mutator(model);
    });
  };
  const testModelOptions = useMemo(() => testableModelOptions([provider], provider.id), [provider]);
  const testModelId = testModelOptions.find((model) => model.key === selectedTestModel)?.key ?? testModelOptions[0]?.key ?? null;
  const stored = store.snapshot?.providerSecretStatus.find((entry) => entry.providerId === provider.id)?.stored ?? false;
  const config = JSON.stringify(provider);
  const savedProvider = store.base?.providers.find((entry) => entry.id === provider.id);
  // Connectivity uses persisted backend settings, so never present a test of stale settings
  // as a verdict on the currently edited endpoint/model.
  const saved = config === JSON.stringify(savedProvider);
  const visibleTestResult = testResult?.modelId === testModelId && testResult.config === config ? testResult.result : null;
  const setSecret = useAsyncAction(
    (input: { providerId: string; plaintext: string }) => setProviderSecret(store.client, input), { label: '保存供应商密钥' }
  );
  const clearSecret = useAsyncAction((providerId: string) => clearProviderSecret(store.client, providerId), { label: '清除供应商密钥' });
  const test = useAsyncAction(
    (input: { providerId: string; modelId: string }) => testProvider(store.client, input), { label: '测试供应商连通' }
  );
  useTransientSettingsEditor({
    label: '供应商密钥',
    dirty: secretInput.length > 0,
    busy: setSecret.pending || clearSecret.pending,
    pendingRef: secretInFlight,
    discard: () => setSecretInput('')
  });

  return (
    <>
      <div className="form-grid">
        <TextField label="名称" value={provider.name} onChange={(name) => patchProvider((entry) => void (entry.name = name))}
          issue={issueFor('name')} testId="settings-provider-name" />
      </div>
      <TextField label="接入地址" value={provider.endpoint}
        issue={issueFor('endpoint')}
        onChange={(endpoint) => patchProvider((entry) => {
          entry.endpoint = endpoint;
          const inferred = inferProviderType(endpoint, secretInput);
          if (!manualProtocol && inferred !== null) entry.type = inferred;
        })} testId="settings-provider-endpoint" />
      <div className="form-action-row">
        <span className="text-ink-muted" data-testid="settings-provider-protocol-status">
          {PROVIDER_TYPE_LABELS[provider.type]}{manualProtocol ? '（手动设置）' : inferProviderType(provider.endpoint, secretInput) === provider.type ? '（已自动识别协议）' : ''}
        </span>
        <AnchoredPopover label="高级选项" open={protocolOpen && !editorBusy} onOpenChange={setProtocolOpen}
          renderTrigger={props => <button {...props} disabled={editorBusy} className={formSecondaryButtonClass}>高级选项</button>}>
          <div className="flex min-w-0 flex-col gap-3 p-3">
            <SelectField label="连接协议" value={provider.type} disabled={editorBusy}
              options={CREATABLE_PROVIDER_TYPES.map(type => ({value: type, label: PROVIDER_TYPE_LABELS[type]}))}
              issue={issueFor('type')} onChange={type => {
                if (editorBusy) return;
                setManualProtocol(true); patchProvider(entry => void (entry.type = type));
              }} testId="settings-provider-type"/>
            <button type="button" disabled={editorBusy || !manualProtocol} className={formSecondaryButtonClass} onClick={() => {
              if (editorBusy) return;
              setManualProtocol(false);
              const inferred = inferProviderType(provider.endpoint, secretInput);
              if (inferred !== null) patchProvider(entry => void (entry.type = inferred));
            }}>恢复自动识别</button>
          </div>
        </AnchoredPopover>
      </div>
      {issueFor('type') ? <FormNote tone="warn">{issueFor('type')}</FormNote> : null}
      <CheckboxField label="启用供应商" checked={provider.enabled}
        onChange={(enabled) => patchProvider((entry) => void (entry.enabled = enabled))} testId="settings-provider-enabled" />

      <div className="flex flex-col gap-2 pt-4">
        <div className="form-action-row">
          <TextField label="API Key" type="password" value={secretInput} onChange={secret => {
            setSecretInput(secret);
            if (manualProtocol) return;
            const defaultEndpoint = DEFAULT_PROVIDER_ENDPOINTS[provider.type];
            const inferred = inferProviderType(provider.endpoint === defaultEndpoint ? '' : provider.endpoint, secret);
            if (inferred !== null) patchProvider(entry => {
              if (entry.endpoint === defaultEndpoint && DEFAULT_PROVIDER_ENDPOINTS[inferred]) entry.endpoint = DEFAULT_PROVIDER_ENDPOINTS[inferred]!;
              entry.type = inferred;
            });
          }}
            disabled={setSecret.pending || clearSecret.pending}
            placeholder={stored ? '输入新密钥以替换' : '输入密钥'} testId="settings-provider-secret-input" />
          <ActionButton data-testid="settings-provider-secret-save" loading={setSecret.pending} loadingLabel="保存中…"
            disabled={setSecret.pending || clearSecret.pending || secretInput.trim().length === 0}
            onClick={() => {
              if (secretInFlight.current || secretInput.trim().length === 0) return;
              secretInFlight.current = true;
              const requestLifetime = lifetime.current;
              void setSecret.run({ providerId: provider.id, plaintext: secretInput }).then((result) => {
                if (lifetime.current !== requestLifetime || !result.ok) return;
                setSecretInput('');
                // safeStorage owns plaintext; only its reference enters the shared draft.
                patchProvider((entry) => void (entry.credentialRef = credentialRefFor(provider.id)));
                store.reload();
              }).finally(() => {
                if (lifetime.current === requestLifetime) secretInFlight.current = false;
              });
            }}>
            保存密钥
          </ActionButton>
          <button type="button" data-testid="settings-provider-secret-clear" className={formButtonClass}
            disabled={clearSecret.pending || setSecret.pending || !stored} onClick={() => { clearSecret.reset(); setClearSecretOpen(true); }}>
            清除密钥
          </button>
        </div>
        <span className="text-ink-muted text-[length:var(--font-meta-size)]" role="status"
          data-testid="settings-provider-secret-status" data-stored={String(stored)}>{stored ? '已配置' : '未配置'}</span>
        {setSecret.error === null ? null : <FormNote tone="warn" testId="settings-provider-secret-error">{setSecret.error}</FormNote>}
        {clearSecret.error === null ? null : <FormNote tone="warn" testId="settings-provider-secret-clear-error">{clearSecret.error}</FormNote>}
      </div>

      <section className="flex flex-col gap-3 pt-4" aria-label="模型">
        <header className="flex flex-wrap items-center gap-2">
          <h4 className="mr-auto font-medium text-ink-primary">模型</h4>
          <button type="button" data-testid="settings-model-pull" onClick={() => setPullModelsOpen(true)} className={formSecondaryButtonClass}>
            <DesktopIcon glyph={Refresh} />拉取模型
          </button>
          <button type="button" data-testid="settings-model-add" className={formSecondaryButtonClass}
            onClick={() => patchProvider((entry) => void entry.models.push(createModelDraft()))}>
            <DesktopIcon glyph={Plus} />手动添加
          </button>
        </header>
        {provider.models.length === 0 ? <p className="text-ink-muted" data-testid="settings-models-list-empty">尚未添加模型</p> : null}
        <ul className="flex flex-col gap-6">
          {provider.models.map((model, modelIndex) => (
            <li key={`${provider.id}:${modelIndex}`} className="settings-model-row flex flex-col gap-3 py-4 first:pt-0" data-testid={`settings-model-${modelIndex}`}>
              <div className="form-grid">
                <TextField label="模型标识" value={model.id}
                  issue={issueFor(`models.${modelIndex}.id`)}
                  onChange={(id) => patchModel(modelIndex, (target) => void (target.id = id))} testId={`settings-model-id-${modelIndex}`} />
                <TextField label="显示名称" value={model.displayName}
                  issue={issueFor(`models.${modelIndex}.displayName`)}
                  onChange={(displayName) => patchModel(modelIndex, (target) => void (target.displayName = displayName))} testId={`settings-model-name-${modelIndex}`} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <CheckboxField label="启用模型" checked={model.enabled}
                  onChange={(enabled) => patchModel(modelIndex, (target) => void (target.enabled = enabled))} testId={`settings-model-enabled-${modelIndex}`} />
                <button type="button" data-testid={`settings-model-remove-${modelIndex}`} onClick={() => setRemoveModelIndex(modelIndex)}
                  className={`settings-row-action ${formSecondaryButtonClass}`} aria-label={`移除模型 ${model.displayName || model.id}`}>
                  <DesktopIcon glyph={Trash2} />移除模型
                </button>
              </div>
              <ModelAdvancedOptions testId={`settings-model-advanced-${modelIndex}`}
                hasIssue={issueFor(`models.${modelIndex}.options.temperature`) !== undefined || issueFor(`models.${modelIndex}.options.maxTokens`) !== undefined}>
                <div className="flex flex-col gap-3 p-1 pt-3">
                  <div className="form-grid">
                    <NumberField label="温度" value={model.options?.temperature} allowEmpty step={0.1} min={0}
                      issue={issueFor(`models.${modelIndex}.options.temperature`)}
                      onChange={(temperature) => patchModel(modelIndex, (target) => {
                        target.options = { ...(target.options ?? {}) };
                        if (typeof temperature !== 'number') delete target.options.temperature;
                        else target.options.temperature = temperature;
                      })} testId={`settings-model-temperature-${modelIndex}`} />
                    <NumberField label="最大 token" value={model.options?.maxTokens} allowEmpty min={1}
                      issue={issueFor(`models.${modelIndex}.options.maxTokens`)}
                      onChange={(maxTokens) => patchModel(modelIndex, (target) => {
                        target.options = { ...(target.options ?? {}) };
                        if (typeof maxTokens !== 'number') delete target.options.maxTokens;
                        else target.options.maxTokens = maxTokens;
                      })} testId={`settings-model-maxtokens-${modelIndex}`} />
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-3">
                    <CheckboxField label="流式输出" checked={model.supportsStreaming}
                      onChange={(value) => patchModel(modelIndex, (target) => void (target.supportsStreaming = value))} testId={`settings-model-streaming-${modelIndex}`} />
                    <CheckboxField label="工具调用" checked={model.supportsToolCalls}
                      onChange={(value) => patchModel(modelIndex, (target) => void (target.supportsToolCalls = value))} testId={`settings-model-tools-${modelIndex}`} />
                    <CheckboxField label="图片输入" checked={model.supportsImages}
                      onChange={(value) => patchModel(modelIndex, (target) => void (target.supportsImages = value))} testId={`settings-model-images-${modelIndex}`} />
                    <CheckboxField label="思考" checked={model.options?.thinking === true}
                      onChange={(thinking) => patchModel(modelIndex, (target) => { target.options = { ...(target.options ?? {}), thinking }; })} testId={`settings-model-thinking-${modelIndex}`} />
                  </div>
                </div>
              </ModelAdvancedOptions>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2 pt-4" aria-label="连接测试">
        <div className="form-action-row">
          <label className="flex min-w-0 flex-col gap-2">
            <span className="text-ink-muted text-[length:var(--font-meta-size)]">测试模型</span>
            <ChoiceField value={testModelId ?? ''} data-testid="settings-test-model" className={formInputClass}
              onChange={choiceValue => { setSelectedTestModel(choiceValue); setTestResult(null); test.reset(); }}>
              {testModelOptions.length === 0 ? <option value="">无可测试模型</option> : null}
              {testModelOptions.map((model) => <option key={model.key} value={model.key}>{model.label}</option>)}
            </ChoiceField>
          </label>
          <ActionButton data-testid="settings-test-provider" loading={test.pending} loadingLabel="测试中…"
            disabled={test.pending || testModelId === null || !saved} aria-describedby={!saved ? 'settings-test-save-required' : undefined}
            onClick={() => {
              if (testModelId === null || !saved) return;
              setTestResult(null);
              void test.run({ providerId: provider.id, modelId: testModelId }).then((outcome) => {
                if (outcome.ok) setTestResult({ modelId: testModelId, config, result: outcome.data });
              });
            }}>测试连通</ActionButton>
        </div>
        {saved ? null : <p id="settings-test-save-required" className="text-ink-muted text-[length:var(--font-meta-size)]">保存设置后可测试此供应商</p>}
        {test.error === null ? null : <FormNote tone="warn" testId="settings-test-error">{test.error}</FormNote>}
        {visibleTestResult === null ? null : (
          <FormNote tone={visibleTestResult.status === 'ready' ? 'default' : 'warn'} testId="settings-test-result">
            {visibleTestResult.status === 'ready'
              ? `连通：${visibleTestResult.latencyMs === null ? '未返回延迟' : `${visibleTestResult.latencyMs} ms`}`
              : `不连通：${visibleTestResult.error ?? '未知原因'}`}
          </FormNote>
        )}
      </section>
      <div className="pt-4">
        <button type="button" data-testid="settings-provider-remove" onClick={() => setRemoveProviderOpen(true)}
          disabled={setSecret.pending || clearSecret.pending} className={formSecondaryButtonClass}>
          <DesktopIcon glyph={Trash2} />移除供应商
        </button>
      </div>

      <RemoteModelPicker open={pullModelsOpen} client={store.client} endpoint={provider.endpoint} providerId={provider.id}
        existingIds={provider.models.map((model) => model.id)} testId="settings-provider-models-pull" onClose={() => setPullModelsOpen(false)}
        onConfirm={(entries: RemoteModelEntry[]) => {
          patchProvider((entry) => {
            for (const picked of entries) {
              if (!entry.models.some((model) => model.id === picked.id)) entry.models.push(createModelDraftFromRemote(picked.id));
            }
          });
          setPullModelsOpen(false);
        }} />
      <ConfirmDialog open={clearSecretOpen} title="清除供应商密钥？"
        message={`将立即删除 ${provider.name || provider.id} 已保存的 API Key。`} detail="下次调用前需要重新录入密钥。"
        confirmLabel="清除密钥" pending={clearSecret.pending} error={clearSecret.error} tone="destructive" testId="settings-secret-clear-confirm" onCancel={() => setClearSecretOpen(false)}
        onConfirm={() => {
          if (secretInFlight.current) return;
          secretInFlight.current = true;
          const requestLifetime = lifetime.current;
          void clearSecret.run(provider.id).then((result) => {
            if (lifetime.current === requestLifetime && result.ok) {
              setClearSecretOpen(false);
              store.reload();
            }
          }).finally(() => {
            if (lifetime.current === requestLifetime) secretInFlight.current = false;
          });
        }} />
      <ConfirmDialog open={removeProviderOpen} title="移除供应商？"
        message={`将移除 ${provider.name || provider.id} 及其模型。`} detail="保存设置后生效；已存密钥会保留。"
        confirmLabel="移除供应商" tone="destructive" testId="settings-provider-remove-confirm" onCancel={() => setRemoveProviderOpen(false)}
        onConfirm={() => {
          setRemoveProviderOpen(false);
          store.update((next) => {
            next.providers = next.providers.filter((entry) => entry.id !== provider.id);
            if (next.defaultModelId !== null && parseProviderModelKey(next.defaultModelId)?.providerId === provider.id) next.defaultModelId = null;
          });
        }} />
      <ConfirmDialog open={removeModelIndex !== null} title="移除模型？"
        message={`将移除 ${provider.models[removeModelIndex ?? -1]?.displayName || provider.models[removeModelIndex ?? -1]?.id || '此模型'}。`}
        detail="保存设置后生效；若为默认模型，将同时清除默认选择。" confirmLabel="移除模型" tone="destructive"
        testId="settings-model-remove-confirm" onCancel={() => setRemoveModelIndex(null)}
        onConfirm={() => {
          const index = removeModelIndex;
          setRemoveModelIndex(null);
          if (index === null) return;
          store.update((next) => {
            const target = next.providers.find((entry) => entry.id === provider.id);
            const model = target?.models[index];
            if (target === undefined || model === undefined) return;
            if (next.defaultModelId === buildProviderModelKey(provider.id, model.id)) next.defaultModelId = null;
            target.models.splice(index, 1);
          });
        }} />
    </>
  );
}
