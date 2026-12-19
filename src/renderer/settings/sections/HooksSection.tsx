import {DesktopIcon} from '../../shared/DesktopIcon';
import { useId, useMemo, useRef, useState } from 'react';
import {ShieldCheck} from 'reicon-react/icons/ShieldCheck';
import {ShieldSearch} from 'reicon-react/icons/ShieldSearch';
import { rocHookConfigSchema } from '../../../shared/schemas/ipc-memory-settings';
import type { RocHookCommandHandler, RocHookConfigSnapshot } from '../../../shared/types';
import { useAsyncAction } from '../../app/use-async-resource';
import { useSettingsEditorTransition, useTransientSettingsEditor } from '../settings-editor-guard';
import type { SettingsDraft } from '../settings-rules';
import type { SettingsStore } from '../settings-scope';
import { trustHook } from '../settings-store';
import {
  CheckboxField,
  KeyValueRow,
  FormNote,
  FormSection,
  formSecondaryButtonClass,
  formTextAreaClass
} from '../../shared/form-ui';

/**
 * Hooks (T8.3).
 *
 * The legacy surface had no hooks UI at all, so this section is new — and the backend's
 * trust model is the reason it cannot be "a JSON textarea and nothing else":
 *
 *  - every handler's `trustState` comes from `hookTrustService` and is keyed on a hash of
 *    (event, matcher, command, timeout, failure mode). **Editing a handler resets trust**,
 *    so a `review_required` row needs an explicit `trustHook({handlerId, hash})` before the
 *    hook is allowed to run;
 *  - handler ids are structured (`event:groupIndex:hookIndex`), which is what lets the
 *    enable toggle locate the exact handler inside the config object without guessing.
 *
 * The raw JSON editor exists because adding a hook has no form — the config is a nested
 * event → matcher group → command handler tree and the backend's schema is the authority.
 * It validates with the **real** schema before the draft accepts the text, so an invalid
 * config is caught here and not only at save time.
 */

/**
 * Locates the handler a snapshot row refers to inside the **draft**.
 *
 * The snapshot is read-only: `store.update` never refreshes it, so a control bound to
 * `snapshot.handlers[i].enabled` would not move when clicked (the P8 review's P1-1). The id is
 * structured (`event:groupIndex:hookIndex`, `createHookHandlerId` in the main process), which is
 * what makes this lookup exact rather than a guess.
 */
function draftHandlerFor(draft: SettingsDraft, handlerId: string): RocHookCommandHandler | null {
  const parsed = parseHandlerId(handlerId);
  if (parsed === null) {
    return null;
  }
  const groups = draft.hooks.hooks[parsed.event as keyof SettingsDraft['hooks']['hooks']];
  return groups?.[parsed.groupIndex]?.hooks[parsed.hookIndex] ?? null;
}

/** The enabled state to render: the draft's value when it knows this handler, else the snapshot's. */
function handlerEnabled(draft: SettingsDraft, handler: RocHookConfigSnapshot['handlers'][number]): boolean {
  return draftHandlerFor(draft, handler.id)?.enabled ?? handler.enabled;
}

function parseHandlerId(handlerId: string): { event: string; groupIndex: number; hookIndex: number } | null {
  const parts = handlerId.split(':');
  if (parts.length !== 3) {
    return null;
  }
  const [event, groupIndexText, hookIndexText] = parts as [string, string, string];
  const groupIndex = Number.parseInt(groupIndexText, 10);
  const hookIndex = Number.parseInt(hookIndexText, 10);
  if (!Number.isInteger(groupIndex) || !Number.isInteger(hookIndex)) {
    return null;
  }
  return { event, groupIndex, hookIndex };
}

