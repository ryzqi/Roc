import {AnimatePresence, m} from 'motion/react';
import {getMotionTransition, getMotionVariants} from './motion';
import {useEffectiveReducedMotion} from './motion-preference';

/** Digits keep their place from the right; only changed glyphs move. */
export function AnimatedCount({value}: {value: number}): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  const formatted = value.toLocaleString('zh-CN');
  return <span style={{fontVariantNumeric: 'tabular-nums'}}>
    <span className="sr-only">{formatted}</span>
    <span aria-hidden="true">
      {[...formatted].map((glyph, index) => <span key={formatted.length - index - 1}
        data-count-place={formatted.length - index - 1}
        style={{display: 'inline-grid', position: 'relative', width: /\d/u.test(glyph) ? '1ch' : undefined}}>
        {reduced || !/\d/u.test(glyph) ? <span>{glyph}</span> : <AnimatePresence initial={false}>
          <CountGlyph key={glyph} value={glyph}/>
        </AnimatePresence>}
      </span>)}
    </span>
  </span>;
}

function CountGlyph({value}: {value: string}): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  const variants = getMotionVariants('number', reduced, 1);
  return <m.span style={{gridArea: '1 / 1'}} variants={{...variants,
    exit: {opacity: 0, y: reduced ? 0 : -4, transition: getMotionTransition('number', reduced)}}}
    transformTemplate={reduced ? () => 'none' : undefined}
    initial="initial" animate="animate" exit="exit">{value}</m.span>;
}
