export const chatImageAttachmentMediaTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const chatDocumentAttachmentMediaTypes = [
  'text/markdown',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
] as const;

export const chatDocumentAttachmentMediaTypesByExtension = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
} as const;

export const chatAttachmentMaxCount = 4;
export const chatAttachmentMaxBytes = 5 * 1024 * 1024;
