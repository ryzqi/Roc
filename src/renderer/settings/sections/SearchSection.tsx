import {useRef, useState} from 'react';
import type {SearchProviderMetadata, SearchPublicConfig, SearchSettingsSaveRequest} from '../../../shared/search';
import type {RocClient} from '../../shared/roc-client';
import {ActionButton, CheckboxField, FormNote, FormSection, NumberField, SelectField, TextField} from '../../shared/form-ui';
import {DetailsMotion} from '../../shared/DetailsMotion';
import {FlowMotion} from '../../shared/FlowMotion';
import {ListMotion} from '../../shared/ListMotion';
import {ConfirmDialog} from '../../shell/ConfirmDialog';
import {ModalShell} from '../../shell/ModalShell';
import {useSettingsEditorTransition, useTransientSettingsEditor} from '../settings-editor-guard';
import {useSearchSettings, type SearchSettingsController} from './use-search-settings';
import './search-settings.css';

type PublicProvider = SearchPublicConfig['providers'][SearchProviderMetadata['id']];
type Credential = PublicProvider['credentials'][number];
type PolicyDraft = {revision: number; enabled: boolean; priority: number; rotation: PublicProvider['rotation']; limit: number; email: string};
type Confirmation = {kind: 'test' | 'recover' | 'remove'; credential: Credential | null};
const statusLabels: Record<string, string> = {
  untested: '未验证', healthy: '正常', invalid: '密钥无效', blocked: '权限不足', cooldown: '冷却中',
  quota_exhausted: '额度耗尽', disabled: '已停用', degraded: '服务降级'
};
const periodLabels = {calendar_month: '每月', utc_day: '每日（UTC）', lifetime: '累计'};
const displayTime = (value: string | null): string => value ? new Date(value).toLocaleString() : '尚无记录';
const format = (value: number): string => value.toLocaleString(undefined, {maximumFractionDigits: 6});

export default function SearchSection({client}: {client: RocClient}): React.JSX.Element {
  const control = useSearchSettings(client);
  const transition = useSettingsEditorTransition();
  return <FormSection title="搜索与网络" testId="settings-section-search-body">
    <div className="search-settings-actions">
      <span>仅使用免费额度 · 自动切换服务</span>
      <ActionButton variant="compact" disabled={control.busy} onClick={() => transition(control.refresh)} data-testid="search-refresh">刷新状态</ActionButton>
    </div>
    <FormNote testId="search-free-policy">本地预算到达上限即停止调用。同一服务的多个 Key 共享预算，不增加免费额度。请在供应商账户关闭 PAYG、自动充值和付费升级；其他应用的用量不会计入 Roc 的本地估算。</FormNote>
    <FlowMotion change={control.error ?? control.notice}><div className="search-settings-feedback" role={control.error ? 'alert' : 'status'} aria-atomic="true" data-testid="search-feedback">
      {control.error ?? control.notice}
    </div></FlowMotion>
    {control.data ? <>
      <p className="text-ink-muted" data-testid="search-metrics">本次启动：{control.data.metrics.requestCount} 次请求 · {control.data.metrics.cacheHitCount} 次缓存命中 · {control.data.metrics.failureCount} 次失败</p>
      {control.data.settings.catalog.map(metadata => <ProviderEditor key={metadata.id} metadata={metadata} control={control} />)}
    </> : !control.error ? <p role="status">正在读取搜索设置…</p> : null}
  </FormSection>;
}

