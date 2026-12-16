import {memo, useState} from 'react';
import {AnimatePresence, m} from 'motion/react';
import {getMotionTransition, getMotionVariants, type MotionDirection} from './motion';
import {useEffectiveReducedMotion} from './motion-preference';

/** Digits keep their place from the right; only changed glyphs move. */
export const AnimatedCount = memo(function AnimatedCount({value}: {value: number}): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  const [last, setLast] = useState({value, direction: 1 as MotionDirection});
  if (!Object.is(last.value, value)) setLast({value, direction: value < last.value ? -1 : 1});
  const formatted = value.toLocaleString('zh-CN');
  return <span dir="ltr" style={{fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap'}}>
    <span className="sr-only">{formatted}</span>
    <span aria-hidden="true" className="ui-count-visual">
      {[...formatted].map((glyph, index) => <span key={formatted.length - index - 1}
        data-count-place={formatted.length - index - 1}
        style={{display: 'inline-grid', position: 'relative', width: /\d/u.test(glyph) ? '1ch' : undefined}}>
        {reduced || !/\d/u.test(glyph) ? <span data-count-glyph={glyph}/> : <AnimatePresence initial={false} custom={last.direction}>
          <CountGlyph key={glyph} value={glyph} direction={last.direction}/>
        </AnimatePresence>}
      </span>)}
    </span>
  </span>;
});

function CountGlyph({value, direction}: {value: string; direction: MotionDirection}): React.JSX.Element {
  const variants = getMotionVariants('number', false, direction);
  return <m.span style={{gridArea: '1 / 1'}} variants={{...variants,
    exit: (next: MotionDirection) => ({opacity: 0, y: -4 * next, transition: getMotionTransition('number', false)})}}
    initial="initial" animate="animate" exit="exit" data-count-glyph={value}/>;
}
