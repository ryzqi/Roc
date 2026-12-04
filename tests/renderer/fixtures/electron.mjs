import {_electron as electron} from '@playwright/test';
import {disabledBlinkFeatures} from '../../../src/main/chromium-runtime-flags.ts';

export {expect, chromium} from '@playwright/test';

// Fixture mains bypass app startup. Use the same native capture lifecycle so
// component tests exercise the Chromium configuration shipped by Roc.
export const _electron = {
  launch(options = {}) {
    const args = options.args ?? [];
    const prefix = '--disable-blink-features=';
    const disabled = new Set(disabledBlinkFeatures);
    for (const arg of args) {
      if (arg.startsWith(prefix)) for (const feature of arg.slice(prefix.length).split(',')) disabled.add(feature);
    }
    return electron.launch({...options, args: [
      ...args.filter(arg => !arg.startsWith(prefix)), `${prefix}${[...disabled].join(',')}`
    ]});
  }
};
