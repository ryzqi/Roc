import { createHarnessProfile, registerHarnessProfile } from 'deepagents';

let registered = false;

// The framework's /conversation_history offload has no route in Roc's workspace backend.
export function ensureRocHarnessProfilesRegistered(): void {
  if (registered) {
    return;
  }
  const profile = createHarnessProfile({
    excludedMiddleware: ['SummarizationMiddleware'],
    excludedTools: ['execute']
  });
  registerHarnessProfile('anthropic', profile);
  registerHarnessProfile('openai', profile);
  registered = true;
}
