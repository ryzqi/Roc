/** One input clock for visual timing; it never consumes or delays an input event. */
export type MotionInput = 'keyboard' | 'pointer';
let input: MotionInput = 'pointer';
let installed = false;

function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const set = (next: MotionInput): void => {
    if (next === input) return;
    input = next;
    document.documentElement.style.setProperty('--motion-input-factor', next === 'keyboard' ? '.8' : '1');
  };
  document.addEventListener('pointerdown', () => set('pointer'), {capture: true, passive: true});
  document.addEventListener('pointermove', () => set('pointer'), {capture: true, passive: true});
  document.addEventListener('keydown', event => {
    if (!event.isComposing && !['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) set('keyboard');
  }, {capture: true, passive: true});
}

export function getMotionInput(): MotionInput { install(); return input; }
export function motionMilliseconds(seconds: number): number {
  return Math.round(seconds * 1000 * (getMotionInput() === 'keyboard' ? .8 : 1));
}
install();
