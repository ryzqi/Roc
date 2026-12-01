import {parseDocumentBlocks} from './parse-blocks';
import {formatDoi, isCitationKeyValid} from './format';
import {downloadModels} from '../shared/research-models-store';

import {requestReadingChange} from './reading-interactions';

import type {PaperReaderProps} from './paper-reader-types';
import type {PaperReaderController} from './use-paper-reader-controller';

export function paperReaderView(state: PaperReaderController, props: PaperReaderProps, selected: NonNullable<PaperReaderController['selected']>) {
  const {
    activeDocument, comparePdf, content, copy, downloadError, downloadPending,
    keyDraft, literature, models, reader, readingMode, reloadModels,
    scope, setActionBusy, setActionNote, setDownloadError, setDownloadPending, setKeyDraft,
    setMetadataOpen, setParseOpen, setReadingMode,
  } = state;
  const blocks = content === null ? [] : parseDocumentBlocks(content);
  const paperTitle = selected.metadata.title.trim().length > 0 ? selected.metadata.title : selected.bibliography.title;
  const paperAuthors = selected.metadata.authors.length === 0 ? '作者未知' : selected.metadata.authors.join('，');
  const showOriginal = activeDocument?.mediaType === 'application/pdf' && (readingMode !== 'parsed' || reader.parsed === null);
  const showParsed = !showOriginal || (comparePdf && reader.parsed !== null);
  const changeReadingMode = (mode: typeof readingMode): void => {
    requestReadingChange(literature.projectId ?? '', () => setReadingMode(mode));
  };
  const revealDisclosure = (testId: string): void => {
    if (testId === 'reader-tools-disclosure') setMetadataOpen(true);
    else if (testId === 'reader-parse-disclosure') setParseOpen(true);
  };
  // `null` when the record carries no DOI — never a placeholder, and never the
  // bibliography copy when the metadata one is missing (they are equal by contract:
  // `library-repository.import` rejects a mismatch).
  const readerDoi = formatDoi(selected.metadata.doi);

  /**
   * The model row's single source of truth.
   *
   * `canDownload` is false when the backend reported no model directory at all
   * (`models: []`): `models.download` would then throw `research_models_unavailable`,
   * so the button is not offered — a disabled control with a stated reason beats a
   * button that can only fail.
   */
  const modelsState = (() => {
    const status = models.data;
    const modelCount = status?.models.length ?? 0;
    const downloading = downloadPending || status?.downloading === true;
    if (models.status === 'error') {
      return { label: models.error ?? '状态读取失败', ready: false, downloading, modelCount, canDownload: false, tone: 'bad' as const };
    }
    if (status === null) {
      return { label: '读取中…', ready: false, downloading, modelCount, canDownload: false, tone: 'muted' as const };
    }
    if (downloadError !== null) {
      // A failed download must not remove the only retry affordance: the row stays
      // actionable as long as the backend reported a model directory at all.
      return {
        label: `未就绪（${downloadError}）`,
        ready: false,
        downloading,
        modelCount,
        canDownload: modelCount > 0,
        tone: 'bad' as const
      };
    }
    if (downloading) {
      return { label: '下载中', ready: false, downloading, modelCount, canDownload: true, tone: 'muted' as const };
    }
    if (status.ready) {
      return { label: '已就绪', ready: true, downloading, modelCount, canDownload: true, tone: 'muted' as const };
    }
    return {
      label: status.error === null ? '未安装' : `未就绪（${status.error}）`,
      ready: false,
      downloading,
      modelCount,
      canDownload: modelCount > 0,
      tone: modelCount > 0 ? ('muted' as const) : ('bad' as const)
    };
  })();

  /**
   * Starts the model download **without blocking** on it.
   *
   * The poll above turns the backend's `downloading` flag into progress, and the
   * final status arrives through a re-read when the call settles.
   */
  const startModelDownload = (): void => {
    setDownloadError(null);
    setDownloadPending(true);
    void downloadModels(literature.client, { pack: models.data?.selectedPack ?? 'compact' })
      .then((result) => {
        if (!result.ok) {
          setDownloadError(result.error.message);
        }
      })
      .catch((error: unknown) => {
        setDownloadError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setDownloadPending(false);
        reloadModels();
      });
  };

  /**
   * Runs a header action and turns its outcome into the row's single status line.
   *
   * `null` means "the backend already reported why" — `literature.action.error`
   * carries the backend's own message and is rendered by the hub, so repeating it
   * here would be a second copy to keep in sync.
   */
  const runHeaderAction = async (run: () => Promise<string | null>): Promise<void> => {
    setActionBusy(true);
    setActionNote(null);
    try {
      setActionNote(await run());
    } finally {
      setActionBusy(false);
    }
  };

  const copyBibtex = (): void => {
    void runHeaderAction(async () => {
      const exported = await literature.exportItem(selected, 'bibtex');
      if (exported === null) {
        return null;
      }
      copy.copy(exported.content);
      return `已复制 BibTeX（${exported.filename}，${exported.content.length} 字符）`;
    });
  };

  /**
   * There is no save-as dialog on the export path (F16), so the only place an
   * export can land is the bound workspace — and the message says exactly which
   * relative path, with the absolute one the scope knows, rather than "导出成功".
   */
  const exportBibtexToWorkspace = (): void => {
    if (!scope.writable) return;
    void runHeaderAction(async () => {
      const exported = await literature.exportItem(selected, 'bibtex');
      if (exported === null) {
        return null;
      }
      const written = await literature.writeToWorkspace({
        relativePath: `literature/${exported.filename}`,
        content: exported.content
      });
      if (written === null) {
        return null;
      }
      return `已写入工作区：${scope.workspacePath ?? '(未绑定工作目录)'}/${written}`;
    });
  };

  const saveCitationKey = (): void => {
    if (!scope.writable) return;
    const next = (keyDraft ?? '').trim();
    if (!isCitationKeyValid(next)) {
      setActionNote('引用键含有不支持的字符，请移除空格、逗号、花括号、反斜杠、%、# 或引号。');
      return;
    }
    void runHeaderAction(async () => {
      const ok = await literature.setCitationKey(selected, next);
      if (!ok) {
        return null;
      }
      setKeyDraft(null);
      return `引用 key 已改为 ${next}`;
    });
  };

  const askAssistant = (): void => {
    void runHeaderAction(async () => {
      await literature.askAssistantAboutSelected();
      return null;
    });
  };

  return {...props, ...state, selected,
    askAssistant, blocks, changeReadingMode, copyBibtex, exportBibtexToWorkspace, modelsState, paperAuthors, paperTitle, readerDoi, revealDisclosure, saveCitationKey, showOriginal, showParsed, startModelDownload
  };
}

export type PaperReaderView = ReturnType<typeof paperReaderView>;
