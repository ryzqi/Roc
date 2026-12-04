import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export async function artifactPanelAuditPath(page) {
  return page.getByTestId('artifact-inspector-panel').evaluate(panel => {
    const frame = panel.parentElement.querySelector(':scope > .overlay-motion-frame');
    if (!frame || getComputedStyle(frame).boxShadow === 'none') throw new Error('Inspector shadow frame is missing');
    const parts = [];
    // Match clip-audit.js's actual painted element path, including its depth limit.
    for (let node = frame; node && node !== document.body && parts.length < 4; node = node.parentElement) {
      const classes = [...node.classList].slice(0, 3).join('.');
      parts.unshift(node.tagName.toLowerCase() + (node.id ? `#${node.id}` : classes ? `.${classes}` : ''));
    }
    return parts.join(' > ');
  });
}

export async function auditReviewInspector(page, artifacts, label) {
  await page.waitForFunction(() => {
    const panel = document.querySelector('[data-testid="artifact-inspector-panel"]');
    const frame = panel?.parentElement.querySelector(':scope > .overlay-motion-frame');
    // This audit measures the static drawer. A resize can settle a closing
    // picker to opacity zero before its presence lifetime releases the DOM.
    return !document.querySelector('.anchored-popover-position[data-state="close"]') &&
      panel && frame && [panel, frame].every(node =>
      getComputedStyle(node).opacity === '1' && getComputedStyle(node).transform === 'none' &&
      node.getAnimations().every(animation => animation.playState === 'finished'));
  });
  const source = readFileSync(join(process.cwd(), 'scripts/ui-audit/clip-audit.js'), 'utf8');
  const result = await page.evaluate(`(${source})({root:'body',viewport:true})`);
  writeFileSync(join(artifacts, `${label}-audit.json`), JSON.stringify(result, null, 2));
  await page.screenshot({path: join(artifacts, `${label}.png`)});
  assert.equal(result.cut, 0, JSON.stringify(result.issues));
}
