import {DetailsMotion} from '../shared/DetailsMotion';
import {ChoiceField} from '../shared/ChoiceField';
import {useEffect, useRef, useState} from 'react';
import type {DocumentImportBatch} from '../../shared/schemas/research-document-import-batch';
import {runIpcAction} from '../app/loaded-state';
import type {RocClient} from '../shared/roc-client';
import {ActionButton, formInputClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';

const labels: Record<DocumentImportBatch['entries'][number]['status'], string> = {
  queued: '等待保存', receiving: '正在保存', saved: '原件已保存', importing: '登记文献中',
  waiting_parse: '等待解析', parsing: '正在解析', parsed: '解析完成', duplicate: '重复跳过', failed: '失败'
};
const explanations: Record<string, string> = {
  ENOENT: '找不到原件，请恢复文件位置后重试。',
  EACCES: '无法读取文件，请检查访问权限。',
  EPERM: '无法读取文件，请检查访问权限。',
  ENOSPC: '磁盘空间不足，请清理后重试。',
  research_source_format_unsupported: '文件格式不支持。',
  research_document_source_changed: '源文件已发生变化，请重新选择。',
  research_file_size_invalid: '原件为空或超过 512 MB。',
  research_document_not_found: '文档已移除。',
  research_models_unavailable: '需要先下载解析模型。',
  research_document_parse_cancelled: '解析已取消。',
  research_document_body_empty_or_invalid: '解析未提取到可用正文。'
};

type BatchSummary = {id: string; createdAt: string; total: number; pending: number; failed: number};
type Props = {client: RocClient; projectId: string | null; initialBatchId: string | null; writable: boolean; onDocumentsChanged: () => void};
const pageSize = 20;
const pollMs = 1500;
const isPending = ({status}: DocumentImportBatch['entries'][number]) =>
  status !== 'parsed' && status !== 'duplicate' && status !== 'failed';

export function DocumentImportBatches({client, projectId, initialBatchId, writable, onDocumentsChanged}: Props) {
  const [offset, setOffset] = useState(0);
  const [history, setHistory] = useState<BatchSummary[]>([]);
  const [selected, setSelected] = useState(initialBatchId);
  const [batch, setBatch] = useState<DocumentImportBatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const retryToken = useRef<symbol | null>(null);
  const notified = useRef(new Map<string, boolean>());
  useEffect(() => () => {retryToken.current = null;}, [client, projectId]);
  const onChange = useRef(onDocumentsChanged);
  onChange.current = onDocumentsChanged;

  useEffect(() => {
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const recover = (message: string): void => {
      setError(message);
      // Loading a stale batch is visible, but brief IPC failures must not
      // permanently freeze progress. Do not retry endlessly while disconnected.
      if (++failures <= 3) timer = setTimeout(() => void update(), pollMs * 2 ** (failures - 1));
    };
    const update = async (): Promise<void> => {
      const result = await runIpcAction(() => client.api.research.listDocumentImportBatches({projectId, offset}));
      if (stopped) return;
      if (!result.ok) {recover(result.error); return;}
      setHistory(result.data);
      const batchId = selected ?? result.data[0]?.id;
      if (batchId === undefined) {setBatch(null); setError(null); return;}
      const detail = await runIpcAction(() => client.api.research.readDocumentImportBatch({projectId, batchId}));
      if (stopped) return;
      if (!detail.ok) {recover(detail.error); return;}
      if (detail.data.id !== batchId) {recover('导入记录与所选批次不匹配，请刷新。'); return;}
      failures = 0;
      setError(null);
      setBatch(detail.data);
      let changed = false;
      for (const entry of detail.data.entries) {
        if (entry.documentId === null) continue;
        const previous = notified.current.get(entry.documentId);
        const parsed = entry.status === 'parsed';
        // Registering the file and successfully finishing its parse are
        // separate user-visible milestones, even if the ID never changes.
        if (previous === undefined || (parsed && !previous)) {
          notified.current.set(entry.documentId, parsed);
          changed = true;
        }
      }
      while (notified.current.size > 1500) notified.current.delete(notified.current.keys().next().value!);
      if (changed) onChange.current();
      if (detail.data.entries.some(isPending) || result.data.some(entry => entry.pending > 0)) {
        timer = setTimeout(() => void update(), pollMs);
      }
    };
    void update();
    return () => {stopped = true; clearTimeout(timer);};
  }, [client, projectId, selected, offset, refresh]);

  const select = (id: string | null, page = offset): void => {
    // A retry has already been submitted, but cannot repaint a different view.
    if (id === selected && page === offset) return;
    retryToken.current = null;
    setRetrying(false);
    setRetryError(null);
    setError(null);
    setSelected(id);
    setBatch(null);
    setOffset(page);
  };
  const retry = async (batchId: string): Promise<void> => {
    if (retryToken.current !== null) return;
    const token = Symbol();
    retryToken.current = token;
    setRetrying(true);
    setRetryError(null);
    const result = await runIpcAction(() => client.api.research.retryDocumentImportBatch({projectId, batchId}));
    if (retryToken.current !== token) return;
    retryToken.current = null;
    setRetrying(false);
    if (!result.ok) {setRetryError(result.error); return;}
    setRefresh(value => value + 1);
  };

  if (batch === null && history.length === 0 && error === null && offset === 0) return null;
  const entries = batch?.entries ?? [];
  const parsed = entries.filter(entry => entry.status === 'parsed').length;
  const duplicate = entries.filter(entry => entry.status === 'duplicate').length;
  const failed = entries.filter(entry => entry.status === 'failed').length;
  const pending = entries.filter(isPending).length;
  const pinned = batch !== null && selected === batch.id && !history.some(entry => entry.id === selected);

  return (
    <section aria-label="文档导入批次" className="flex flex-col gap-2">
      {(history.length > 0 || pinned) && <label className="flex items-center gap-2">
        <span>导入记录</span>
        <ChoiceField className={formInputClass} value={selected ?? history[0]?.id} onChange={choiceValue => select(choiceValue)}>
          {pinned && <option value={batch.id}>当前批次（{entries.length} 份）</option>}
          {history.map(entry => <option key={entry.id} value={entry.id}>
            {new Date(entry.createdAt).toLocaleString()}（{entry.total} 份）
          </option>)}
        </ChoiceField>
      </label>}
      {(offset > 0 || history.length === pageSize) && <div className="flex gap-2">
        <ActionButton disabled={offset === 0} onClick={() => select(null, offset - pageSize)}>上一批记录</ActionButton>
        <ActionButton disabled={history.length < pageSize} onClick={() => select(null, offset + pageSize)}>更早的记录</ActionButton>
      </div>}
      <FeedbackMotion>{(error ?? retryError) !== null &&
        <ActionStatus state="error">{error ?? retryError}</ActionStatus>}</FeedbackMotion>
      {error !== null && <ActionButton className="self-start" onClick={() => setRefresh(value => value + 1)}>
        刷新导入进度
      </ActionButton>}
      {batch !== null && <>
        <p role="status" className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
          <span>共 {entries.length} 份</span><span>解析完成 {parsed}</span><span>重复 {duplicate}</span>
          <span>处理中 {pending}</span><span>失败 {failed}</span>
        </p>
        <DetailsMotion open={failed > 0 || undefined}>
          <summary>逐文件状态</summary>
          <ul className="max-h-52 overflow-auto">
            {entries.map(entry => <li key={entry.id} className="flex min-w-0 flex-wrap gap-x-2 gap-y-1 py-2">
              <span className="min-w-0 max-w-full wrap-anywhere">{entry.filename}</span><span className="text-ink-muted">{labels[entry.status]}</span>
              {entry.error && <span className="min-w-0 max-w-full wrap-anywhere text-ink-muted">{explanations[entry.error] ?? entry.error}</span>}
            </li>)}
          </ul>
        </DetailsMotion>
        {writable && failed > 0 && <ActionButton loading={retrying} onClick={() => void retry(batch.id)}>
          重试失败文档
        </ActionButton>}
      </>}
    </section>
  );
}
