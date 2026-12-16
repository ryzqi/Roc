export type MotionRect = {left: number; top: number; width: number; height: number};
type FramePaint = {background: string; shadow: string; borders: string[]; widths: number[]; radii: [number, number][]};
export type ListPart = {name: string; rowId: string; rect: MotionRect; row: MotionRect; fontSize: number; frame: boolean; wordGroup?: string; paint?: FramePaint; live?: HTMLElement; liveOpacity?: number};
type StyledElement = HTMLElement | SVGElement;
const control = 'button,a[href],summary,label,input,select,textarea,[tabindex],[contenteditable=true]';
const paint = ['background', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'box-shadow'] as const;

/** Capture paint, never a control's ancestor. The real label/button retains native
 * hit testing while its words, icon and background layer share stable identities. */
export function listParts(root: HTMLElement, selector: string, attribute: string | ((row: HTMLElement) => string), prefix: string, sameLayout: boolean) {
  const names = new Map<string, string>();
  const restore = new Map<StyledElement, () => void>();
  const frames = new Map<StyledElement, HTMLElement>();
  let nextName = 0;
  const name = (id: string): string => {
    let value = names.get(id);
    if (!value) {value = `${prefix}-${nextName++}`; names.set(id, value);}
    return value;
  };
  const change = (node: StyledElement, apply: () => void): void => {
    const properties = ['view-transition-name', 'position', 'opacity', ...paint, '--list-frame-name', '--list-frame-background',
      '--list-frame-border', '--list-frame-shadow', '--list-frame-radius', '--list-frame-inset'];
    const styles = properties.map(property => [property, node.style.getPropertyValue(property), node.style.getPropertyPriority(property)]);
    const frame = node.getAttribute('data-list-frame');
    apply();
    const changed = styles.map(([property, value, priority]) => ({property, value, priority,
      applied: node.style.getPropertyValue(property), appliedPriority: node.style.getPropertyPriority(property)}))
      .filter(item => item.value !== item.applied || item.priority !== item.appliedPriority);
    restore.set(node, () => {
      for (const {property, value, priority, applied, appliedPriority} of changed) {
        // A live React update owns any newer inline value. Only undo our paint.
        if (node.style.getPropertyValue(property) !== applied || node.style.getPropertyPriority(property) !== appliedPriority) continue;
        if (value) node.style.setProperty(property, value, priority); else node.style.removeProperty(property);
      }
      if (frame === null) node.removeAttribute('data-list-frame'); else node.setAttribute('data-list-frame', frame);
    });
  };
  const resetPaint = (): void => {for (const undo of restore.values()) undo(); restore.clear();};
  const reset = (): void => {resetPaint(); for (const frame of frames.values()) frame.remove(); frames.clear();};
  const read = (destination = false): Map<string, ListPart> => {
    // Old and new captures may use the same node; restore its real paint before
    // measuring the new layout, then apply the same capture identity again.
    reset();
    const result = new Map<string, ListPart>();
    const apply: (() => void)[] = [];
    // ROC-005: Snapshot the root's viewport origin and clipping edges for this capture; observer sizes cannot locate scrolled or transformed paint.
    const bounds = root.getBoundingClientRect();
    const rootStyle = getComputedStyle(root);
    // A scoped transition can retain the old root height during its update.
    // Only scrolling/clipping roots constrain visibility to that rectangle;
    // an overflow-visible strip may grow from zero height in this capture.
    const clipY = rootStyle.overflowY !== 'visible';
    const clipX = rootStyle.overflowX !== 'visible';
    const visible = (box: DOMRect): boolean => box.bottom > (clipY ? Math.max(0, bounds.top) : 0) &&
      box.top < (clipY ? Math.min(innerHeight, bounds.bottom) : innerHeight) &&
      box.right > (clipX ? Math.max(0, bounds.left) : 0) &&
      box.left < (clipX ? Math.min(innerWidth, bounds.right) : innerWidth);
    const relative = (r: DOMRect): MotionRect => ({left: r.left - bounds.left, top: r.top - bounds.top, width: r.width, height: r.height});
    const visibleRows = new Set<string>();
    const clips = new Map<HTMLElement, {x: boolean; y: boolean; rect: DOMRect} | null>();
    for (const row of root.querySelectorAll<HTMLElement>(selector)) {
      // ROC-005: Resolve visible rows and their viewport endpoints before capture writes; observer sizes do not describe current clipping or position.
      const rect = row.getBoundingClientRect(), id = typeof attribute === 'string' ? row.getAttribute(attribute) : attribute(row);
      if (id === null || visibleRows.has(id) || !rect.width || !rect.height || !visible(rect)) continue;
      visibleRows.add(id);
      const rowRect = relative(rect);
      const visit = (node: StyledElement, path: string): void => {
        // ROC-005: Sample each descendant's transformed viewport endpoint in the same capture pass, reusing the row rectangle already measured above.
        const box = node === row ? rect : node.getBoundingClientRect();
        // A disclosure can contain hundreds of mounted rows. Bound descendants,
        // not just the top-level row, to the visible capture area.
        if (!box.width || !box.height || !visible(box) || !node.checkVisibility({visibilityProperty: true, opacityProperty: true})) return;
        const style = getComputedStyle(node);
        const isControl = node.matches(control);
        const children = [...node.children].filter((child): child is StyledElement => !child.hasAttribute('data-list-paint') && (child instanceof HTMLElement || child instanceof SVGElement));
        const leaf = node instanceof SVGElement || node.matches('[data-navigation-word]') ||
          (sameLayout && node.hasAttribute('data-motion-group')) || children.length === 0 ||
          [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && !!child.textContent?.trim());
        const key = `${id}/${path}`;
        const add = (frame: boolean): string => {
          const partId = `${key}/${frame ? 'frame' : 'content'}`, partName = name(partId);
          result.set(partId, {name: partName, rowId: id, rect: relative(box), row: rowRect, fontSize: parseFloat(style.fontSize), frame,
            wordGroup: node.hasAttribute('data-navigation-word') ? `${id}/${path.slice(0, path.lastIndexOf('/'))}` : undefined});
          return partName;
        };
        if (node instanceof HTMLElement && isControl && !node.matches('label') && leaf) {
          // Native input paint and bare summary/button text cannot be split into
          // children. Capture their old pixels only. At the destination the real
          // control is unnamed and transparent, so native hit testing, selection,
          // focus and trusted clicks remain available throughout the flight.
          const partName = add(false);
          result.get(`${key}/content`)!.live = node;
          result.get(`${key}/content`)!.liveOpacity = parseFloat(style.opacity);
          apply.push(() => change(node, () => {
            if (destination) node.style.setProperty('opacity', '0');
            else node.style.viewTransitionName = partName;
          }));
          return;
        }
        if ((!isControl && leaf && !node.querySelector(control)) || (node.matches('input[type=checkbox]') && node.closest('label'))) {
          // Fragmented inline text cannot be captured. SharedTitle uses complete
          // word runs; its line clamp remains owned by the real parent.
          if (node.getClientRects().length !== 1) return;
          for (let parent = node.parentElement; parent && parent !== root; parent = parent.parentElement) {
            let clip = clips.get(parent);
            if (clip === undefined) {
              const style = getComputedStyle(parent);
              const x = style.overflowX !== 'visible', y = style.overflowY !== 'visible';
              // ROC-005: Read transformed ancestor edges just once per capture, before writing any paint.
              clip = x || y ? {x, y, rect: parent.getBoundingClientRect()} : null;
              clips.set(parent, clip);
            }
            if (clip && ((clip.x && (box.left < clip.rect.left - .5 || box.right > clip.rect.right + .5)) ||
              (clip.y && (box.top < clip.rect.top - .5 || box.bottom > clip.rect.bottom + .5)))) return;
          }
          const partName = add(false);
          apply.push(() => change(node, () => {node.style.viewTransitionName = partName;})); return;
        }
        if (node instanceof HTMLElement && (style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none' ||
          style.boxShadow !== 'none' || ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0))) {
          // A frame is paint on the same element, not a duplicate interactive row.
          const frameName = add(true);
          const radius = (value: string): [number, number] => {
            const [x, y = x] = value.split(' ');
            const pixels = (v: string, size: number): number => parseFloat(v) * (v.endsWith('%') ? size / 100 : 1);
            return [pixels(x, box.width), pixels(y, box.height)];
          };
          result.get(`${key}/frame`)!.paint = {
            background: style.background, shadow: style.boxShadow,
            borders: [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft],
            widths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(parseFloat),
            radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(radius)
          };
          const frameStyle = {position: style.position, background: style.background, border: style.border,
            shadow: style.boxShadow, radius: style.borderRadius,
            inset: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(v => `${-parseFloat(v)}px`).join(' ')};
          apply.push(() => change(node, () => {
          if (frameStyle.position === 'static') node.style.position = 'relative';
          let frame = frames.get(node);
          if (!frame) {frame = document.createElement('span'); frame.dataset.listPaint = ''; frame.setAttribute('aria-hidden', 'true'); node.prepend(frame); frames.set(node, frame);}
          frame.style.viewTransitionName = frameName;
          node.style.setProperty('--list-frame-name', frameName);
          node.style.setProperty('--list-frame-background', frameStyle.background);
          node.style.setProperty('--list-frame-border', frameStyle.border);
          node.style.setProperty('--list-frame-shadow', frameStyle.shadow);
          node.style.setProperty('--list-frame-radius', frameStyle.radius);
          node.style.setProperty('--list-frame-inset', frameStyle.inset);
          node.dataset.listFrame = '';
          node.style.setProperty('background', 'transparent', 'important');
          for (const property of paint.slice(1, 5)) node.style.setProperty(property, 'transparent', 'important');
          node.style.setProperty('box-shadow', 'none', 'important');
          }));
        }
        const counts = new Map<string, number>();
        for (const child of children) {
          const childKey = child.getAttribute('data-motion-part') ?? child.getAttribute('data-testid') ??
            (child.hasAttribute('data-navigation-word') ? `word-${child.getAttribute('data-navigation-word')}` : child.tagName);
          const count = counts.get(childKey) ?? 0; counts.set(childKey, count + 1);
          visit(child, `${path}/${childKey}:${count}`);
        }
      };
      visit(row, 'row');
      if (visibleRows.size >= 80) break;
    }
    for (const change of apply) change();
    return result;
  };
  return {read, reset};
}