function ProviderEditor({metadata, control}: {metadata: SearchProviderMetadata; control: SearchSettingsController}): React.JSX.Element {
  const {data, busy, client, act} = control;
  const snapshot = data!.settings;
  const config = snapshot.config.providers[metadata.id];
  const state = data!.status.providers.find(entry => entry.providerId === metadata.id);
  const usage = data!.usage.providers.find(entry => entry.providerId === metadata.id);
  const metrics = data!.metrics.providers.find(entry => entry.providerId === metadata.id);
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [editor, setEditor] = useState<Credential | 'add' | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const prefix = `search-${metadata.id}`;
  const available = metadata.availability === 'ready';
  const baseline: PolicyDraft = {revision: snapshot.config.revision, enabled: config.enabled, priority: config.priority,
    rotation: config.rotation, limit: config.budget.localHardLimit, email: config.contactEmail};
  const value = draft ?? baseline;
  const dirty = draft !== null && Object.entries(baseline).some(([key, entry]) => key !== 'revision' && entry !== draft[key as keyof PolicyDraft]);
  useTransientSettingsEditor({label: `${metadata.name} 搜索配置`, dirty, busy: false, discard: () => setDraft(null)});
  const change = (patch: Partial<PolicyDraft>): void => {setDraft({...value, ...patch});};
  const savePolicy = (): void => {
    const policy: SearchSettingsSaveRequest = {revision: value.revision, providers: {[metadata.id]: {
      enabled: value.enabled, priority: value.priority, rotation: value.rotation,
      budget: {...config.budget, localHardLimit: value.limit}, contactEmail: value.email.trim()
    }}};
    void act(() => client.api.search.saveSettings(policy), () => setDraft(null), `${metadata.name} 配置已保存。`);
  };
  const finishConfirmation = async (): Promise<void> => {
    if (!confirm) return;
    const request = {providerId: metadata.id, credentialId: confirm.credential?.id ?? null};
    if (confirm.kind === 'remove' && request.credentialId) {
      await act(() => client.api.search.removeCredential({...request, credentialId: request.credentialId!}),
        () => setConfirm(null), 'API Key 已删除。');
    } else {
      await act(() => confirm.kind === 'recover'
        ? client.api.search.recoverProvider({...request, confirmedProviderReset: true})
        : request.credentialId ? client.api.search.testCredential({...request, credentialId: request.credentialId})
          : client.api.search.testProvider({providerId: metadata.id}), result => {
        setConfirm(null);
        control.setNotice(`${metadata.name}：${result.ok ? '验证成功' : '验证未通过'}。${result.message}（${result.code}）`);
      });
    }
  };
  return <DetailsMotion className="search-provider" data-testid={prefix}>
    <summary className="search-provider-summary" data-testid={`${prefix}-summary`}>
      <span>{metadata.name}</span>
      <span className="text-ink-muted">{available ? `${!config.enabled ? '已停用' : metadata.requiresApiKey && !config.credentials.some(key => key.enabled) ? '待配置' : statusLabels[state?.health ?? 'healthy']} · ${config.credentials.length} 个 Key` : '尚未接入'}</span>
    </summary>
    <div className="search-provider-body">
      <p>{metadata.description}</p>
      <p className="text-ink-muted">{metadata.freePlan.description}</p>
      <div className="search-settings-actions">
        {metadata.keyPortalUrl ? <ActionButton variant="compact" disabled={busy} data-testid={`${prefix}-key-page`}
          onClick={() => void act(() => client.api.search.openProviderPage({providerId: metadata.id, kind: 'key'}))}>获取 API Key ↗</ActionButton> : null}
        <ActionButton variant="compact" disabled={busy} data-testid={`${prefix}-docs`}
          onClick={() => void act(() => client.api.search.openProviderPage({providerId: metadata.id, kind: 'docs'}))}>官方文档 ↗</ActionButton>
      </div>
      {available ? <>
        <CheckboxField label="启用此服务" checked={value.enabled} disabled={busy} onChange={enabled => change({enabled})} testId={`${prefix}-enabled`} />
        <div className="search-policy-fields">
          <NumberField label="服务优先级（小值优先）" value={value.priority} min={0} max={1000} disabled={busy}
            onChange={priority => change({priority: priority ?? 0})} testId={`${prefix}-priority`} />
          <NumberField label={`本地预算上限（${periodLabels[config.budget.period]} · ${config.budget.unit}）`}
            value={value.limit} min={0} max={1_000_000_000} step={config.budget.unit === 'usd' ? 0.001 : 1} disabled={busy}
            onChange={limit => change({limit: limit ?? 0})} testId={`${prefix}-budget`} />
          {metadata.supportsMultipleKeys ? <SelectField label="Key 使用顺序" value={value.rotation} disabled={busy}
            onChange={rotation => change({rotation})} options={[{value: 'round_robin', label: '轮询'}, {value: 'failover', label: '故障切换'}, {value: 'priority', label: '优先级'}]} testId={`${prefix}-rotation`} /> : null}
          {metadata.acceptsContactEmail ? <TextField label="联系邮箱（mailto）" value={value.email} disabled={busy}
            onChange={email => change({email})} testId={`${prefix}-email`} /> : null}
        </div>
        <div className="search-settings-actions">
          <ActionButton variant="primary" disabled={busy || !dirty} onClick={savePolicy} data-testid={`${prefix}-save`}>保存配置</ActionButton>
          {dirty ? <ActionButton disabled={busy} onClick={() => setDraft(null)} data-testid={`${prefix}-discard`}>还原修改</ActionButton> : null}
        </div>
        {usage ? <dl className="search-usage" data-testid={`${prefix}-usage`}>
          <dt>Roc 本地估算</dt><dd>{format(usage.estimatedUsed)} / {format(usage.localHardLimit)} {usage.unit} · 预计剩余 {format(usage.estimatedRemaining)}</dd>
          <dt>当前周期起点</dt><dd>{displayTime(usage.periodStart)}</dd>
          <dt>供应商确认余额</dt><dd>{usage.providerConfirmedRemaining === null ? '尚未查询' : `${format(usage.providerConfirmedRemaining)} ${usage.unit}（${displayTime(usage.providerConfirmedAt)}）`}</dd>
        </dl> : null}
        {config.credentials.length === 0 ? <p className="text-ink-muted" data-testid={`${prefix}-empty`}>
          {metadata.anonymousAccess === 'none' ? '尚未配置 API Key；此服务会被跳过。' : metadata.anonymousAccess === 'limited' ? '尚未配置 API Key；使用官方匿名接口，可能受更严格限制。' : '使用公开接口，无需 API Key。'}
        </p> : null}
        <ListMotion ids={config.credentials.map(key => key.id)} regionRef={list} scope={metadata.id}>
          <div ref={list} className="search-credentials">
            {config.credentials.map(credential => {
              const runtime = state?.credentials.find(entry => entry.credentialId === credential.id);
              return <div key={credential.id} data-motion-row={credential.id} className="search-credential" data-testid={`${prefix}-credential`}>
                <div className="search-settings-actions"><strong>{credential.label}</strong><span className="select-text">{credential.masked}</span>
                  <span>{statusLabels[runtime?.status ?? (credential.enabled ? 'untested' : 'disabled')]}</span></div>
                <p className="text-ink-muted">最近调用：{displayTime(runtime?.lastUsedAt ?? null)}
                  {runtime?.lastFailureCode ? ` · 最近失败：${runtime.lastFailureCode}` : ''}
                  {runtime?.cooldownUntil ? ` · 冷却至 ${displayTime(runtime.cooldownUntil)}` : ''}</p>
                <div className="search-settings-actions">
                  <ActionButton variant="compact" disabled={busy} onClick={() => setConfirm({kind: 'test', credential})}>验证</ActionButton>
                  <ActionButton variant="compact" disabled={busy} onClick={() => setEditor(credential)}>修改名称</ActionButton>
                  <ActionButton variant="compact" disabled={busy} onClick={() => void act(() => client.api.search.enableCredential({providerId: metadata.id,
                    credentialId: credential.id, enabled: !credential.enabled}))}>{credential.enabled ? '停用' : '启用'}</ActionButton>
                  <ActionButton variant="compact" disabled={busy} onClick={() => setConfirm({kind: 'remove', credential})}>删除</ActionButton>
                  {runtime?.status === 'quota_exhausted' || runtime?.status === 'blocked' ? <ActionButton variant="compact" disabled={busy}
                    onClick={() => setConfirm({kind: 'recover', credential})}>额度恢复后探测</ActionButton> : null}
                </div>
                {config.rotation === 'priority' && metadata.supportsMultipleKeys ? <NumberField key={`${credential.priority}:${snapshot.config.revision}`}
                  label="Key 优先级（小值优先，立即保存）" value={credential.priority} min={0} max={1000} disabled={busy}
                  onChange={priority => void act(() => client.api.search.prioritizeCredential({providerId: metadata.id, credentialId: credential.id, priority: priority ?? 0}))}
                  testId={`${prefix}-key-priority-${credential.id}`} /> : null}
              </div>;
            })}
          </div>
        </ListMotion>
        <div className="search-settings-actions">
          {metadata.maxActiveKeys > 0 ? <ActionButton disabled={busy || config.credentials.length >= 32} onClick={() => setEditor('add')} data-testid={`${prefix}-add`}>添加 API Key</ActionButton> : null}
          <ActionButton disabled={busy} onClick={() => setConfirm({kind: 'test', credential: null})} data-testid={`${prefix}-test`}>测试服务</ActionButton>
          {state?.health === 'quota_exhausted' || state?.health === 'cooldown' ? <ActionButton disabled={busy}
            onClick={() => setConfirm({kind: 'recover', credential: null})} data-testid={`${prefix}-recover`}>额度恢复后探测</ActionButton> : null}
        </div>
        {metadata.maxActiveKeys === 1 ? <p className="text-ink-muted">最多启用一个 Key。替换时先添加并验证新 Key，再停用旧 Key、启用新 Key。</p> : null}
        {metrics ? <dl className="search-usage">
          <dt>调用与故障切换</dt><dd>{metrics.successCount} 次成功 / {metrics.requestCount} 次请求 · {metrics.fallbackCount} 次切换 · {metrics.emptyResultCount} 次空结果</dd>
          <dt>平均 / P95 耗时</dt><dd>{Math.round(metrics.averageLatencyMs)} / {Math.round(metrics.p95LatencyMs)} ms</dd>
          <dt>最近成功</dt><dd>{displayTime(metrics.lastSuccessAt)}</dd>
        </dl> : null}
      </> : <p className="text-ink-muted">后续支持用户自托管实例；当前不参与搜索路由。</p>}
    </div>
    {editor !== null ? <CredentialEditor metadata={metadata} credential={editor === 'add' ? null : editor} control={control} onClose={() => setEditor(null)} /> : null}
    <ConfirmDialog open={confirm !== null} title={confirm?.kind === 'remove' ? '删除 API Key？' : confirm?.kind === 'recover' ? '确认供应商额度已恢复？' : '测试连接？'}
      message={confirm?.kind === 'remove' ? `将删除 ${confirm.credential?.label ?? ''} 的本机凭据。需要重新粘贴 Key 才能恢复。`
        : confirm?.kind === 'recover' ? '请先在官方控制台确认免费额度已恢复，且未开启付费。探测不会清零 Roc 本地预算。'
          : `仅测试${confirm?.credential?.label ?? metadata.name}，不测试其他 Key。`}
      detail={confirm?.kind === 'remove' ? undefined : `预计最多消耗 ${metadata.credentialTest.estimatedUsage} ${metadata.credentialTest.unit}。${metadata.credentialTest.description}`}
      confirmLabel={confirm?.kind === 'remove' ? '删除 Key' : confirm?.kind === 'recover' ? '已确认，探测' : '开始测试'}
      pending={busy} error={control.error} onConfirm={finishConfirmation} onCancel={() => {if (!control.pending.current) setConfirm(null);}} testId={`${prefix}-confirm`} />
  </DetailsMotion>;
}

