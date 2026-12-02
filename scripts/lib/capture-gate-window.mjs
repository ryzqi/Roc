import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

/** Capture the live Electron window at the display's backing scale in both native appearances. */
export async function captureGateWindow(app, page, directory, name, target, appearances = ['light', 'dark']) {
  await target.waitFor({state: 'visible'});
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-content-handoff'));
  const previous = await app.evaluate(({nativeTheme}) => nativeTheme.themeSource);
  const window = await app.browserWindow(page);
  const throttled = await window.evaluate(browserWindow => browserWindow.webContents.getBackgroundThrottling());
  try {
    await window.evaluate(browserWindow => browserWindow.webContents.setBackgroundThrottling(false));
    for (const appearance of appearances) {
      await app.evaluate(({nativeTheme}, value) => { nativeTheme.themeSource = value; }, appearance);
      await page.waitForFunction(value => document.documentElement.dataset.theme === value, appearance);
      const transitionTime = await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(resolve));
        const transitions = document.getAnimations().map(animation => {
          const endTime = animation.effect?.getComputedTiming().endTime;
          return animation.playState === 'running' && typeof endTime === 'number' && endTime <= 1000
            ? endTime - Number(animation.currentTime) : 0;
        });
        return Math.max(160, ...transitions);
      });
      // A captured window may lose foreground status. A paused animation's finished
      // promise never settles until the next activation; the native compositor can still paint.
      await delay(transitionTime + 32);
      const image = await window.evaluate(async browserWindow => {
        const bitmap = await browserWindow.capturePage(undefined, {stayHidden: true, stayAwake: true});
        const scaleFactor = Math.max(...bitmap.getScaleFactors());
        return bitmap.toPNG({scaleFactor}).toString('base64');
      });
      await writeFile(join(directory, name + '-' + appearance + '.png'), Buffer.from(image, 'base64'));
    }
  } finally {
    await window.evaluate((browserWindow, value) => browserWindow.webContents.setBackgroundThrottling(value), throttled);
    await app.evaluate(({nativeTheme}, value) => { nativeTheme.themeSource = value; }, previous);
    await window.dispose();
  }
}
