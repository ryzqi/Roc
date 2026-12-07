import {DesktopIcon} from '../../shared/DesktopIcon';
import { useEffect, useRef, useState } from 'react';
import {Download} from 'reicon-react/icons/Download';
import {FolderMove} from 'reicon-react/icons/FolderMove';
import {Stop} from 'reicon-react/icons/Stop';
import {Trash2} from 'reicon-react/icons/Trash2';
import type { ResearchModelsStatus } from '../../../shared/types';
import { useAsyncAction, useAsyncResource } from '../../app/use-async-resource';
import type { SettingsStore } from '../settings-scope';
import {
  downloadModels, cancelModels, getModelsStatus, importModels, removeModels, selectModels
} from '../../shared/research-models-store';
import { getRtkStatus, getToolchainStatus } from '../settings-store';
import { KeyValueRow, FormNote, FormSection, SelectField, TextField, formSecondaryButtonClass } from '../../shared/form-ui';
import { formatBytes } from '../../shared/format';
import {ZoteroSection} from './ZoteroSection';
import { useTransientSettingsEditor } from '../settings-editor-guard';
import {ConfirmDialog} from '../../shell/ConfirmDialog';

/**
 * 文献与解析、编译与沙箱 — the two sections with **no writer** (T8.3).
 *
 * Both report state the backend owns and both are `README`-style sections for it: the
 * MinerU/academic-source fields the legacy settings had (service type, api url, token,
 * formula/table toggles, language, arXiv mirror, Semantic Scholar key, CrossRef email,
 * proxy, auto-citation, bibliography style) and the sandbox fields (LaTeX engine,
 * auto-compile, debounce, synctex, sandbox runtime/endpoint, execution timeout, plotting
 * backend) have **no field in the backend contract at all** — verified against
 * `src/shared/schemas` (findings F22). They are removed, not greyed out and not invented.
 *
 * What remains is real: `research.models.status/download` for the local parsing models and
 * `research.toolchain.status` for the TeX/Typst/native experiment toolchain, plus `rtk.status`.
 */

const POLL_INTERVAL_MS = 2_000;

const PACK_LABELS: Readonly<Record<ResearchModelsStatus['selectedPack'], { label: string; note: string }>> = {
  compact: { label: '轻量结构解析', note: '文字、布局与表格识别' },
  complete: { label: '完整解析', note: 'OvisOCR3，复杂文档、公式与表格解析' }
};

function modelErrorMessage(error: string | null | undefined): string {
  if (!error) return '无';
  const messages: Readonly<Record<string, string>> = {
    research_ovis_installation_missing: '请下载完整解析模型',
    research_model_asset_missing: '请下载基础解析模型',
    research_download_cancelled: '下载已取消，可重新下载',
    research_download_access_denied: '模型下载源拒绝访问，请使用无需授权的模型源。',
    research_download_missing: '模型下载文件不存在，请检查模型源与文件版本。',
    research_download_rate_limited: '模型下载源请求过于频繁，请稍后重试。',
    research_download_http_status: '模型下载源返回异常 HTTP 状态，请稍后重试。',
    research_python_runtime_integrity_failed: '本地 Python 运行环境校验失败，请修复运行环境后重新下载。',
    research_python_runtime_protection_failed: '无法保护本地 Python 运行环境，请检查目录权限后重试。',
    research_ovis_platform_unsupported: '完整解析需要 Apple Silicon 和 macOS 15 或更新版本',
    research_ovis_previous_operation_unresolved: '上次模型操作异常中断，请重新启动 macOS 后重试'
  };
  return messages[error.split(':')[0]!] ?? error;
}

const STATE_LABELS: Readonly<Record<ResearchModelsStatus['packs'][number]['state'], string>> = {
  missing: '未下载',
  downloading: '下载中',
  downloading_runtime: '下载 Python 运行时',
  creating_runtime: '创建运行环境',
  installing_wheels: '安装运行依赖',
  importing: '导入中',
  verifying: '校验中',
  ready: '已就绪',
  incompatible: '文件不匹配',
  failed: '失败'
};

