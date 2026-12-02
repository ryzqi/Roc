import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const {bindWindowHiddenBroadcast, getWindowHiddenState} = await importTypeScriptModule('src/main/window-shell.ts');

test('window visibility and focus broadcasts follow native window events', () => {
  const window = new EventEmitter();
  window.visible = true;
  window.minimized = false;
  window.focused = true;
  window.isVisible = () => window.visible;
  window.isMinimized = () => window.minimized;
  window.isFocused = () => window.focused;

  const snapshots = [];
  bindWindowHiddenBroadcast(window, snapshot => snapshots.push(snapshot));
  assert.deepEqual(snapshots, [{hidden: false, focused: true}]);

  window.focused = false;
  window.emit('blur');
  assert.deepEqual(snapshots.at(-1), {hidden: false, focused: false});

  window.focused = true;
  window.emit('focus');
  assert.deepEqual(snapshots.at(-1), {hidden: false, focused: true});

  window.minimized = true;
  window.emit('minimize');
  assert.deepEqual(snapshots.at(-1), {hidden: true, focused: true});
  assert.deepEqual(getWindowHiddenState(window), {hidden: true, focused: true});
});
