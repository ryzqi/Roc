import { randomUUID } from 'node:crypto';
import type { App, BrowserWindow } from 'electron';
import type { z } from 'zod';
import { ipcChannels } from '../shared/ipc';
import type { windowLeaveReplySchema, windowLeaveSchema } from '../shared/schemas/ipc-core';
import { sendToWindow } from './window-messaging';

export type WindowLeaveReply = z.infer<typeof windowLeaveReplySchema>;
type Action = z.infer<typeof windowLeaveSchema>['action'];
type Request = {
  id: string;
  action: Action;
  windows: BrowserWindow[];
  step: 'prepare' | 'verify';
  index: number;
};

/** Only the main process knows whether a close belongs to an application quit. */
export class WindowLeaveCoordinator {
  private readonly ready = new Set<BrowserWindow>();
  private readonly pending = new Map<BrowserWindow, Request>();
  private readonly closing = new Set<BrowserWindow>();
  private quitting = false;

  constructor(private readonly app: App) {
    app.on('before-quit', event => {
      if (this.quitting || !this.ready.size) return;
      event.preventDefault();
      this.start('quit', [...this.ready]);
    });
  }

  bind(window: BrowserWindow): void {
    const reset = (): void => {
      this.ready.delete(window);
      this.closing.delete(window);
      const request = this.pending.get(window);
      if (request) this.finish(request, false);
    };
    window.once('closed', reset);
    window.webContents.on('render-process-gone', reset);
    window.webContents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) reset();
    });
    window.on('close', event => {
      if (this.closing.delete(window) || !this.ready.has(window)) return;
      event.preventDefault();
      this.start('close', [window]);
    });
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.meta || input.alt || input.control || input.shift || input.isComposing) return;
      const key = input.key.toLowerCase();
      if (!this.ready.has(window) || !['r', 'w', 'q'].includes(key)) return;
      event.preventDefault();
      if (input.isAutoRepeat) return;
      if (key === 'q') this.app.quit();
      else this.start(key === 'r' ? 'reload' : 'close', [window]);
    });
  }

  private start(action: Action, windows: BrowserWindow[]): void {
    const previous = new Set(windows.map(window => this.pending.get(window)));
    for (const request of previous) {
      if (!request) continue;
      if (request.action === action) return;
      this.finish(request, false);
    }
    const request: Request = {id: randomUUID(), action, windows, step: 'prepare', index: 0};
    for (const window of windows) this.pending.set(window, request);
    this.ask(request);
  }

  private ask(request: Request): void {
    const {windows, index, id, action, step} = request;
    const window = windows[index];
    if (!this.ready.has(window) || !sendToWindow(window, ipcChannels.windowLeave, {id, action, step})) {
      this.finish(request, false);
    }
  }

  reply(window: BrowserWindow, reply: WindowLeaveReply): boolean {
    if (window.isDestroyed()) return false;
    if (reply.step === 'ready') {
      this.ready.add(window);
      return true;
    }
    const request = this.pending.get(window);
    if (!request || request.id !== reply.id || request.windows[request.index] !== window || request.step !== reply.step) return false;
    if (!reply.allowed) this.finish(request, false);
    else if (++request.index < request.windows.length) this.ask(request);
    else if (request.step === 'prepare') {
      // The first window could have changed while the last one was answering.
      request.index = 0;
      request.step = 'verify';
      this.ask(request);
    } else this.finish(request, request.action !== 'quit' || this.ready.size === request.windows.length);
    return true;
  }

  private finish({id, action, windows}: Request, accepted: boolean): void {
    for (const window of windows) {
      this.pending.delete(window);
      if (!accepted) sendToWindow(window, ipcChannels.windowLeave, {id, action, step: 'cancel'});
    }
    if (!accepted) return;
    if (action === 'reload') {windows[0].webContents.reload(); return;}
    for (const window of windows) this.closing.add(window);
    try {
      this.quitting = action === 'quit';
      if (this.quitting) this.app.quit();
      else windows[0].close();
    } finally {
      this.quitting = false;
      for (const window of windows) this.closing.delete(window);
    }
  }
}
