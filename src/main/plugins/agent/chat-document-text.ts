import { execFile } from 'node:child_process';
import { crc32 } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import * as yauzl from 'yauzl';

import { isWellFormedXml } from '../../infrastructure/xml-validation';

const maxTextCharacters = 200_000;
// A UTF-8 character occupies at most three bytes per UTF-16 code unit, plus a BOM.
const maxTextBytes = maxTextCharacters * 3 + 3;
const wordTimeoutMs = 10_000;
const maxDocxEntries = 4096;
const maxDocxMetadataBytes = 1024 * 1024;
const maxDocxDocumentBytes = 16 * 1024 * 1024;
const docSignature = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const docxSignature = Buffer.from('504b0304', 'hex');

/** Extract upload text in memory. The character limit counts JavaScript UTF-16 code units. */
export async function extractChatDocumentText(
  bytes: Buffer,
  extension: '.md' | '.txt' | '.doc' | '.docx'
): Promise<string> {
  if (!Buffer.isBuffer(bytes)) throw new Error('chat_document_unreadable');
  if (bytes.length === 0) throw new Error('chat_document_empty');

  let text: string;
  if (extension === '.md' || extension === '.txt') {
    text = decodeText(bytes, true);
  } else if (extension === '.doc' || extension === '.docx') {
    await validateWordFormat(bytes, extension);
    text = decodeText(await convertWord(bytes, extension), false);
  } else {
    throw new Error('chat_document_unreadable');
  }

  if (text.length > maxTextCharacters) throw new Error('chat_document_too_long');
  // Keep ordinary text whitespace (tabs, line breaks and page breaks), but reject binary controls.
  if (/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/u.test(text)) {
    throw new Error('chat_document_unreadable');
  }
  if (text.trim().length === 0) throw new Error('chat_document_empty');
  return text;
}

function decodeText(bytes: Buffer, allowUtf16: boolean): string {
  const encoding = textEncoding(bytes, allowUtf16);
  const maxBytes = encoding === 'utf-8' ? maxTextBytes : maxTextCharacters * 2 + 2;
  if (bytes.length > maxBytes) throw new Error('chat_document_too_long');
  try {
    // Fatal decoding prevents malformed input from quietly becoming replacement characters.
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new Error('chat_document_invalid_encoding');
  }
}

function textEncoding(bytes: Buffer, allowUtf16: boolean): string {
  let encoding = 'utf-8';
  if (allowUtf16 && bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      // UTF-32 is deliberately unsupported rather than decoded as UTF-16 containing NULs.
      if (bytes.length >= 4 && bytes[2] === 0 && bytes[3] === 0) {
        throw new Error('chat_document_invalid_encoding');
      }
      encoding = 'utf-16le';
    } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      encoding = 'utf-16be';
    }
  }
  return encoding;
}

