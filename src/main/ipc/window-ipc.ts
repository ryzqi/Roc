import { Menu, type BrowserWindow } from 'electron';
import type { z } from 'zod';
import type { windowContextMenuSchema } from '../../shared/schemas/ipc-core';
import { ipcChannels } from '../../shared/ipc';
import { wrapIpc } from '../services/errors';
import { getWindowBounds, getWindowState } from '../window-shell';
import type { TimedHandle } from './ipc-common';
import type { WindowLeaveReply } from '../window-leave';
import type { AppWindowControls } from './register-ipc';

export function registerWindowIpc(
  timedHandle: TimedHandle,
  mainWindow: BrowserWindow,
  controls: Pick<AppWindowControls, 'closeMainWindow' | 'replyToLeave'>
): void {
  timedHandle(ipcChannels.windowLeaveReply, (_event, reply: WindowLeaveReply) => wrapIpc(() => controls.replyToLeave(reply)));
  timedHandle(ipcChannels.windowShowContextMenu, (_event, input: z.infer<typeof windowContextMenuSchema>) =>
    wrapIpc(() => new Promise<string | null>(resolve => {
      const zoom = mainWindow.webContents.getZoomFactor();
      const menu = Menu.buildFromTemplate(input.items.map(item => ({
        label: item.label, enabled: item.enabled !== false, click: () => resolve(item.id)
      })));
      menu.popup({
        window: mainWindow,
        ...(input.x === undefined || input.y === undefined ? {} : {x: Math.round(input.x * zoom), y: Math.round(input.y * zoom)}),
        // AppKit dismisses first and then dispatches the selected item's click.
        callback: () => setImmediate(() => resolve(null))
      });
    }))
  );
  timedHandle(ipcChannels.windowGetState, () => wrapIpc(() => getWindowState(mainWindow)));
  timedHandle(ipcChannels.windowGetBounds, () => wrapIpc(() => getWindowBounds(mainWindow)));
  timedHandle(ipcChannels.windowMinimize, () =>
    wrapIpc(() => {
      mainWindow.minimize();
      return getWindowState(mainWindow);
    })
  );
  timedHandle(ipcChannels.windowToggleMaximize, () =>
    wrapIpc(() => {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
      return getWindowState(mainWindow);
    })
  );
  timedHandle(ipcChannels.windowClose, () =>
    wrapIpc(() => {
      controls.closeMainWindow();
      return { closed: true as const };
    })
  );
}
