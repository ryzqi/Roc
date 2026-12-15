import {useFormProblem, publicationField} from './use-form-problem';
import {useDraftUndo} from '../shared/use-draft-undo';
import {ChoiceField} from '../shared/ChoiceField';
import {researchCitationStyles, researchCitationStyleSchema, type ResearchCitationStyle} from '../../shared/schemas/research-citation-style';
import {useEffect, useRef, useState} from 'react';
import type {ResearchExportInputs, ResearchExportPublicationReview} from '../../shared/schemas/research-export-publication';
import {researchExportPrepareRequestSchema, type ResearchExportExecution, type ResearchExportInputsRequest,
  type ResearchExportPrepare} from '../../shared/schemas/research-exports';
import {researchCrateProfile, researchCrateVersion} from '../../shared/schemas/research-ro-crate';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction} from '../app/use-async-resource';
import {ActionButton, formSecondaryButtonClass, formSelectClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';
import {emptyExportLicense, emptyExportMetadata, exportLicenseInput, exportMetadataInput, exportOptionalText,
  ExportLicenseFields, ExportMetadataFields, ExportTextField} from './ExportMetadataFields';
import {ExportResourceEditor, type ExportResourceDraft} from './ExportResourceEditor';
import {ExportPublicationReceipt} from './ExportPublicationReceipt';

type PrepareRequest = Omit<ResearchExportPrepare, 'ownerRunId'>;
export function ExportPublicationEditor({client, selection, inputs, initialPublication, writable, onDirty, onPending, onPrepared, onDiscard}: {
  client: RocClient; selection: ResearchExportInputsRequest; inputs: ResearchExportInputs;
  initialPublication?: Pick<ResearchExportPublicationReview['publication'], 'name' | 'description' | 'authors'>;
  writable: boolean;
  onDirty: (value: boolean) => void; onPending: (value: boolean) => void;
  onPrepared: (value: ResearchExportExecution) => void; onDiscard: () => void
}): React.JSX.Element {
  const [conversionFormats, setConversionFormats] = useState<('docx' | 'html')[]>([]);
  const [reportCitationStyle, setReportCitationStyle] = useState<ResearchCitationStyle | ''>('');
  const [publication, setPublication] = useState(() => ({name: initialPublication?.name ?? '', description: initialPublication?.description ?? '', datePublished: '', license: emptyExportLicense()}));
  const [authors, setAuthors] = useState(() => initialPublication?.authors.length ? initialPublication.authors.map(author => ({name: author.name, orcid: author.orcid ?? ''})) : [{name: '', orcid: ''}]);
  const [resources, setResources] = useState<ExportResourceDraft[]>(() => inputs.resources.map(() =>
    ({...emptyExportMetadata(), kind: '', delivery: '', acquisitionUrl: '', instructions: ''})));
  const [references, setReferences] = useState(() => inputs.references.map(reference =>
    ({...emptyExportMetadata(), name: reference.name, url: reference.url ?? '', instructions: ''})));
  const [selected, setSelected] = useState(0), [referenceIndex, setReferenceIndex] = useState(0);
  const problem = useFormProblem();
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PrepareRequest | null>(null);
  const busy = useRef(false), mounted = useRef(true), requestId = useRef(crypto.randomUUID());
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const recapture = useAsyncAction(() => client.api.research.getExportInputs(selection), {label: '重新核对出版来源'});
  const prepare = useAsyncAction((request: PrepareRequest) => client.api.research.prepareExport(request), {label: '生成科研交付包'});
  const pending = recapture.pending || prepare.pending;
  const change = (): void => {
    onDirty(true); setPreview(null); problem.clear(); setSourceError(null); requestId.current = crypto.randomUUID(); recapture.reset(); prepare.reset();
  };
  const finish = (): boolean => {
    busy.current = false;
    if (!mounted.current) return false;
    onPending(false); return true;
  };
  const candidate = inputs.resources[selected], resource = resources[selected], reference = references[referenceIndex];
  const undo = useDraftUndo(authors, next => {setAuthors(next); change();}, pending || !writable);
  return <form ref={problem.form} noValidate className="flex min-w-0 flex-col gap-3" data-testid="artifact-export-editor" onSubmit={event => {
    event.preventDefault();
    if (!writable || busy.current || preview === null) return;
    busy.current = true; onPending(true);
    void prepare.run(preview).then(result => {
      if (!finish() || !result.ok) return;
      onDirty(false); onPrepared(result.data);
    });
  }}>
    {undo.notice}
    <fieldset disabled={pending || !writable} className="flex min-w-0 flex-col gap-3">
      <h3 className="font-semibold">公开出版信息</h3>
      <label className="flex flex-col gap-1">报告与转换稿引用格式
        <ChoiceField className={formSelectClass} value={reportCitationStyle} onChange={choiceValue => {
          setReportCitationStyle(choiceValue === '' ? '' : researchCitationStyleSchema.parse(choiceValue)); change();
        }}>
          <option value="">按项目语言选择</option>
          {Object.entries(researchCitationStyles).map(([key, style]) => <option key={key} value={key}>{style.label}</option>)}
        </ChoiceField>
      </label>
      <ExportTextField label="出版名称" value={publication.name} onChange={name => {setPublication({...publication, name}); change();}}/>
      <ExportTextField label="出版说明" value={publication.description} multiline
        onChange={description => {setPublication({...publication, description}); change();}}/>
      <ExportTextField label="发布日期" type="date" value={publication.datePublished}
        onChange={datePublished => {setPublication({...publication, datePublished}); change();}}/>
      <section className="flex flex-col gap-2" aria-label="出版作者">
        {authors.map((author, index) => <div className="flex min-w-0 flex-col gap-2 pt-4" key={index}>
          <ExportTextField label={`作者 ${index + 1} 姓名`} value={author.name} onChange={name => {
            setAuthors(authors.map((value, at) => at === index ? {...value, name} : value)); change();
          }}/>
          <ExportTextField label={`作者 ${index + 1} ORCID URL（可留空）`} value={author.orcid} onChange={orcid => {
            setAuthors(authors.map((value, at) => at === index ? {...value, orcid} : value)); change();
          }}/>
          {writable ? <button type="button" className={`${formSecondaryButtonClass} self-start`} disabled={authors.length === 1}
            onClick={() => {undo.remove(authors.filter((_, at) => at !== index), `已移除作者 ${index + 1}`);}}>移除作者 {index + 1}</button> : null}
        </div>)}
        {writable ? <button type="button" className={`${formSecondaryButtonClass} self-start`} disabled={authors.length >= 100}
          onClick={() => {setAuthors([...authors, {name: '', orcid: ''}]); change();}}>添加作者</button> : null}
      </section>
      <section className="flex min-w-0 flex-col gap-2" aria-label="出版许可">
        <h3 className="font-semibold">出版许可</h3>
        <ExportLicenseFields value={publication.license} onChange={license => {setPublication({...publication, license}); change();}}/>
      </section>
      {candidate === undefined || resource === undefined ? null : <section aria-label={`资源 ${selected + 1}`} className="flex min-w-0 flex-col gap-2 pt-4">
        <h3 className="font-semibold">原始资源，共 {inputs.resources.length} 项</h3>
        <label className="flex flex-col gap-1 text-ink-muted">选择待审查资源
          <ChoiceField className={formSelectClass} value={selected}
            onChange={choiceValue => {problem.clear();setSelected(Number(choiceValue));}}>
            {inputs.resources.map((value, index) => <option key={index} value={index}>
              {index + 1}. {value.source.kind} / {value.source.path}
            </option>)}
          </ChoiceField>
        </label>
        <ExportResourceEditor candidate={candidate} value={resource} onChange={value => {
          setResources(resources.map((item, index) => index === selected ? value : item)); change();
        }}/>
      </section>}
      {reference === undefined ? null : <section aria-label={`参考文献 ${referenceIndex + 1}`} className="flex min-w-0 flex-col gap-2 pt-4">
        <h3 className="font-semibold">参考文献，共 {references.length} 项</h3>
        <label className="flex flex-col gap-1 text-ink-muted">选择待审查文献
          <ChoiceField className={formSelectClass} value={referenceIndex}
            onChange={choiceValue => {problem.clear();setReferenceIndex(Number(choiceValue));}}>
            {inputs.references.map((value, index) => <option key={value.id} value={index}>{value.id}</option>)}
          </ChoiceField>
        </label>
        <p className="text-ink-muted">参考文献仅交付元数据。</p>
        <ExportMetadataFields value={reference} onChange={metadata => {
          setReferences(references.map((value, index) => index === referenceIndex ? {...value, ...metadata} : value)); change();
        }}/>
        <ExportTextField label="文献获取说明" value={reference.instructions} multiline onChange={instructions => {
          setReferences(references.map((value, index) => index === referenceIndex ? {...value, instructions} : value)); change();
        }}/>
      </section>}
    </fieldset>
    {problem.feedback}
    <FeedbackMotion>{sourceError === null ? null : <ActionStatus state="error" className="text-[var(--st-warn)]">{sourceError}</ActionStatus>}</FeedbackMotion>
    <FeedbackMotion>{recapture.error === null ? null : <ActionStatus state="error" className="text-[var(--st-warn)]">{recapture.error}</ActionStatus>}</FeedbackMotion>
    <FeedbackMotion>{prepare.error === null ? null : <ActionStatus state="error" className="text-[var(--st-warn)]">{prepare.error}</ActionStatus>}</FeedbackMotion>
    {pending ? <ActionStatus state="pending" icon={null}>
      {recapture.pending ? '正在核对当前来源…' : '正在提交生成请求…'}
    </ActionStatus> : null}
    <fieldset className="flex flex-col gap-2" disabled={!writable || pending}>
      <legend>附加转换稿</legend>
      {(['docx', 'html'] as const).map(format => <label key={format} className="flex items-center gap-2">
        <input type="checkbox" checked={conversionFormats.includes(format)} onChange={event => {
          setConversionFormats(current => event.target.checked ? [...current, format] : current.filter(value => value !== format)); setPreview(null);
        }}/>{format.toUpperCase()}
      </label>)}
      <p className="text-ink-muted">由已批准正文生成；不转换 TeX 模板布局，正文中的公式和表格语法保留为文本。请检查转换稿。</p>
    </fieldset>
    {preview === null ? null : <section className="flex min-w-0 flex-col gap-2 pt-4" data-testid="artifact-export-preview">
      <p>转换稿：{preview.conversionFormats?.join("、") || "不生成"}；引用样式：{preview.reportCitationStyle || "按语言默认"}</p>
      <ExportPublicationReceipt review={preview.publicationReview}/>
    </section>}
    <div className="flex flex-wrap gap-2">
      <ActionButton variant="compact" disabled={pending || !writable}
        loading={recapture.pending} loadingLabel="正在核对当前来源…"
        data-testid="artifact-export-preview-button" onClick={() => {
          if (!writable || busy.current) return;
          const missing = resources.findIndex((value, index) => value.delivery === '' || value.kind === '' ||
            inputs.resources[index]!.mandatory && value.delivery !== 'bundled');
          if (missing !== -1) {setSelected(missing); problem.show(resources[missing].kind === '' ? '科研对象类型' : '交付方式','请明确选择对象类型与交付方式。',`资源 ${missing + 1}`); return;}
          const parsed = researchExportPrepareRequestSchema.safeParse({
            ...selection, requestId: requestId.current, title: publication.name,
            ...(conversionFormats.length ? {conversionFormats} : {}),
            ...(reportCitationStyle === '' ? {} : {reportCitationStyle}),
            publicationReview: {
              sourceHash: inputs.sourceHash,
              publication: {...publication, profile: researchCrateProfile, version: researchCrateVersion,
                authors: authors.map(author => ({name: author.name, orcid: exportOptionalText(author.orcid)})),
                license: exportLicenseInput(publication.license)},
              resources: resources.map((value, index) => ({
                source: inputs.resources[index]!.source, kind: value.kind,
                ...exportMetadataInput(value),
                delivery: value.delivery === 'bundled' ? {kind: 'bundled'} :
                  {kind: 'metadata_only', url: exportOptionalText(value.acquisitionUrl), instructions: value.instructions}
              })),
              references: references.map((value, index) => ({
                id: inputs.references[index]!.id, ...exportMetadataInput(value), instructions: value.instructions
              }))
            }
          });
          if (!parsed.success) {
            const issue = parsed.error.issues[0];
            const [,group,row] = issue.path;
            if (typeof row === 'number' && (group === 'resources' || group === 'references')) {
              if (group === 'resources') setSelected(row); else setReferenceIndex(row);
              const field = issue.message === 'research_export_software_metadata_required' && resources[row]?.version.trim()
                ? '公开 URL（软件必填）' : publicationField(issue);
              problem.report(issue, field, `${group === 'resources' ? '资源' : '参考文献'} ${row + 1}`);
            } else problem.report(issue, publicationField(issue));
            return;
          }
          setPreview(null); problem.clear(); setSourceError(null); busy.current = true; onPending(true);
          void recapture.run().then(result => {
            if (!finish() || !result.ok) return;
            if (result.data.sourceHash !== inputs.sourceHash) {
              setSourceError('出版来源已变化。请放弃本次编辑，重新读取来源并审查。'); return;
            }
            setPreview(parsed.data);
          });
        }}>预览并核对当前来源</ActionButton>
      {writable ? <ActionButton type="submit" variant="primary" disabled={pending || !writable || preview === null}
        loading={prepare.pending} loadingLabel="正在提交生成请求…"
        data-testid="artifact-export-prepare">确认清单并生成 ZIP</ActionButton> : null}
      <button type="button" className={formSecondaryButtonClass} disabled={pending}
        data-testid="artifact-export-discard" onClick={() => {onDirty(false); onDiscard();}}>放弃本次编辑</button>
    </div>
  </form>;
}
