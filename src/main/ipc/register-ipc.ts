import {registerRadarBrowserIpc} from './radar-browser-ipc';
import { randomUUID } from 'node:crypto';
import { type BrowserWindow, ipcMain, shell } from 'electron';

import { ipcChannels } from '../../shared/ipc';
import type { MenuPage } from '../../shared/surfaces';
import type {
  AppSettings,
  HostIntegrationStatus,
  McpServerSnapshot,
  SkillSnapshot,
  TaskUpdateEvent,
  Workspace
} from '../../shared/types';
import type { MainKernelBootstrap } from '../main-kernel-bootstrap';
import type { WindowLeaveReply } from '../window-leave';
import { RocDomainError, wrapIpc } from '../services/errors';
import { createIpcSenderValidator } from './ipc-sender';
import { registerFilesDialogIpc } from './files-ipc';
import { withLogContext, type LogCorrelation } from '../services/log-record';
import { executeIpcRequest, readIpcRunCorrelation, type IpcMainHandler } from './ipc-common';
import { registerPluginCapabilityIpc } from './plugin-capability-adapter';
import { registerSettingsIpc } from './settings-ipc';
import { registerSearchIpc } from './search-ipc';
import { confirmShellRequestWithDialog, registerShellConfirmIpc } from './shell-ipc';
import { registerWindowIpc } from './window-ipc';
import { registerWorkspaceDialogIpc } from './workspace-ipc';

export type AppWindowControls = {
  openMainPage: (page: MenuPage) => void;
  closeMainWindow: () => void;
  replyToLeave: (reply: WindowLeaveReply) => boolean;
  syncHostSettings: (settings: AppSettings) => void;
  getHostIntegrationStatus: () => HostIntegrationStatus;
  broadcastTaskUpdated: (event?: TaskUpdateEvent) => void;
};

const slowIpcThresholdMs = 50;

export function registerIpc(
  kernel: MainKernelBootstrap,
  mainWindow: BrowserWindow,
  controls: AppWindowControls,
  rendererUrl: string
): void {
  const windowChannels: string[] = [];
  mainWindow.once('closed', () => {
    for (const channel of windowChannels) ipcMain.removeHandler(channel);
  });
  const isTrustedSender = createIpcSenderValidator(mainWindow, rendererUrl);
  function timedHandle(channel: string, handler: IpcMainHandler): void {
    windowChannels.push(channel);
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const requestId = randomUUID();
      return withLogContext({ requestId, traceId: requestId }, async () => {
        // Check before parsing input or running any handler.
        if (!isTrustedSender(event)) {
          return await wrapIpc(() => {
            throw new RocDomainError({
              code: 'ipc_sender_forbidden', message: '此页面无权调用应用接口。',
              category: 'permission', retryable: false
            });
          });
        }
        const startedAtMs = performance.now();
        let correlation: LogCorrelation = {};
        const result = await executeIpcRequest(channel, event, args, handler, parsed => { correlation = parsed; });
        const durationMs = performance.now() - startedAtMs;
        if (result.ok) correlation = { ...correlation, ...readIpcRunCorrelation(channel, result.data, 'response') };
        const metadata = { channel, requestId, ok: result.ok, ...correlation };
        kernel.performanceObserverService.record({
          phase: 'ipc_call',
          label: channel,
          startedAtMs,
          durationMs,
          ...kernel.performanceObserverService.sampleIpcResponse(result),
          metadata
        });
        if (!result.ok || durationMs > slowIpcThresholdMs) {
          kernel.logService.warn(result.ok ? 'Slow IPC request.' : 'IPC request failed.', {
            ...correlation, service: 'ipc', eventName: result.ok ? 'ipc.request.slow' : 'ipc.request.failed',
            durationMs, metadata: { channel, ok: result.ok, errorCode: result.ok ? undefined : result.error.code }
          });
        } else if (correlation.runId !== undefined &&
          (channel === ipcChannels.chatStartRun || channel === ipcChannels.chatResumeRun)) {
          kernel.logService.debug('IPC request dispatched an Agent run.', {
            ...correlation, service: 'ipc', eventName: 'ipc.request.dispatched', durationMs, metadata: { channel }
          });
        }
        return result;
      });
    });
  }

  let rendererReportWindow = 0;
  let rendererReportCount = 0;
  timedHandle(ipcChannels.appReportRendererError, (_event, metadata) => {
    const now = performance.now();
    if (now - rendererReportWindow >= 60_000) {
      rendererReportWindow = now;
      rendererReportCount = 0;
    }
    if (rendererReportCount >= 10) return { ok: true, data: { accepted: false } };
    rendererReportCount += 1;
    kernel.logService.append({ level: 'error', eventName: 'renderer.exception', source: 'renderer',
      service: 'renderer', message: 'Renderer reported an exception.', metadata: metadata as Record<string, unknown> });
    return { ok: true, data: { accepted: true } };
  });
  registerPluginCapabilityIpc(timedHandle, kernel);
  registerSearchIpc(timedHandle, kernel.searchPlatform, url => shell.openExternal(url));
  registerAppNavigationIpc(timedHandle, controls);
  registerWindowIpc(timedHandle, mainWindow, controls);
  registerRadarBrowserIpc(timedHandle, mainWindow);
  registerShellConfirmIpc(timedHandle, mainWindow, kernel.logService);
  registerSettingsIpc(
    timedHandle,
    kernel.configService,
    kernel.secretService,
    kernel.providerRuntimeService,
    {
      listMcpServers: () => kernel.invokeCapability<{}, McpServerSnapshot[]>('mcp.listServers', {}),
      listSkills: () => kernel.invokeCapability<{}, SkillSnapshot[]>('skills.list', {}),
      syncSettingsSnapshot: (request) => {
        kernel.syncSettingsSnapshot(request);
      }
    },
    controls,
    {
      hookConfigService: kernel.hookConfigService,
      hookTrustService: kernel.hookTrustService
    },
    {selfConfigService: kernel.selfConfigService, confirm: request => confirmShellRequestWithDialog(request, mainWindow, kernel.logService)}
  );
  registerWorkspaceDialogIpc(timedHandle, mainWindow, {
    selectWorkspace: (path) => kernel.invokeCapability('workspace.select', { path })
  });
  registerFilesDialogIpc(timedHandle, mainWindow, {
    getCurrentWorkspace: () => kernel.invokeCapability<{}, Workspace | null>('workspace.getCurrent', {})
  });
}

function registerAppNavigationIpc(timedHandle: (channel: string, handler: IpcMainHandler) => void, controls: AppWindowControls): void {
  timedHandle(ipcChannels.appOpenSettings, () =>
    wrapIpc(() => {
      controls.openMainPage('settings');
      return { opened: true as const };
    })
  );
  timedHandle(ipcChannels.appOpenMainPage, (_event, page: MenuPage) =>
    wrapIpc(() => {
      controls.openMainPage(page);
      return { opened: true as const, page };
    })
  );
}
