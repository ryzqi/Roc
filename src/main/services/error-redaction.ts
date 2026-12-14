/** Shared text redaction for IPC errors, execution failures, and local logs. */
export function redactErrorText(value: string): string {
  return value
    .replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gu, '[REDACTED]')
    .replace(/(\b(?:proxy-)?authorization\s*[:=]\s*)(?:Basic|Bearer)\s+[A-Za-z0-9._~+/=-]+/giu, '$1[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]+)/giu, (match, scheme: string, credentials: string) =>
      scheme.toLowerCase() === 'bearer' || isBasicCredential(credentials) ? '[REDACTED]' : match)
    // Underscores separate credentials; preceding letters/digits preserve words such as task-specific.
    .replace(/(?<![A-Za-z0-9])(?:sk-|nvapi-|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]+/giu, '[REDACTED]')
    .replace(/(\w+:\/\/)[^\s/@]+:[^\s/@]+@/gu, '$1[REDACTED]@')
    .replace(/(["']?\b(?:[\w-]*(?:api[_-]?key|private[_-]?key|password|secret|credential|token)|authorization|(?:set[_-]?)?cookie)["']?\s*[:=]\s*)(?:\[REDACTED\]|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s,;}\]]+)/giu, '$1[REDACTED]');
}

function isBasicCredential(value: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return false;
  const decoded = Buffer.from(value, 'base64');
  return decoded.includes(0x3a) && decoded.toString('base64').replace(/=+$/u, '') === value.replace(/=+$/u, '');
}
