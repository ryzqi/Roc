import type {ComposerController} from './use-composer-controller';
import {SelectionIndicator} from '../shared/SelectionIndicator';

type Props = Pick<ComposerController, 'applyCompletion' | 'selectedSuggestionIndex' | 'selectionId' | 'suggestionItems' | 'suggestionsRef'>;

export function ComposerSlashMenu({
    applyCompletion, selectedSuggestionIndex, selectionId, suggestionItems, suggestionsRef,
}: Props): React.JSX.Element {
  return (<>      {suggestionItems.length === 0 ? null : (
        <ul
          ref={suggestionsRef}
          id="assistant-composer-suggestions"
          role="listbox"
          aria-label="可用技能"
          className="mb-2 flex max-h-[min(160px,20dvh)] flex-col overflow-y-auto overscroll-contain rounded-card border-[0.5px] border-line-default bg-surface-raised py-1"
          data-testid="assistant-composer-suggestions"
        >
          {suggestionItems.map((skill, index) => (
            <li key={skill.id}>
              <button
                id={`assistant-skill-option-${index}`}
                type="button"
                role="option"
                tabIndex={-1}
                onPointerDown={(event) => event.preventDefault()}
                aria-selected={index === selectedSuggestionIndex}
                onClick={() => applyCompletion(`/${skill.id}`)}
                data-testid={`assistant-skill-suggestion-${skill.id}`}
                className={
                  ['ui-press', index === selectedSuggestionIndex
                    ? 'relative isolate flex w-full items-center gap-2 px-2 py-1 text-left'
                    : 'relative isolate flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]'].join(' ')
                }
              >
                {index === selectedSuggestionIndex ? <SelectionIndicator layoutId={selectionId} testId="assistant-suggestion-selection" className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}
                <span className="min-w-0 truncate font-mono text-[length:var(--font-meta-size)]" dir="ltr">/{skill.id}</span>
                <span className="min-w-0 flex-1 truncate text-ink-muted text-[length:var(--font-micro-size)]">{skill.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}</>);
}
