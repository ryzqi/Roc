import type {LiteratureStore} from './use-literature-store';

import {type OpenLiteratureKnowledge} from './ResourceStatus';

/** Structured reading stays bound to the selected source and parse. Personal notes and
 * highlights are stored separately from immutable scientific evidence. */

export type PaperReaderProps = {
  literature: LiteratureStore;
  openInFilesView: (relativePath: string) => void;
  onClearFocus: () => void;
  onOpenKnowledge?: OpenLiteratureKnowledge;
  /** Deep link from a retrieval hit: the **parse** the hit came from (`document:<parseId>`). */
  focusParseId?: string | null;
  /** Deep link from a retrieval hit: the locator to scroll to. */
  focusLocator?: string | null;
  /** Exact retrieved text, preserved to distinguish blocks sharing a page locator. */
  focusText?: string | null;
  /** Changes for each explicit retrieval navigation, even to the same source. */
  focusRequestId?: number;
};
