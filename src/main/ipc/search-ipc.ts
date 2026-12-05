import type { z } from 'zod';
import { ipcChannels } from '../../shared/ipc';
import type * as contract from '../../shared/search';
import type { SearchPlatform } from '../services/search';
import { getProviderOfficialLink } from '../services/search/catalog/provider-key-links';
import { wrapIpc } from '../services/errors';
import type { TimedHandle } from './ipc-common';

/** The browser receives public metadata only; callers can select catalog links, never supply URLs. */
export function registerSearchIpc(handle: TimedHandle, platform: SearchPlatform,
  openExternal: (url: string) => Promise<unknown>): void {
  handle(ipcChannels.searchSettingsGet, () => wrapIpc(() => platform.credentials.snapshot()));
  handle(ipcChannels.searchSettingsSave, (_event, request: contract.SearchSettingsSaveRequest) =>
    wrapIpc(() => platform.saveSettings(request)));
  handle(ipcChannels.searchCredentialsAdd, (_event, request: z.infer<typeof contract.searchCredentialAddRequestSchema>) =>
    wrapIpc(() => platform.credentials.add(request)));
  handle(ipcChannels.searchCredentialsRemove, (_event, request: z.infer<typeof contract.searchCredentialRequestSchema>) =>
    wrapIpc(() => platform.credentials.remove(request)));
  handle(ipcChannels.searchCredentialsEnable, (_event, request: z.infer<typeof contract.searchCredentialEnableRequestSchema>) =>
    wrapIpc(() => platform.credentials.enable(request)));
  handle(ipcChannels.searchCredentialsRename, (_event, request: z.infer<typeof contract.searchCredentialRenameRequestSchema>) =>
    wrapIpc(() => platform.credentials.rename(request)));
  handle(ipcChannels.searchCredentialsPrioritize, (_event, request: z.infer<typeof contract.searchCredentialPriorityRequestSchema>) =>
    wrapIpc(() => platform.credentials.prioritize(request)));
  handle(ipcChannels.searchCredentialsTest, (_event, request: z.infer<typeof contract.searchCredentialRequestSchema>) =>
    wrapIpc(() => platform.test(request.providerId, request.credentialId)));
  handle(ipcChannels.searchProvidersTest, (_event, request: z.infer<typeof contract.searchProviderRequestSchema>) =>
    wrapIpc(() => platform.test(request.providerId, null)));
  handle(ipcChannels.searchProvidersRecover, (_event, request: z.infer<typeof contract.searchProviderRecoverRequestSchema>) =>
    wrapIpc(() => platform.recover(request.providerId, request.credentialId)));
  handle(ipcChannels.searchMetricsGet, () => wrapIpc(() => platform.metrics()));
  handle(ipcChannels.searchStatusGet, () => wrapIpc(() => platform.status()));
  handle(ipcChannels.searchUsageGet, () => wrapIpc(() => platform.usage()));
  handle(ipcChannels.searchKeyPageOpen, (_event, request: z.infer<typeof contract.searchProviderLinkRequestSchema>) =>
    wrapIpc(async () => {
      await openExternal(getProviderOfficialLink(request.providerId, request.kind));
      return {opened: true as const};
    }));
}