async function validateWordFormat(bytes: Buffer, extension: '.doc' | '.docx'): Promise<void> {
  if (extension === '.doc') {
    if (bytes.length < 512 || !bytes.subarray(0, docSignature.length).equals(docSignature)) {
      throw new Error('chat_document_unreadable');
    }
    const version = bytes.readUInt16LE(26);
    const sectorShift = bytes.readUInt16LE(30);
    if (bytes.readUInt16LE(28) !== 0xfffe ||
        !(version === 3 && sectorShift === 9 || version === 4 && sectorShift === 12) ||
        bytes.length % (2 ** sectorShift) !== 0) {
      throw new Error('chat_document_unreadable');
    }
    return;
  }

  if (!bytes.subarray(0, docxSignature.length).equals(docxSignature)) {
    throw new Error('chat_document_unreadable');
  }
  try {
    const zip = await yauzl.fromBufferPromise(bytes, {
      lazyEntries: true, validateEntrySizes: true, strictFileNames: true
    });
    try {
      if (zip.entryCount > maxDocxEntries) throw new Error('invalid_docx');
      const required = new Set(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
      const found = new Set<string>();
      for await (const entry of zip.eachEntry()) {
        if (!required.has(entry.fileName)) continue;
        if (found.has(entry.fileName) || entry.uncompressedSize === 0 ||
            (entry.generalPurposeBitFlag & 1) !== 0) {
          throw new Error('invalid_docx');
        }
        const xml = await readDocxXml(zip, entry);
        if (entry.fileName !== 'word/document.xml') validateDocxMetadata(xml, entry.fileName);
        found.add(entry.fileName);
      }
      if (found.size !== required.size) throw new Error('invalid_docx');
    } finally {
      zip.close();
    }
  } catch {
    throw new Error('chat_document_unreadable');
  }
}

async function readDocxXml(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<string> {
  const limit = entry.fileName === 'word/document.xml' ? maxDocxDocumentBytes : maxDocxMetadataBytes;
  if (entry.uncompressedSize > limit) throw new Error('invalid_docx');
  const chunks: Buffer[] = [];
  let size = 0, checksum = 0;
  const stream = await zip.openReadStreamPromise(entry);
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new Error('invalid_docx');
    checksum = crc32(bytes, checksum);
    chunks.push(bytes);
  }
  if (size !== entry.uncompressedSize || checksum !== entry.crc32) throw new Error('invalid_docx');
  const bytes = Buffer.concat(chunks);
  const xml = new TextDecoder(textEncoding(bytes, true), { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/iu.test(xml) || !isWellFormedXml(xml)) throw new Error('invalid_docx');
  return xml;
}

function validateDocxMetadata(xml: string, partName: string): void {
  const contentTypes = partName === '[Content_Types].xml';
  const rootName = contentTypes ? 'Types' : 'Relationships';
  const namespace = contentTypes
    ? 'http://schemas.openxmlformats.org/package/2006/content-types'
    : 'http://schemas.openxmlformats.org/package/2006/relationships';
  const parsed: unknown = new XMLParser({
    ignoreAttributes: false, processEntities: false, parseTagValue: false, trimValues: false
  }).parse(xml);
  if (!isXmlObject(parsed)) throw new Error('invalid_docx');
  const root = Object.entries(parsed).find(([name]) => name.split(':').at(-1) === rootName);
  if (root === undefined || !isXmlObject(root[1]) || xmlNamespace(root[0], root[1]) !== namespace) {
    throw new Error('invalid_docx');
  }
  const parent = root[1];
  const children = Object.entries(parent).flatMap(([name, value]) => {
    if (name.split(':').at(-1) !== (contentTypes ? 'Override' : 'Relationship')) return [];
    return (Array.isArray(value) ? value : [value]).filter((item): item is Record<string, unknown> =>
      isXmlObject(item) && xmlNamespace(name, item, parent) === namespace);
  });
  const mainParts = children.filter(item => contentTypes
    ? item['@_PartName'] === '/word/document.xml' &&
      item['@_ContentType'] === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
    : (item['@_Type'] === 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument' ||
       item['@_Type'] === 'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument') &&
      (item['@_Target'] === 'word/document.xml' || item['@_Target'] === '/word/document.xml') &&
      (item['@_TargetMode'] === undefined || item['@_TargetMode'] === 'Internal'));
  if (mainParts.length !== 1) throw new Error('invalid_docx');
}

function isXmlObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function xmlNamespace(name: string, element: Record<string, unknown>, parent: Record<string, unknown> = {}): unknown {
  const key = name.includes(':') ? `@_xmlns:${name.split(':')[0]}` : '@_xmlns';
  return element[key] ?? parent[key];
}

async function convertWord(bytes: Buffer, extension: '.doc' | '.docx'): Promise<Buffer> {
  return await new Promise<Buffer>((resolve, reject) => {
    try {
      const child = execFile('/usr/bin/textutil', [
        '-convert', 'txt', '-format', extension.slice(1), '-encoding', 'UTF-8',
        '-stdin', '-stdout', '-noload', '-nostore'
      ], {
        encoding: 'buffer', timeout: wordTimeoutMs, maxBuffer: maxTextBytes, killSignal: 'SIGKILL'
      }, (error, stdout, stderr) => {
        if (error !== null || stderr.length !== 0) {
          const tooLong = error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && stdout.length >= maxTextBytes;
          reject(new Error(tooLong ? 'chat_document_too_long' : 'chat_document_unreadable'));
          return;
        }
        resolve(stdout);
      });
      // A converter may exit before consuming all input; never leak an unhandled EPIPE or raw stderr.
      child.stdin?.on('error', () => {
        child.kill('SIGKILL');
        reject(new Error('chat_document_unreadable'));
      });
      if (child.stdin === null) {
        child.kill('SIGKILL');
        reject(new Error('chat_document_unreadable'));
        return;
      }
      child.stdin.end(bytes);
    } catch {
      reject(new Error('chat_document_unreadable'));
    }
  });
}
