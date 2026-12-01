import {ChoiceField} from '../../shared/ChoiceField';
import type { McpServerConfig } from '../../../shared/types';
import {
  FormNote,
  TextField,
  formInputClass,
  formPrimaryButtonClass,
  formSecondaryButtonClass,
  formTextAreaClass
} from '../../shared/form-ui';
import { issueFor, type McpDraft } from '../mcp-model';
import type { McpStore } from '../use-mcp';

/** Keep configuration out of the browsing surface; only expose fields the backend accepts. */
export function McpEditor({
  mcp,
  draft,
  onSaved,
  onCancel
}: {
  mcp: McpStore;
  draft: McpDraft;
  onSaved: (id: string) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const update = (next: Partial<McpDraft>): void =>
    mcp.setDraft({ ...draft, ...next });
  const advancedIssue = mcp.issues.some(
    (issue) => issue.field === 'id' || issue.field === 'allowedToolsText'
  );
  return (
    <form
      className="flex flex-col gap-4"
      data-testid="mgmt-mcp-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void (async () => {
          if (await mcp.save.run()) onSaved(draft.id.trim());
        })();
      }}
    >
      <h3 className="text-[length:var(--font-h3-size)] font-semibold text-ink-primary">
        {mcp.editingId === null ? '添加自定义服务' : '编辑配置'}
      </h3>
      <fieldset
        disabled={mcp.busy}
        className="flex min-w-0 flex-col gap-4 disabled:opacity-50"
      >
        <TextField
          label="服务名称"
          value={draft.name}
          onChange={(name) => update({ name })}
          issue={issueFor(mcp.issues, 'name')}
          testId="mgmt-mcp-draft-name"
        />
        <label className="flex flex-col gap-1 text-ink-muted">
          连接方式
          <ChoiceField
            value={draft.transport}
            onChange={choiceValue =>
              update({
                transport: choiceValue as McpServerConfig['transport']
              })
            }
            className={formInputClass}
            data-testid="mgmt-mcp-draft-transport"
          >
            <option value="stdio">本地命令（stdio）</option>
            <option value="http">HTTP</option>
            <option value="sse">SSE</option>
          </ChoiceField>
        </label>
        {draft.transport === 'stdio' ? (
          <TextField
            label="启动命令"
            value={draft.command}
            onChange={(command) => update({ command })}
            issue={issueFor(mcp.issues, 'command')}
            testId="mgmt-mcp-draft-command"
            placeholder="npx -y @modelcontextprotocol/server-filesystem /tmp"
          />
        ) : (
          <TextField
            label="服务地址"
            value={draft.url}
            onChange={(url) => update({ url })}
            issue={issueFor(mcp.issues, 'url')}
            testId="mgmt-mcp-draft-url"
            placeholder="https://mcp.example.com/mcp"
          />
        )}
        <label className="flex min-h-6 items-center gap-2 text-ink-muted">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(event) => update({ enabled: event.target.checked })}
            data-testid="mgmt-mcp-draft-enabled"
            className="accent-[var(--accent)]"
          />
          启用该服务
        </label>
        <details
          className="border-t-[0.5px] border-line-default pt-3"
          open={advancedIssue || undefined}
        >
          <summary className="cursor-pointer rounded-control text-ink-muted focus-visible:outline-2 focus-visible:outline-focus-ring">
            高级设置
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            <TextField
              label="服务 ID"
              value={draft.id}
              disabled={mcp.editingId !== null}
              onChange={(id) => update({ id })}
              issue={issueFor(mcp.issues, 'id')}
              testId="mgmt-mcp-draft-id"
            />
            <label className="flex flex-col gap-1 text-ink-muted">
              风险等级
              <ChoiceField
                value={draft.riskLevel}
                onChange={choiceValue =>
                  update({
                    riskLevel: choiceValue as McpServerConfig['riskLevel']
                  })
                }
                className={formInputClass}
                data-testid="mgmt-mcp-draft-risk"
              >
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
              </ChoiceField>
            </label>
            <label className="flex flex-col gap-1 text-ink-muted">
              允许的工具
              <span className="text-[length:var(--font-meta-size)]">
                每行一个工具名，留空表示不预先限制。
              </span>
              <textarea
                value={draft.allowedToolsText}
                onChange={(event) =>
                  update({ allowedToolsText: event.target.value })
                }
                rows={4}
                className={formTextAreaClass}
                data-testid="mgmt-mcp-draft-tools"
              />
              {issueFor(mcp.issues, 'allowedToolsText') === null ? null : (
                <FormNote tone="warn" testId="mgmt-mcp-issue-allowedToolsText">
                  {issueFor(mcp.issues, 'allowedToolsText')}
                </FormNote>
              )}
            </label>
          </div>
        </details>
      </fieldset>
      <div className="flex flex-wrap items-center gap-2 border-t-[0.5px] border-line-default py-3">
        <button
          type="submit"
          disabled={mcp.busy || mcp.issues.length > 0}
          className={formPrimaryButtonClass}
          data-testid="mgmt-mcp-save"
        >
          {mcp.save.pending ? '保存中…' : '保存服务'}
        </button>
        <button
          type="button"
          disabled={mcp.busy}
          onClick={onCancel}
          className={formSecondaryButtonClass}
          data-testid="mgmt-mcp-cancel"
        >
          取消
        </button>
      </div>
    </form>
  );
}
