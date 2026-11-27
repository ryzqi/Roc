import type {ProviderConfig} from '../../shared/types';

/** Recognize supported services; an unknown endpoint must keep the user's protocol. */
export function inferProviderType(endpoint: string, secret = ''): ProviderConfig['type'] | null {
  try {
    const url = new URL(endpoint.includes('://') ? endpoint : `https://${endpoint}`);
    if (url.hostname === 'api.openai.com') return 'openai_compatible';
    if (url.hostname === 'api.anthropic.com') return 'anthropic_compatible';
    if (url.hostname === 'openrouter.ai') return 'openrouter';
    if (['integrate.api.nvidia.com', 'ai.api.nvidia.com'].includes(url.hostname)) return 'nvidia';
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.port === '11434') return 'ollama';
  } catch { /* An incomplete URL is still editable. */ }
  if (secret.trim().startsWith('sk-ant-')) return 'anthropic_compatible';
  if (secret.trim().startsWith('sk-or-v1-')) return 'openrouter';
  return null;
}
