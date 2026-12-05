import type { WebReadRequest, WebReadResult } from '../../web-read-contract';
import type { SearchProviderId } from '../../../../shared/search';
import type { ProviderCredential } from './provider-contract';

export type ProviderReadResult = WebReadResult & {actualUsage?: number};
export interface ReadProvider {
  readonly id: SearchProviderId;
  readonly supportsAnonymous: boolean;
  estimateUsage(request: WebReadRequest): number;
  read(request: WebReadRequest, credential: ProviderCredential | null, signal: AbortSignal): Promise<ProviderReadResult>;
}
