import {DetailsMotion} from '../../shared/DetailsMotion';
import {ListMotion} from '../../shared/ListMotion';
import {DesktopIcon} from '../../shared/DesktopIcon';
import { useRef, useState } from 'react';
import {CloudDownload} from 'reicon-react/icons/CloudDownload';
import {Package} from 'reicon-react/icons/Package';
import {Refresh} from 'reicon-react/icons/Refresh';
import {Search} from 'reicon-react/icons/Search';
import {Trash2} from 'reicon-react/icons/Trash2';
import { ConfirmDialog } from '../../shell/ConfirmDialog';
import { ActionButton, FormNote, FormSection, formInputClass, formSecondaryButtonClass } from '../../shared/form-ui';
import {FeedbackMotion, ActionStatus } from '../../shared/action-status';
import {
  builtinSourceActionLabel,
  builtinSourceSummary,
  formatBuiltinTimestamp,
  shortCommit,
  skillStatusLabels,
  sortSkills,
  skillSummary,
  validateSkillImportPathRequired
} from '../skill-model';
import { SkillFilesModal } from './SkillFilesModal';
import type { SkillsStore } from '../use-skills';
import '../management-layout.css';

/**
 * 技能 (P9/T9.2).
 *
 * ## Import is a path, and that is a contract fact rather than a shortcut
 *
 * `skills.import` resolves a **directory** containing `SKILL.md`, and the only directory dialog
 * the renderer has is `workspace.selectFromDialog` — which *binds the chosen directory as the
 * working directory*, an unacceptable side effect for "import a skill". `files.selectFromDialog`
 * returns files and cannot select a directory at all. So the panel asks for an absolute path and
 * says why (B24); a ZIP is not accepted because the service has no ZIP path.
 *
 * ## 文件浏览器已经挪到浮层
 *
 * 它以前是本分区末尾的内联 `FormSection`，看完三块内容才在页面最下方出现（用户点一行技能要跨过
 * 整个面板才知道点开了什么）。现在是 `SkillFilesModal`：选中即浮层，关闭即回列表。
 *
 * 文件浏览一次只给一层目录（`skills.files.list` 取 `{id, relativePath}`），所以游标 + 面包屑
 * 仍然在 store 里；markdown 预览沿用助手的 `MarkdownView` 懒加载边界，`react-markdown`/`streamdown`
 * 不会进入管理面板的 chunk，更不会进 eager 图。
 */

