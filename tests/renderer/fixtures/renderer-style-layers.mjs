import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

/** Fixtures load emitted chunks directly. Register the cascade in the same order as the app. */
export function rendererStyleLayers() {
  const document = readFileSync(resolve('dist/renderer/index.html'), 'utf8');
  const layers = document.match(/<style id="roc-style-layers">[\s\S]*?<\/style>/u)?.[0];
  if (!layers) throw new Error('Build the renderer before testing: CSS layer prelude is missing.');
  return layers;
}