function CredentialEditor({metadata, credential, control, onClose}: {
  metadata: SearchProviderMetadata; credential: Credential | null; control: SearchSettingsController; onClose: () => void;
}): React.JSX.Element {
  const [label, setLabel] = useState(credential?.label ?? '');
  const [plaintext, setPlaintext] = useState('');
  const [discardOpen, setDiscardOpen] = useState(false);
  const dirty = plaintext.length > 0 || label !== (credential?.label ?? '');
  const discard = (): void => {setPlaintext(''); onClose();};
  useTransientSettingsEditor({label: `${metadata.name} API Key`, dirty, busy: control.busy, pendingRef: control.pending, discard});
  const close = (): void => {if (!control.pending.current) {if (dirty) setDiscardOpen(true); else onClose();}};
  const save = (): void => {
    if (!label.trim() || label.trim().length > 40 || (!credential && !plaintext)) return;
    void control.act(() => credential
      ? control.client.api.search.renameCredential({providerId: metadata.id, credentialId: credential.id, label})
      : control.client.api.search.addCredential({providerId: metadata.id, label, plaintext}), () => {
      setPlaintext(''); onClose();
    }, credential ? 'Key 名称已保存。' : 'API Key 已加密保存，尚未验证。');
  };
  return <>
    <ModalShell open title={credential ? `修改 ${metadata.name} Key 名称` : `添加 ${metadata.name} API Key`} onClose={close}
      closeDisabled={control.busy} closeOnBackdrop={false} widthClassName="w-[480px]" testId="search-key-editor"
      footer={<><ActionButton disabled={control.busy} onClick={close}>取消</ActionButton><ActionButton variant="primary" loading={control.busy}
        disabled={!label.trim() || label.trim().length > 40 || (!credential && (!plaintext || plaintext.length > 4096))}
        onClick={save} data-testid="search-key-save">保存</ActionButton></>}>
      <div className="search-provider-body">
        <TextField label="Key 名称" value={label} onChange={setLabel} disabled={control.busy} testId="search-key-label" placeholder="例如：开发环境、备用 Key" />
        {!credential ? <><TextField label="API Key" type="password" value={plaintext} onChange={setPlaintext} disabled={control.busy} testId="search-key-plaintext" />
          <p className="text-ink-muted">密钥加密存储在本机，不发送给模型。保存后可单独验证；验证会消耗免费额度。</p></> : null}
        {control.error ? <p role="alert">{control.error}</p> : null}
      </div>
    </ModalShell>
    <ConfirmDialog open={discardOpen} title="放弃未保存的 Key？" message="关闭后需要重新输入。" confirmLabel="放弃修改" cancelLabel="继续编辑"
      onConfirm={discard} onCancel={() => setDiscardOpen(false)} testId="search-key-discard" />
  </>;
}