export function SkillsSection({ store: skills }: { store: SkillsStore }): React.JSX.Element {
  const motionRoot = useRef<HTMLDivElement>(null);
  const [importPath, setImportPath] = useState('');
  const [query, setQuery] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleteAttempted, setDeleteAttempted] = useState(false);
  /**
   * 文件浏览器浮层是否打开。
   *
   * 与 `skills.selectedId` 分开：store 记的是游标（抽屉重新打开或重建时仍在），
   * 浮层开关是这一屏的瞬时状态。两个都在时浮层才算打开，所以关闭浮层并不需要丢弃游标。
   */
  const [browserOpen, setBrowserOpen] = useState(false);

  const importRequired = validateSkillImportPathRequired(importPath);
  const deleteSkillRecord = skills.skills.find((skill) => skill.id === deleteTarget) ?? null;

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleSkills = sortSkills(skills.skills).filter(skill =>
    `${skill.name} ${skill.id} ${skill.description}`.toLocaleLowerCase().includes(normalizedQuery));
  const builtin = skills.builtin;
  const builtinSnapshot = builtin.snapshot;
  const busy = skills.busy || builtinSnapshot?.updating === true;
  const builtinPendingLabel = builtin.restore.pending ? '正在安装内置版本…' :
    builtin.check.pending || builtinSnapshot?.updating === true ? '正在检查并同步内置技能源…' :
      builtin.autoUpdate.pending ? '正在保存自动检查偏好…' :
        builtin.status === 'loading' ? '正在读取内置技能源…' : null;

  return (
    <div ref={motionRoot} className="management-skills" data-testid="mgmt-skills">
      <FormSection
        title="已安装技能"
        testId="mgmt-skills-list-section"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-muted text-[length:var(--font-meta-size)]" data-testid="mgmt-skills-summary">
            {skillSummary(skills.skills)}
          </span>
          <ActionButton
            variant="compact"
            data-testid="mgmt-skills-reload"
            disabled={busy}
            loading={skills.status === 'loading'}
            loadingLabel="正在读取技能…"
            onClick={() => skills.reload()}
            className="inline-flex items-center gap-1"
          >
            <DesktopIcon glyph={Refresh} />
            重新读取
          </ActionButton>
          <FeedbackMotion>{skills.error === null ? null : (
            <ActionStatus state="error" className="text-[var(--st-warn)] text-[length:var(--font-meta-size)]" testId="mgmt-skills-error">
              {skills.error}
            </ActionStatus>
          )}</FeedbackMotion>
          {/*启停 / 导入 / 删除共用一个错误状态：一处渲染，失败不会被吞掉。*/}
          <FeedbackMotion>{skills.toggleEnabled.error === null ? null : (
            <ActionStatus state="error" className="text-[var(--st-warn)] text-[length:var(--font-meta-size)]" testId="mgmt-skills-mutation-error">
              操作失败：{skills.toggleEnabled.error}
            </ActionStatus>
          )}</FeedbackMotion>
        </div>
        {skills.status === 'loading' ? <ActionStatus state="pending" icon={null}
          className="text-ink-muted text-[length:var(--font-meta-size)]" testId="mgmt-skills-loading">
          {skills.skills.length === 0 ? '正在读取技能目录…' : '正在更新技能目录…'}
        </ActionStatus> : null}
        {skills.toggleEnabled.pending ? <ActionStatus state="pending"
          className="text-ink-muted text-[length:var(--font-meta-size)]">正在更新技能启用状态…</ActionStatus> : null}

        <label className="management-search">
          <DesktopIcon glyph={Search} />
          <span className="sr-only">搜索已安装技能</span>
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索技能名称或用途…" className={`${formInputClass} ps-10`} data-testid="mgmt-skills-search" />
        </label>
        <ListMotion regionRef={motionRoot} scope="skills" ids={visibleSkills.map(skill => skill.id)}>
        {skills.status === 'loading' && skills.skills.length === 0 ? null :
          visibleSkills.length === 0 ? <p className="management-list-empty" data-testid="mgmt-skills-empty">{skills.skills.length === 0 ? '尚未安装技能' : '没有符合条件的技能'}</p> : (
          <ul className="flex flex-col gap-1" data-testid="mgmt-skills-rows">
            {visibleSkills.map((skill) => {
              const selected = browserOpen && skill.id === skills.selectedId;
              return (
                <li
                  key={skill.id} data-motion-row={skill.id}
                  className="management-skill-row"
                  data-selected={selected}
                  data-testid={`mgmt-skill-${skill.id}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      onClick={() => {
                        skills.select(skill.id);
                        setBrowserOpen(true);
                      }}
                      data-testid={`mgmt-skill-select-${skill.id}`}
                      className="min-w-0 flex-1 rounded-control text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <DesktopIcon glyph={Package} className="text-ink-muted" />
                        <span className="text-ink-primary text-[length:var(--font-meta-size)]">{skill.name}</span>

                        <span
                          className={
                            skill.status === 'ready'
                              ? 'text-ink-muted text-[length:var(--font-micro-size)]'
                              : 'text-[var(--st-bad)] text-[length:var(--font-micro-size)]'
                          }
                          data-testid={`mgmt-skill-status-${skill.id}`}
                        >
                          {skillStatusLabels[skill.status]}
                        </span>
                        <span
                          className="text-ink-muted text-[length:var(--font-micro-size)]"
                          data-testid={`mgmt-skill-origin-${skill.id}`}
                        >
                          {skill.origin === 'builtin'
                            ? <>内置<span className="ml-2">{skill.sourceId ?? 'Roc'}</span></>
                            : '用户导入'}
                        </span>
                      </span>
                      <span className="management-skill-description">{skill.description}</span>
                    </button>
                    <label className="flex min-h-6 items-center gap-1 text-[length:var(--font-micro-size)] text-ink-muted">
                      <input
                        type="checkbox"
                        checked={skills.skillEnabled(skill)}
                        disabled={busy}
                        onChange={(event) => {
                          void skills.toggleEnabled.run(skill, event.target.checked);
                        }}
                        data-testid={`mgmt-skill-enabled-${skill.id}`}
                        className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
                      />
                      <span>启用</span>
                    </label>
                    <button
                      type="button"
                      data-testid={`mgmt-skill-delete-${skill.id}`}
                      disabled={busy}
                      onClick={() => {
                        if (!skills.isBusy()) setDeleteTarget(skill.id);
                      }}
                      className={`management-row-action ${formSecondaryButtonClass} inline-flex items-center gap-1`}
                    >
                      <DesktopIcon glyph={Trash2} />
                      <span>删除</span>
                    </button>
                  </div>
                  {skill.lastError === null || skill.lastError === undefined ? null : (
                    <FormNote tone="warn" testId={`mgmt-skill-last-error-${skill.id}`}>
                      {skill.lastError}
                    </FormNote>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        </ListMotion>
      </FormSection>

      <FormSection title="导入技能" testId="mgmt-skills-import">
        <label className="flex flex-col gap-1">
          <span className="text-ink-muted text-[length:var(--font-micro-size)]">技能目录的绝对路径</span>
          <input
            value={importPath}
            disabled={busy}
            onChange={(event) => setImportPath(event.target.value)}
            placeholder="/Users/you/skills/my-skill"
            data-testid="mgmt-skills-import-path"
            className={formInputClass}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton
            variant="compact"
            data-testid="mgmt-skills-import-run"
            disabled={busy || importRequired !== null}
            loading={skills.importFrom.pending}
            loadingLabel="导入中…"
            onClick={() => {
              void skills.importFrom.run(importPath);
            }}
          >
            导入
          </ActionButton>
          {skills.importFrom.pending ? <ActionStatus state="pending" icon={null}
            className="text-ink-muted text-[length:var(--font-micro-size)]">正在导入技能…</ActionStatus> : null}
          {skills.importFrom.lastImported === null ? null : (
            <ActionStatus state="success" className="text-ink-muted text-[length:var(--font-micro-size)]" testId="mgmt-skills-import-result">
              已导入 {skills.importFrom.lastImported.name}（{skills.importFrom.lastImported.path}）
            </ActionStatus>
          )}
        </div>
        {importRequired === null ? null : (
          <FormNote testId="mgmt-skills-import-hint">
            {importRequired}
          </FormNote>
        )}
      </FormSection>

      <DetailsMotion className="management-disclosure" data-testid="mgmt-skills-sources">
        <summary data-testid="mgmt-skills-sources-toggle">内置技能源与更新{builtin.error || builtin.check.error || builtinSnapshot?.sources.some(source => source.lastError) ? <span className="ml-2">需处理</span> : null}</summary>
      <FormSection
        title="内置技能源"
        testId="mgmt-skills-builtin"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink-muted text-[length:var(--font-meta-size)]" data-testid="mgmt-skills-builtin-summary">
            {builtinSnapshot === null
              ? builtin.status === 'loading'
                ? '读取内置技能源…'
                : '没有可用的内置技能源'
              : `${builtinSnapshot.sources.length} 个来源，上次检查 ${formatBuiltinTimestamp(builtinSnapshot.lastCheckedAt)}${builtinSnapshot.updating ? '，正在同步' : ''}`}
          </span>
          <ActionButton
            variant="compact"
            data-testid="mgmt-skills-builtin-check"
            disabled={busy}
            loading={builtin.check.pending}
            loadingLabel="检查中…"
            onClick={() => {
              void builtin.check.run(true);
            }}
            className="inline-flex items-center gap-1"
          >
            <DesktopIcon glyph={Refresh} />
            {builtinSnapshot?.updating === true ? '正在同步…' : '立即检查更新'}
          </ActionButton>
          <label className="flex min-h-6 items-center gap-1 text-[length:var(--font-micro-size)] text-ink-muted">
            <input
              type="checkbox"
              checked={builtinSnapshot?.autoUpdate ?? true}
              disabled={builtinSnapshot === null || busy}
              onChange={(event) => {
                void builtin.autoUpdate.run(event.target.checked);
              }}
              data-testid="mgmt-skills-builtin-auto-update"
              className="h-4 w-4 accent-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus-ring"
            />
            每天自动检查
          </label>
        </div>
        {builtinPendingLabel === null ? null : <ActionStatus state="pending"
          icon={builtin.check.pending || builtin.restore.pending ? null : undefined}
          className="text-ink-muted text-[length:var(--font-meta-size)]">{builtinPendingLabel}</ActionStatus>}

        <FeedbackMotion>{builtin.status === 'error' ? (
          <ActionStatus state="error" className="text-[var(--st-warn)] text-[length:var(--font-meta-size)]" testId="mgmt-skills-builtin-error">
            {builtin.error}
          </ActionStatus>
        ) : null}</FeedbackMotion>
        <FeedbackMotion>{builtin.check.error === null ? null : (
          <ActionStatus state="error" className="text-[var(--st-warn)] text-[length:var(--font-meta-size)]" testId="mgmt-skills-builtin-action-error">
            {builtin.check.error}
          </ActionStatus>
        )}</FeedbackMotion>
        {builtin.check.lastChanged === true ? (
          <ActionStatus state="success" className="text-ink-muted text-[length:var(--font-meta-size)]"
            testId="mgmt-skills-builtin-changed">已从上游同步到新版本。</ActionStatus>
        ) : null}
        {builtin.restore.lastResult === null ? null : (
          <ActionStatus state="success" className="text-ink-muted text-[length:var(--font-meta-size)]" testId="mgmt-skills-builtin-restored">
            已完成 {builtin.restore.lastResult.sourceName} 内置版本安装，共 {builtin.restore.lastResult.skillCount} 个技能。
          </ActionStatus>
        )}

        {builtinSnapshot === null ? null : (
          <ul className="flex flex-col gap-1" data-testid="mgmt-skills-builtin-rows">
            {builtinSnapshot.sources.map((source) => (
              <li
                key={source.id}
                className="flex flex-col gap-2 py-3"
                data-testid={`mgmt-skills-builtin-${source.id}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <DesktopIcon glyph={CloudDownload} className="text-ink-muted" />
                    <span className="text-ink-primary text-[length:var(--font-meta-size)]">{source.displayName}</span>
                    <span className="font-mono text-ink-muted text-[length:var(--font-micro-size)]">{source.repo}</span>
                    <span className="text-ink-muted text-[length:var(--font-micro-size)]" data-testid={`mgmt-skills-builtin-license-${source.id}`}>
                      {source.license ?? '许可证未知'}
                    </span>
                  </span>
                  <ActionButton
                    variant="compact"
                    data-testid={`mgmt-skills-builtin-restore-${source.id}`}
                    disabled={busy}
                    loading={builtin.restore.pending && builtin.restore.sourceId === source.id}
                    loadingLabel="安装中…"
                    onClick={() => {
                      void builtin.restore.run(source.id);
                    }}
                  >
                    {builtinSourceActionLabel(source)}
                  </ActionButton>
                </div>
                <span className="text-ink-muted text-[length:var(--font-micro-size)]" data-testid={`mgmt-skills-builtin-state-${source.id}`}>
                  {builtinSourceSummary(source)}，上游 {shortCommit(source.installedCommit)}，检查于{' '}
                  {formatBuiltinTimestamp(source.lastCheckedAt)}
                </span>
                {source.lastError === null ? null : (
                  <FormNote tone="warn" testId={`mgmt-skills-builtin-last-error-${source.id}`}>
                    {source.lastError}
                  </FormNote>
                )}
                {source.installedCommit === null && source.license !== null && source.license !== 'Apache-2.0' ? (
                  <FormNote testId={`mgmt-skills-builtin-license-note-${source.id}`}>
                    该来源使用 {source.license} 许可，点安装即表示接受。
                  </FormNote>
                ) : null}
              </li>
            ))}
          </ul>
        )}

      </FormSection>

      </DetailsMotion>

      <SkillFilesModal
        store={skills}
        open={browserOpen}
        onClose={() => {
          setBrowserOpen(false);
          // 取消选中：旧的内联版本也是这么收尾的，关闭后列表不再留一行高亮，
          // 否则“关掉了”和“还开着”看起来没区别。
          skills.select(null);
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除这个技能？"
        message={`将删除技能目录 ${deleteSkillRecord?.path ?? deleteTarget ?? ''}。`}
        detail="只删除 Roc 技能目录下的副本。"
        confirmLabel="删除技能"
        tone="destructive"
        testId="mgmt-skills-delete-confirm"
        confirmDisabled={busy}
        pending={skills.remove.pending}
        error={deleteAttempted ? skills.remove.error : null}
        onCancel={() => {
          setDeleteTarget(null);
          setDeleteAttempted(false);
        }}
        onConfirm={() => {
          if (deleteTarget === null || skills.isBusy() || builtinSnapshot?.updating === true) return;
          setDeleteAttempted(true);
          void skills.remove.run(deleteTarget).then((removed) => {
            if (removed) {
              setDeleteTarget(null);
              setDeleteAttempted(false);
            }
          });
        }}
      />
    </div>
  );
}
