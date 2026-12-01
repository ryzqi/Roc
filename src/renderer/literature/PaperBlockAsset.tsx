import {useId, useState} from 'react';
import {paperObjectId} from '../../shared/schemas/research-paper-ir-v2';
import type {ResearchDocument, ResearchDocumentParse} from '../../shared/types';
import type {RocClient} from '../shared/roc-client';
import {useAsyncResource} from '../app/use-async-resource';
import {ErrorBar} from '../shell/ErrorBar';
import {documentContentHash} from './document-content-hash';

/** Read the exact parser image next to raw block text, using the verified project preview protocol. */
export default function PaperBlockAsset({client, projectId, document, parsed, block}: {
  client: RocClient; projectId: string; document: ResearchDocument; parsed: ResearchDocumentParse;
  block: ResearchDocumentParse['content']['blocks'][number]
}): React.JSX.Element {
  const key = JSON.stringify([projectId, document.id, parsed.run.id, document.sourceHash, block.id, block.imageAssetId]);
  const [figureKey, setFigureKey] = useState<string | null>(null);
  const figureDetailsId = useId();
  const [imageError, setImageError] = useState<{key: string; message: string} | null>(null);
  const read = useAsyncResource(key, async () => {
    const expected = parsed.content.assets.find(asset => asset.id === block.imageAssetId);
    if (expected === undefined) throw new Error('该块的解析图像未记录在所选版本中。');
    const parseHash = await documentContentHash(parsed.content);
    const response = await client.api.research.previewDocument({projectId, documentId: document.id, parseId: parsed.run.id,
      sourceHash: document.sourceHash, parseHash});
    if (!response.ok) return response;
    const preview = response.data;
    if (preview.projectId !== projectId || preview.documentId !== document.id || preview.parseId !== parsed.run.id ||
        preview.sourceHash !== document.sourceHash || preview.parseHash !== parseHash) throw new Error('解析图像返回了另一来源版本。');
    const asset = preview.assets.find(asset => asset.id === expected.id);
    if (asset === undefined || asset.sha256 !== expected.sha256 || asset.size !== expected.size ||
        asset.kind !== expected.kind || asset.page !== expected.page) throw new Error('解析图像与保存的块资产不一致。');
    const url = `roc-preview://research/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(document.id)}` +
      `/parses/${encodeURIComponent(parsed.run.id)}/${encodeURIComponent(asset.id)}/${asset.sha256}.png`;
    if (asset.resourceUrl !== url) throw new Error('解析图像资源未绑定所选项目和版本。');
    return {ok: true as const, data: asset};
  }, {label: '读取解析图像'});
  const canReadFigure = block.kind === 'figure' && block.visual && document.currentParseId === parsed.run.id;
  const showFigure = Boolean(canReadFigure && figureKey === key);
  const figure = useAsyncResource(showFigure ? key : null, async () => {
    const objectId = paperObjectId('figure', parsed.run.id, block.id);
    const result = await client.api.research.understandScientificFigure({projectId, documentId: document.id, objectId});
    if (result.ok && (result.data.source.objectId !== objectId ||
        result.data.source.source.paperIR.identity.parseId !== parsed.run.id ||
        result.data.source.image.sha256 !== read.data?.sha256)) throw new Error('图解与当前显示的论文图像不一致。');
    return result;
  }, {label: '读取图解'});
  const details = figure.status === 'ready' ? figure.data?.interpretation : null;
  const observations = details ? [
    ...details.panels.map(panel => [panel.label, panel.description]),
    ...details.modules.map(module => [module.label, module.role]),
    ...details.connections.map(connection => [`${connection.from} → ${connection.to}`, connection.description]),
    ...details.lineTrends.map(trend => [trend.series, trend.description]),
    ...details.barComparisons.map(comparison => [`${comparison.firstCategory} / ${comparison.secondCategory}`, comparison.description]),
    ...details.legends.map(legend => [legend.label, legend.visualEncoding]),
    ...details.axes.map(axis => [axis.orientation === 'other' ? '坐标轴' : `${axis.orientation.toUpperCase()} 轴`, axis.label]),
    ...details.limitations.map(limitation => ['识别局限', limitation])
  ] : [];
  const asset = read.status === 'ready' ? read.data : null;
  const failure = imageError?.key === key ? imageError.message : read.error;
  const retry = (): void => {setImageError(null); read.reload();};
  return <figure className="min-w-0" data-testid="reader-block-asset">
    {read.status === 'loading' ? <p role="status" className="text-ink-muted">读取解析图像…</p> : null}
    {failure === null ? null : <ErrorBar error={{level: 'blocked', message: failure, retry}}/>}
    {asset === null || failure !== null ? null : <>
      <img key={asset.resourceUrl} src={asset.resourceUrl} alt={`${block.label}保存的解析图像`} loading="lazy" decoding="async"
        className="h-auto max-w-full border-[0.5px] border-line-default" data-testid="reader-block-asset-image"
        onError={() => setImageError({key, message: '所选解析图像读取或解码失败，请重新核对原文。'})}/>
      <figcaption className="mt-1 break-words text-[length:var(--font-meta-size)] text-ink-muted">
        解析图像{asset.page === null ? '' : `，第 ${asset.page} 页`}
      </figcaption>
      {canReadFigure ? <button type="button" className="mt-2 min-h-8 rounded-control border border-line-default px-3 text-sm text-ink-primary hover:bg-[var(--overlay-hover)]"
        aria-expanded={showFigure} aria-controls={figureDetailsId} onClick={() => setFigureKey(showFigure ? null : key)}>
        {showFigure ? '收起图解' : '查看图解'}
      </button> : null}
      {showFigure ? <div id={figureDetailsId} className="mt-2 space-y-2 break-words text-sm">
        {figure.status === 'loading' ? <p role="status" className="text-ink-muted">正在读取图解…</p> : null}
        {figure.error === null ? null : <ErrorBar error={{level: 'blocked', message: figure.error, retry: figure.reload}}/>}
        {details ? <p className="text-ink-muted">图解由模型生成，具体数值以论文原文为准。</p> : null}
        {details && observations.length === 0 ? <p>未识别到可描述的图形内容。</p> : null}
        {observations.length ? <dl className="space-y-1">{observations.map(([label, description], index) =>
          <div key={`${label}-${index}`}><dt className="inline font-medium">{label} </dt><dd className="inline">{description}</dd></div>)}
        </dl> : null}
      </div> : null}
    </>}
  </figure>;
}
