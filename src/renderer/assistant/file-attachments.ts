import {
  chatAttachmentMaxBytes,
  chatAttachmentMaxCount,
  chatDocumentAttachmentMediaTypesByExtension,
  type ChatAttachment
} from '../../shared/types';
import {errorMessage} from '../app/loaded-state';
import {createFileImageAttachment} from './image-attachments';

export type RendererAttachment = ChatAttachment & {
  /** Images use a `data:` URL; documents have no preview. */
  previewUrl: string | null;
};

export function validateAttachmentSelection(items: readonly unknown[]): void {
  if (items.length > chatAttachmentMaxCount) {
    throw new Error('chat_attachment_too_many');
  }
}

export async function createFileAttachment(file: File, source: ChatAttachment['source']): Promise<RendererAttachment> {
  const name = file.name.toLowerCase();
  const mediaType = Object.entries(chatDocumentAttachmentMediaTypesByExtension)
    .find(([extension]) => name.endsWith(extension))?.[1];
  if (file.size === 0) {
    throw new Error(mediaType === undefined ? 'chat_attachment_empty' : 'chat_document_empty');
  }
  if (mediaType === undefined) {
    try {
      return await createFileImageAttachment(file, source);
    } catch (caught) {
      const message = errorMessage(caught);
      if (message === 'chat_image_unsupported_type') throw new Error('chat_attachment_unsupported_type');
      if (message.startsWith('chat_image_')) throw caught;
      throw new Error('chat_attachment_unreadable');
    }
  }
  if (file.size > chatAttachmentMaxBytes) {
    throw new Error('chat_document_too_large');
  }
  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new Error('chat_document_unreadable');
  }
  if (buffer.byteLength !== file.size) {
    throw new Error('chat_document_size_mismatch');
  }
  let binary = '';
  for (const byte of new Uint8Array(buffer)) {
    binary += String.fromCharCode(byte);
  }
  return {
    kind: 'document', source, name: file.name, mediaType, sizeBytes: file.size,
    data: btoa(binary), previewUrl: null
  };
}

export function attachmentErrorMessage(caught: unknown): string {
  const message = errorMessage(caught);
  switch (message) {
    case 'chat_attachment_too_many':
    case 'chat_image_too_many': return '最多添加 4 个附件。';
    case 'chat_attachment_too_large': return '每个附件不能超过 5 MB。';
    case 'chat_image_too_large': return '每张图片不能超过 5 MB。';
    case 'chat_document_too_large': return '每个文档不能超过 5 MB。';
    case 'chat_attachment_empty':
    case 'chat_image_empty': return '附件为空，请选择有内容的文件。';
    case 'chat_document_empty': return '文档为空或未包含可读取的文字，请选择有内容的文档。';
    case 'chat_attachment_unsupported_type':
    case 'chat_document_unsupported_type': return '支持 PNG、JPEG、WebP 图片，以及 MD、TXT、DOC 和 DOCX 文档。';
    case 'chat_image_unsupported_type': return '支持 PNG、JPEG 和 WebP 图片。';
    case 'chat_attachment_unreadable':
    case 'chat_image_unreadable': return '无法读取附件，请重新选择文件后重试。';
    case 'chat_document_unreadable': return '无法读取文档，请检查文件是否损坏或受密码保护后重试。';
    case 'chat_document_too_long': return '文档文字过长，请缩短内容或拆分文档后重试。';
    case 'chat_document_invalid_encoding': return '文档编码无法识别，请将文本另存为 UTF-8 后重试。';
    case 'chat_document_source_invalid':
    case 'chat_document_size_mismatch': return '文档数据不完整，请重新添加文档后重试。';
    case 'chat_attachment_source_invalid':
    case 'chat_attachment_size_mismatch':
    case 'chat_image_source_invalid':
    case 'chat_image_size_mismatch': return '附件数据不完整，请重新添加附件后重试。';
    case 'assistant_composer_draft_capacity': return '草稿容量已满，本次输入未添加。已有内容已保留，请先发送或清空其他会话的草稿。';
    default: return message;
  }
}
