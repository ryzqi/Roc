import type {LiteratureImportActions} from './use-literature-import-actions';
import type {ResearchBibliographyFormat, ResearchLiterature} from '../../shared/types';
import type {ImportTabRequest} from './hub-route';
import type {LiteratureImportOutcome} from './use-literature-store';
import type {RocClient} from '../shared/roc-client';

/**
 * Four entry choices disclose six existing import paths. Drafts stay in this
 * dialog when switching methods; Zotero checkpoint edits retain their own guard.
 * New documents resolve metadata by default; explicit overrides stay local until used.
 * Success reports metadata or document receipt, never inferred indexing progress.
 */
export type ImportDialogProps = {
  client: RocClient;
  projectId: string | null;
  onZoteroImported: () => void;
  open: boolean;
  /** Live project permission; changes preserve the current import draft. */
  writable?: boolean;
  /** Which tab to show first; defaults to 文档. */
  initialTab?: ImportTabRequest;
  onClose: () => void;
  /** Present when the user has a library item selected (enables "attach to it"). */
  selectedItem: { id: string; title: string } | null;
  canAttachToSelection: boolean;
  importDoi: (doi: string) => Promise<LiteratureImportOutcome>;
  importBibliographyFile: (sourcePath: string, format: ResearchBibliographyFormat) => Promise<LiteratureImportOutcome>;
  importRecord: (record: ResearchLiterature, citationKey: string) => Promise<LiteratureImportOutcome>;
  pickFile: () => Promise<string | null>;
  pickFiles: () => Promise<string[]>;
  searchLiterature: LiteratureImportActions['searchLiterature'];
  libraryIds?: string[];
  onOpenItem?: (itemId: string) => void;
  addCandidate: LiteratureImportActions['addCandidate'];
  addDocumentToNewItem: (input: {
    sourcePath: string;
    title: string;
    citationKey: string;
    metadataMode?: 'automatic' | 'provided';
  }) => Promise<LiteratureImportOutcome>;
  addDocumentToItem: (input: { sourcePath: string; libraryItemId: string }) => Promise<LiteratureImportOutcome>;
};
