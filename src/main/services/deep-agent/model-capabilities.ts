import type { BaseChatModel } from '@langchain/core/language_models/chat_models';

// Compatible gateways may report the same SDK name without supporting server tools.
const serverSearch = {
  ChatAnthropic: {endpoint: 'https://api.anthropic.com', family: /^claude-(?:(?:sonnet|opus)-4|haiku-4-5)(?:-|$)/u},
  ChatOpenAI: {endpoint: 'https://api.openai.com/v1', family: /^gpt-5\.[4-9](?:-\d{4}-\d{2}-\d{2})?$/u}
};

export function supportsNativeDiscovery(model?: BaseChatModel): boolean {
  if (!model || typeof model.getName !== 'function' || !('model' in model) || typeof model.model !== 'string') return false;
  const name = model.getName();
  if (name !== 'ChatAnthropic' && name !== 'ChatOpenAI') return false;
  const config = 'clientConfig' in model ? model.clientConfig : undefined;
  const url = name === 'ChatAnthropic'
    ? ('apiUrl' in model ? model.apiUrl : undefined)
    : (config && typeof config === 'object' && 'baseURL' in config ? config.baseURL : undefined);
  const {endpoint, family} = serverSearch[name];
  return (url === endpoint || url === endpoint + '/') && family.test(model.model);
}
