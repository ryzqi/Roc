import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';

import {
  chatAttachmentMaxBytes,
  chatAttachmentMaxCount,
  chatDocumentAttachmentMediaTypesByExtension,
  type ChatAttachment,
  type ChatDocumentAttachment,
  type ChatPersistedAttachment,
  type ChatValidatedAttachment,
  type ChatValidatedDocumentAttachment
} from '../../../shared/types';
import { RocDomainError } from '../../services/errors';
import { extractChatDocumentText } from './chat-document-text';
import { prepareChatImageAttachments } from './chat-image-attachments';

type DocumentExtension = keyof typeof chatDocumentAttachmentMediaTypesByExtension;
const attachmentValidationErrors = new Set([
  'chat_attachment_too_many',
  'chat_image_too_many',
  'chat_image_unsupported_type',
  'chat_image_too_large',
  'chat_image_source_invalid',
  'chat_image_unreadable',
  'chat_image_empty',
  'chat_image_size_mismatch',
  'chat_document_unsupported_type',
  'chat_document_too_large',
  'chat_document_source_invalid',
  'chat_document_unreadable',
  'chat_document_empty',
  'chat_document_size_mismatch',
  'chat_document_too_long',
  'chat_document_invalid_encoding'
]);

export type ChatPreparedAttachments = {
  metadata: ChatPersistedAttachment[];
  attachments: ChatValidatedAttachment[];
};

export async function prepareChatAttachments(
  attachments: readonly ChatAttachment[] | undefined
): Promise<ChatPreparedAttachments> {
  try {
    return await prepareAttachments(attachments);
  } catch (error) {
    // Preserve known validation codes across IPC so the composer can explain recovery.
    if (error instanceof Error && attachmentValidationErrors.has(error.message)) {
      throw new RocDomainError({
        code: error.message, message: error.message, category: 'validation', retryable: false
      });
    }
    throw error;
  }
}

async function prepareAttachments(
  attachments: readonly ChatAttachment[] | undefined
): Promise<ChatPreparedAttachments> {
  if (attachments === undefined || attachments.length === 0) {
    return { metadata: [], attachments: [] };
  }
  if (attachments.length > chatAttachmentMaxCount) {
    throw new Error('chat_attachment_too_many');
  }

  const validated: ChatValidatedAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.kind === 'image') {
      const prepared = await prepareChatImageAttachments([attachment]);
      validated.push(...prepared.images);
    } else {
      validated.push(await prepareDocumentAttachment(attachment));
    }
  }
  return {
    metadata: validated.map((attachment) => {
      if (attachment.kind === 'image') {
        const { base64: _base64, ...metadata } = attachment;
        return metadata;
      }
      const { text: _text, ...metadata } = attachment;
      return metadata;
    }),
    attachments: validated
  };
}

async function prepareDocumentAttachment(
  attachment: ChatDocumentAttachment
): Promise<ChatValidatedDocumentAttachment> {
  const extension = resolveDocumentExtension(attachment.name);
  if (extension === null || chatDocumentAttachmentMediaTypesByExtension[extension] !== attachment.mediaType) {
    throw new Error('chat_document_unsupported_type');
  }
  if (attachment.sizeBytes > chatAttachmentMaxBytes) {
    throw new Error('chat_document_too_large');
  }
  const { path, data } = attachment;
  const hasPath = typeof path === 'string';
  const hasData = typeof data === 'string';
  if (hasPath === hasData) {
    throw new Error('chat_document_source_invalid');
  }

  let bytes: Buffer;
  if (hasPath) {
    if (resolveDocumentExtension(path) !== extension) {
      throw new Error('chat_document_unsupported_type');
    }
    try {
      const fileStat = await stat(path);
      if (!fileStat.isFile()) {
        throw new Error('chat_document_unreadable');
      }
      validateDocumentSize(fileStat.size, attachment.sizeBytes);
      bytes = await readFile(path);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('chat_document_')) {
        throw error;
      }
      throw new Error('chat_document_unreadable', { cause: error });
    }
  } else if (hasData) {
    if (data.length > Math.ceil(chatAttachmentMaxBytes / 3) * 4) {
      throw new Error('chat_document_too_large');
    }
    bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data) {
      throw new Error('chat_document_unreadable');
    }
  } else {
    throw new Error('chat_document_source_invalid');
  }
  validateDocumentSize(bytes.byteLength, attachment.sizeBytes);

  return {
    kind: 'document',
    name: attachment.name,
    mediaType: attachment.mediaType,
    sizeBytes: bytes.byteLength,
    text: await extractChatDocumentText(bytes, extension)
  };
}

function resolveDocumentExtension(name: string): DocumentExtension | null {
  const extension = extname(name).toLowerCase();
  return Object.hasOwn(chatDocumentAttachmentMediaTypesByExtension, extension)
    ? extension as DocumentExtension
    : null;
}

function validateDocumentSize(actual: number, declared: number): void {
  if (actual === 0) {
    throw new Error('chat_document_empty');
  }
  if (actual > chatAttachmentMaxBytes) {
    throw new Error('chat_document_too_large');
  }
  if (actual !== declared) {
    throw new Error('chat_document_size_mismatch');
  }
}
