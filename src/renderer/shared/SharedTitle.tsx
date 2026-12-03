import {useMemo} from 'react';

const words = new Intl.Segmenter(undefined, {granularity: 'word'});

/** Inline runs keep native line breaking, text selection and the title's one
 * accessible string. Navigation can match a word across different line wraps. */
export function SharedTitle({children}: {children: string}): React.JSX.Element {
  const segments = useMemo(() => [...words.segment(children)], [children]);
  return <>{segments.map(({segment, index}) => /^\s+$/u.test(segment) ? segment :
    <span key={index} data-navigation-word={index}>{segment}</span>)}</>;
}
