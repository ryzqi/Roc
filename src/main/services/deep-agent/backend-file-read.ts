import { normalizeReadPagination, type ReadRawResult, type ReadResult } from 'deepagents';

export const DEFAULT_BACKEND_READ_LINES = 500;
export const MAX_BACKEND_READ_LINES = 1_000;
const MAX_BACKEND_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_BACKEND_PAGE_BYTES = 128 * 1024;

export function readBackendSlice(raw: ReadRawResult, offset = 0, limit = DEFAULT_BACKEND_READ_LINES): ReadResult {
  if (raw.error !== undefined) return { error: raw.error };
  const data = raw.data;
  if (data === undefined || !('mimeType' in data) || Array.isArray(data.content)) return { error: 'backend_file_format_unsupported' };
  const textMime = data.mimeType.startsWith('text/') || /(?:json|xml|javascript|sql|x-tex)$/u.test(data.mimeType);
  if (typeof data.content !== 'string' || !textMime) return { content: data.content, mimeType: data.mimeType };
  if (Buffer.byteLength(data.content, 'utf8') > MAX_BACKEND_TEXT_BYTES) return { error: 'backend_file_size_limit' };
  const range = normalizeReadPagination(offset, limit);
  range.limit = Math.min(range.limit, MAX_BACKEND_READ_LINES);
  const lines = data.content.length === 0 ? [] : data.content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const totalLines = lines.length;
  const selected: string[] = [];
  let bytes = 0;
  for (let index = range.offset; index < Math.min(totalLines, range.offset + range.limit); index++) {
    const nextBytes = Buffer.byteLength(lines[index], 'utf8') + (selected.length > 0 ? 1 : 0);
    if (bytes + nextBytes > MAX_BACKEND_PAGE_BYTES) {
      if (selected.length === 0) return { error: 'backend_file_line_limit' };
      break;
    }
    selected.push(lines[index]);
    bytes += nextBytes;
  }
  const end = Math.min(range.offset + selected.length, totalLines);
  return { content: selected.join('\n'), mimeType: data.mimeType, totalLines,
    ...(selected.length > 0 ? { startLine: range.offset + 1, endLine: end } : {}),
    ...(selected.length > 0 && end < totalLines ? { nextOffset: end } : {}) };
}