export function HooksSection({ store }: { store: SettingsStore }): React.JSX.Element {
  const draft = store.draft;
  const snapshot: RocHookConfigSnapshot | null = store.snapshot?.hooks ?? null;
  const [jsonEdit, setJsonEdit] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null), errorId = useId();
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const inspection = useAsyncAction(() => store.client.api.settings.inspect(), {label: '检查设置'});
  const dryRun = useAsyncAction((handlerId: string) => store.client.api.settings.dryRunHook({handlerId}), {label: '试运行 Hook'});

  const trust = useAsyncAction(
    (input: { handlerId: string; hash: string }) => trustHook(store.client, input),
    { label: '信任 Hook' }
  );

  const draftJson = useMemo(() => JSON.stringify(draft?.hooks ?? null, null, 2), [draft?.hooks]);
  const jsonText = jsonEdit ?? draftJson;
  const dirty = jsonText !== draftJson;
  const discardJson = (): void => {
    setJsonEdit(null);
    setJsonError(null);
  };
  const requestTransition = useSettingsEditorTransition();
  useTransientSettingsEditor({ label: 'Hooks JSON', dirty, busy: trust.pending || dryRun.pending, discard: discardJson });

  if (draft === null || snapshot === null) {
    return <FormNote testId="settings-hooks-unavailable">Hooks 配置尚未读取完成。</FormNote>;
  }

  const handlers = snapshot.handlers;

  const toggleHandler = (handlerId: string, enabled: boolean): void => {
    const parsed = parseHandlerId(handlerId);
    if (parsed === null) {
      return;
    }
    store.update((next) => {
      const groups = next.hooks.hooks[parsed.event as keyof typeof next.hooks.hooks];
      const group = groups?.[parsed.groupIndex];
      const handler = group?.hooks[parsed.hookIndex];
      if (handler !== undefined) {
        handler.enabled = enabled;
      }
    });
  };

  return (
    <FormSection
      title="Hooks"
      testId="settings-section-hooks-body"
    >
      <dl className="flex flex-col gap-1">
        <KeyValueRow label="配置文件" value={snapshot.configPath} testId="settings-hooks-path" />
        <KeyValueRow label="存在" value={snapshot.exists ? '是' : '否'} testId="settings-hooks-exists" />
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" data-testid="settings-hooks-inspect" className={formSecondaryButtonClass}
          disabled={inspection.pending || dryRun.pending} onClick={() => {
            void inspection.run().then(result => {if (result.ok) setReport(result.data);});
          }}>{inspection.pending ? '检查中…' : '检查设置'}</button>
      </div>
      {inspection.error === null && dryRun.error === null ? null : <FormNote tone="warn" testId="settings-hooks-host-error">{dryRun.error ?? inspection.error}</FormNote>}
      {report === null ? null : <pre data-testid="settings-hooks-report" dir="ltr" className="max-h-56 select-text overflow-auto whitespace-pre-wrap break-words font-mono text-[length:var(--font-meta-size)] leading-6">{report}</pre>}

      {snapshot.validationErrors.length === 0 ? null : (
        <FormNote tone="warn" testId="settings-hooks-validation-errors">
          配置校验错误：{snapshot.validationErrors.join('；')}
        </FormNote>
      )}

      <ul className="flex flex-col gap-2" data-testid="settings-hooks-list">
        {handlers.map((handler) => (
          <li
            key={handler.id}
            className="flex flex-col gap-1 py-3"
            data-testid={`settings-hook-${handler.id}`}
            data-trust={handler.trustState}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-ink-primary text-[length:var(--font-meta-size)]">{handler.event}</span>
              <span className="text-ink-muted text-[length:var(--font-micro-size)]">
                matcher: {handler.matcher ?? '（无）'}
              </span>
              <span className="text-ink-muted text-[length:var(--font-micro-size)]" data-testid={`settings-hook-state-${handler.id}`}>
                {handlerEnabled(draft, handler) ? '启用' : '停用'}，{' '}
                {handler.failureMode === 'block' ? '阻塞失败' : '继续失败'}
              </span>
              <span
                className="ml-auto flex items-center gap-1 text-ink-muted"
                data-testid={`settings-hook-trust-${handler.id}`}
              >
                {handler.trustState === 'trusted' ? (
                  <DesktopIcon glyph={ShieldCheck} className="text-[var(--st-ok)]" />
                ) : (
                  <DesktopIcon glyph={ShieldSearch} className="text-[var(--st-warn)]" />
                )}
                {handler.trustState === 'trusted'
                  ? '已信任'
                  : handler.trustState === 'review_required'
                    ? '需要复核'
                    : handler.trustState === 'disabled'
                      ? '已停用'
                      : '配置无效'}
              </span>
            </div>
            <p className="break-all font-mono text-ink-muted text-[length:var(--font-micro-size)]">{handler.command}</p>
            {handler.validationError === null ? null : (
              <FormNote tone="warn" testId={`settings-hook-error-${handler.id}`}>
                {handler.validationError}
              </FormNote>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <CheckboxField
                label="启用"
                // Checked state comes from the draft, not from the read-only snapshot: the two
                // would otherwise disagree the moment the box is clicked (P8 review P1-1).
                checked={handlerEnabled(draft, handler)}
                onChange={(enabled) => toggleHandler(handler.id, enabled)}
                testId={`settings-hook-enabled-${handler.id}`}
              />
              {handler.trustState === 'review_required' ? (
                <button
                  type="button"
                  data-testid={`settings-hook-trust-button-${handler.id}`}
                  disabled={trust.pending}
                  onClick={() => {
                    void trust.run({ handlerId: handler.id, hash: handler.hash }).then((result) => {
                      if (result.ok) {
                        store.reload();
                      }
                    });
                  }}
                  className={formSecondaryButtonClass}
                >
                  信任这条 hook
                </button>
              ) : null}
              <button type="button" data-testid={`settings-hook-dry-run-${handler.id}`} className={formSecondaryButtonClass}
                title={dirty || store.dirtySections.has('hooks') ? '请先保存 Hook 配置' : '试运行已保存的 Hook'}
                disabled={dryRun.pending || trust.pending || store.save.pending || dirty || store.dirtySections.has('hooks')}
                onClick={() => {void dryRun.run(handler.id).then(result => {if (result.ok) setReport(result.data);});}}>
                {dryRun.pending ? '等待确认或运行中…' : '试运行'}
              </button>
              {handler.lastRun === null ? null : (
                <span className="text-ink-muted text-[length:var(--font-micro-size)]">
                  最近运行：{handler.lastRun.status}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
    

      {trust.error === null ? null : (
        <FormNote tone="warn" testId="settings-hooks-trust-error">
          {trust.error}
        </FormNote>
      )}

      <div className="flex flex-col gap-1 pt-2">
        <label className="flex flex-col gap-1">
          <span className="text-ink-muted text-[length:var(--font-micro-size)]">配置 JSON</span>
          <textarea
            ref={input} aria-invalid={jsonError ? true : undefined} aria-describedby={jsonError ? errorId : undefined}
            value={jsonText}
            rows={8}
            spellCheck={false}
            onChange={(event) => {
              setJsonEdit(event.target.value);
              setJsonError(null);
            }}
            data-testid="settings-hooks-json"
            className={formTextAreaClass}
          />
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="settings-hooks-apply"
            disabled={!dirty || trust.pending}
            onClick={() => {
              let parsed: unknown;
              try {
                parsed = JSON.parse(jsonText) as unknown;
              } catch {
                setJsonError('配置 JSON 格式错误，请检查引号、逗号和括号。'); input.current?.focus();
                return;
              }
              const result = rocHookConfigSchema.safeParse(parsed);
              if (!result.success) {
                const [root,event,group,,handler,key] = result.error.issues[0].path;
                const field = ({type:'处理类型', command:'命令', timeoutSeconds:'超时秒数',failureMode:'失败处理',enabled:'启用状态'})[String(key)];
                const target = root === 'hooks' && typeof group === 'number' ?
                  `${String(event)} 第 ${group+1} 组${typeof handler === 'number' ? `第 ${handler+1} 条` : ''}` : '配置 JSON';
                setJsonError(`${target}，请检查${field ?? '事件、匹配条件和处理程序'}。`);
                input.current?.focus();
                return;
              }
              store.update((next) => void (next.hooks = result.data));
              discardJson();
            }}
            className={formSecondaryButtonClass}
          >
            应用到草稿
          </button>
          <button
            type="button"
            data-testid="settings-hooks-reset"
            disabled={!dirty || trust.pending}
            onClick={() => requestTransition(discardJson)}
            className={formSecondaryButtonClass}
          >
            还原为草稿值
          </button>
        </div>
        {jsonError === null ? null : (
          <FormNote tone="warn" testId="settings-hooks-json-error">
            <span id={errorId} role="alert">{jsonError}</span>
          </FormNote>
        )}
      </div>
    </FormSection>
  );
}
