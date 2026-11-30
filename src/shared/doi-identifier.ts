/** Normalize a DOI identifier from plain text, a doi: prefix, or an official DOI URL. */
export function normalizeDoiIdentifier(input: string): string | null {
  let value = input.trim();
  if (value.length === 0 || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  value = value.replace(/^doi:\s*/iu, '');
  if (/^https?:\/\//iu.test(value)) {
    try {
      const url = new URL(value);
      if (!['doi.org', 'dx.doi.org', 'www.doi.org'].includes(url.hostname.toLowerCase()) ||
          url.username || url.password || url.search || url.hash) return null;
      value = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return null;
    }
  }
  if (!/^10\.\d{4,9}\/[^\s]+$/iu.test(value) || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  return value.toLowerCase();
}