/**
 * 解析模型管理（提案 §5）。
 *
 * 四件事必须同时可见才能做决定：选中的包、每个包的真实字节量与已安装量、
 * 已选下载源，以及「缺模型时不自动下载」的边界——所以下载只在用户点击时发生，
 * 且下载目标就是当前选中的包。
 */
export function LiteratureSection({ store }: { store: SettingsStore }): React.JSX.Element {
  const models = useAsyncResource('settings:models', () => getModelsStatus(store.client), {
    label: '读取解析模型状态'
  });
  const removing = useRef(false);
  const [importPath, setImportPath] = useState('');
  const [removePack, setRemovePack] = useState<ResearchModelsStatus['selectedPack'] | null>(null);
  const download = useAsyncAction(
    (input: { pack: ResearchModelsStatus['selectedPack'] }) => downloadModels(store.client, input),
    { label: '下载解析模型' }
  );
  const select = useAsyncAction(
    (input: { pack: ResearchModelsStatus['selectedPack'] }) => selectModels(store.client, input),
    { label: '切换解析模型配置' }
  );
  const importAction = useAsyncAction((input: { directory: string; pack: 'compact' }) =>
    importModels(store.client, input.directory, input.pack), {
      label: '导入解析模型'
    });
  const removeAction = useAsyncAction(
    (pack: ResearchModelsStatus['selectedPack']) => removeModels(store.client, pack),
    { label: '卸载解析模型' }
  );
  const cancelAction = useAsyncAction(() => cancelModels(store.client), { label: '取消模型下载' });

  useTransientSettingsEditor({
    label: '模型导入目录',
    dirty: importPath.trim().length > 0,
    busy: importAction.pending || removeAction.pending,
    pendingRef: removing,
    discard: () => setImportPath('')
  });
  const downloading = models.data?.downloading === true || download.pending;
  const reloadModels = models.reload;
  useEffect(() => {
    if (!downloading) {
      return;
    }
    // There is no push channel for the download; polling only exists while it is running.
    const timer = window.setInterval(() => reloadModels(), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [downloading, reloadModels]);

  const status = models.data;
  const refresh = (): void => {
    reloadModels();
  };
  const selected = status?.packs.find((pack) => pack.pack === status.selectedPack) ?? null;

  return (
    <FormSection
      title="文献与解析"
      testId="settings-section-literature-body"
    >
      <ZoteroSection client={store.client} />
      {models.error === null ? null : (
        <FormNote tone="warn" testId="settings-models-status-error">
          {models.error}
        </FormNote>
      )}

      <dl className="flex flex-col gap-1">
        <KeyValueRow
          label="就绪"
          value={status === null ? '读取中…' : status.ready ? '是' : '否'}
          testId="settings-models-ready"
        />
        <KeyValueRow
          label="当前配置"
          value={status === null ? '读取中…' : `${PACK_LABELS[status.selectedPack].label}，${STATE_LABELS[selected?.state ?? 'missing']}`}
          testId="settings-models-selected"
        />
        <KeyValueRow
          label="下载中"
          value={status === null ? '读取中…' : status.downloading ? '是' : '否'}
          testId="settings-models-downloading"
        />
        <KeyValueRow
          label="状态说明"
          value={modelErrorMessage(status?.error)}
          testId="settings-models-error"
        />
      </dl>

      {status === null ? null : (
        <>
          <SelectField
            label="解析配置"
            value={status.selectedPack}
            disabled={select.pending || downloading}
            options={status.packs.map((pack) => ({ value: pack.pack, label: `${PACK_LABELS[pack.pack].label}，${STATE_LABELS[pack.state]}` }))}
            onChange={(next) => {
              void select.run({ pack: next }).then(refresh);
            }}
            testId="settings-models-pack"
          />
          <ul className="flex flex-col gap-1" data-testid="settings-models-list">
            {status.packs.map((pack) => (
              <li key={pack.pack} className="flex flex-wrap items-center gap-2 text-[length:var(--font-micro-size)]">
                <span className="text-ink-muted">{PACK_LABELS[pack.pack].label}</span>
                <span className="text-ink-muted">
                  下载 {formatBytes(pack.bytes)}{pack.installedBytes > 0 ? ` · 已安装 ${formatBytes(pack.installedBytes)}` : ''}
                </span>
                <span className="text-ink-muted">{STATE_LABELS[pack.state]}</span>
                {pack.state === 'ready' || pack.error === null ? null : (
                  <span className="text-ink-muted">{modelErrorMessage(pack.error)}</span>
                )}
                <span className="text-ink-muted">{PACK_LABELS[pack.pack].note}</span>
              </li>
            ))}
          </ul>

          <dl className="flex flex-col gap-1">
            <KeyValueRow
              label="组件"
              value={status.models.map((model) => `${model.name} ${model.ready ? '✓' : '✗'}`).join('  ') || '无'}
              testId="settings-models-components"
            />
            {status.job === null ? null : (
              <KeyValueRow
                label="进度"
                value={`${STATE_LABELS[status.job.phase]}${status.job.bytesTotal > 0 ? ` ${formatBytes(status.job.bytesDone)} / ${formatBytes(status.job.bytesTotal)}` : ''}`}
                testId="settings-models-progress"
              />
            )}
          </dl>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="settings-models-download"
          disabled={download.pending || downloading || status === null}
          onClick={() => {
            if (status === null) return;
            void download.run({ pack: status.selectedPack }).then(refresh);
          }}
          className={`${formSecondaryButtonClass} inline-flex items-center gap-1`}
        >
          <DesktopIcon glyph={Download} />
          {downloading ? '下载中…' : '下载/校验选中配置'}
        </button>
        <button
          type="button"
          data-testid="settings-models-cancel"
          disabled={cancelAction.pending || !downloading}
          onClick={() => {
            void cancelAction.run().then(refresh);
          }}
          className={`${formSecondaryButtonClass} inline-flex items-center gap-1`}
        >
          <DesktopIcon glyph={Stop} />
          取消下载
        </button>
        <button
          type="button"
          data-testid="settings-models-remove"
          disabled={removeAction.pending || downloading || status === null || selected?.state === 'missing'}
          onClick={() => {
            if (status === null) return;
            setRemovePack(status.selectedPack);
          }}
          className={`${formSecondaryButtonClass} inline-flex items-center gap-1`}
        >
          <DesktopIcon glyph={Trash2} />
          卸载选中配置
        </button>
      </div>

      {status?.selectedPack === 'compact' ? <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            label="从已有目录导入"
            value={importPath}
            disabled={downloading}
            placeholder="/path/to/roc-model-assets"
            onChange={setImportPath}
            testId="settings-models-import-path"
          />
        </div>
        <button
          type="button"
          data-testid="settings-models-import"
          disabled={importAction.pending || downloading || importPath.trim() === ''}
          onClick={() => {
            if (status === null) return;
            void importAction.run({ directory: importPath.trim(), pack: 'compact' }).then((result) => {
              if (result.ok) {
                setImportPath('');
                refresh();
              }
            });
          }}
          className={`${formSecondaryButtonClass} inline-flex items-center gap-1`}
        >
          <DesktopIcon glyph={FolderMove} />
          校验并导入
        </button>
      </div> : <FormNote>完整解析直接下载无需账号授权的 OvisOCR3 4-bit 模型及运行依赖。</FormNote>}

      {download.error === null ? null : (
        <FormNote tone="warn" testId="settings-models-download-error">
          {download.error}
        </FormNote>
      )}
      {select.error === null ? null : (
        <FormNote tone="warn" testId="settings-models-select-error">{select.error}</FormNote>
      )}
      {importAction.error === null ? null : (
        <FormNote tone="warn" testId="settings-models-import-error">{importAction.error}</FormNote>
      )}
      {removeAction.error === null ? null : (
        <FormNote tone="warn" testId="settings-models-remove-error">{removeAction.error}</FormNote>
      )}
      {cancelAction.error === null ? null : (
        <FormNote tone="warn" testId="settings-models-cancel-error">{cancelAction.error}</FormNote>
      )}
      <ConfirmDialog
        open={removePack !== null}
        title="卸载解析模型？"
        message={`将删除「${removePack === null ? '' : PACK_LABELS[removePack].label}」在本机的模型文件。`}
        detail="相关解析需要重新下载或导入模型后才能使用，已有文献和解析结果会保留。"
        confirmLabel="卸载模型"
        tone="destructive"
        testId="settings-models-remove-confirm"
        confirmDisabled={downloading}
        pending={removeAction.pending}
        error={removeAction.error}
        onCancel={() => setRemovePack(null)}
        onConfirm={() => {
          if (removePack === null || removing.current || downloading) return;
          removing.current = true;
          void removeAction.run(removePack).then((result) => {
            if (result.ok) setRemovePack(null);
            refresh();
          }).finally(() => { removing.current = false; });
        }}
      />
    </FormSection>
  );
}

export function SandboxSection({ store }: { store: SettingsStore }): React.JSX.Element {
  const toolchain = useAsyncResource('settings:toolchain', () => getToolchainStatus(store.client), {
    label: '读取工具链状态'
  });
  const rtk = useAsyncResource('settings:rtk', () => getRtkStatus(store.client), { label: '读取 rtk 状态' });

  const toolchainStatus = toolchain.data;
  const rtkStatus = rtk.data;

  return (
    <FormSection
      title="编译与沙箱"
      readOnly
      testId="settings-section-sandbox-body"
    >
      {toolchain.error === null ? null : (
        <FormNote tone="warn" testId="settings-toolchain-error">
          {toolchain.error}
        </FormNote>
      )}
      <dl className="flex flex-col gap-1">
        <KeyValueRow
          label="工具链"
          value={toolchainStatus === null ? '读取中…' : toolchainStatus.available ? '可用' : '不可用'}
          testId="settings-toolchain-available"
        />
        <KeyValueRow label="Vale" value={toolchainStatus?.versions?.vale ?? '—'} testId="settings-toolchain-vale" />
        <KeyValueRow label="Typst" value={toolchainStatus?.versions?.typst ?? '—'} testId="settings-toolchain-typst" />
        <KeyValueRow
          label="tectonic"
          value={toolchainStatus?.versions?.tectonic ?? '—'}
          testId="settings-toolchain-tectonic"
        />
        <KeyValueRow label="错误" value={toolchainStatus?.error ?? '无'} testId="settings-toolchain-detail-error" />
      </dl>
      {toolchainStatus !== null && !toolchainStatus.available && toolchainStatus.error !== null ? (
        <FormNote tone="warn" testId="settings-toolchain-unavailable">
          编译与实验在工具链就绪前都会失败：{toolchainStatus.error}
        </FormNote>
      ) : null}

      <div className="pt-2">
        {rtk.error === null ? null : (
          <FormNote tone="warn" testId="settings-rtk-error">
            {rtk.error}
          </FormNote>
        )}
        <dl className="flex flex-col gap-1">
          <KeyValueRow
            label="rtk"
            value={
              rtkStatus === null
                ? '读取中…'
                : rtkStatus.resourceState === 'ready'
                  ? `已启用为 agent 命令代理（${rtkStatus.binaryPath}）`
                  : `不可用（${rtkStatus.bypassReason ?? '缺少二进制'}）`
            }
            testId="settings-rtk-status"
          />
          <KeyValueRow label="配置文件" value={rtkStatus?.configPath ?? '—'} testId="settings-rtk-config" />
          <KeyValueRow label="tee 目录" value={rtkStatus?.teeDir ?? '—'} testId="settings-rtk-tee" />
        </dl>
      </div>

    </FormSection>
  );
}
