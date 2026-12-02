import type {IconComponent, IconProps} from 'reicon-react/createIcon';

type Props = Pick<IconProps, 'className' | 'style' | 'aria-label'> & {glyph: IconComponent};

/** Reicon's 24-unit artwork renders at 18px. Two viewBox units give a 1.5px physical CSS stroke. */
export function DesktopIcon({glyph: Glyph, ...props}: Props): React.JSX.Element {
  return <Glyph size={24} strokeWidth={2} weight="Outline" focusable="false"
    aria-hidden={props['aria-label'] === undefined} {...props}/>;
}
