import { maxAttachments, maxAttachmentBytes } from '../public/attachment-limits.js';

const mediaType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;
// eslint-disable-next-line no-control-regex
const unsafeName = /[\x00-\x1f\x7f/\\]/;

export function checkAttachments(files) {
  if (files.length > maxAttachments) {
    return { error: 'attachment_limit', status: 413 };
  }
  if (files.some(file => !(file instanceof File) || !file.name.trim() ||
      file.name.length > 240 || file.size === 0 || /^\.{1,2}$/.test(file.name) || unsafeName.test(file.name))) {
    return { error: 'invalid_attachment', status: 400 };
  }
  if (files.reduce((size, file) => size + file.size, 0) > maxAttachmentBytes) {
    return { error: 'attachment_limit', status: 413 };
  }
  return null;
}

export function attachmentKey(id, index) {
  return `sent/${id}/${index}`;
}

export async function prepareAttachments(files) {
  return Promise.all(files.map(async (file, index) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const type = file.type.length <= 120 && mediaType.test(file.type) ? file.type.toLowerCase() : 'application/octet-stream';
    return {
      bytes, hash: toBase64(hash), type,
      metadata: { index, name: file.name, size: bytes.byteLength },
    };
  }));
}

export function toBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const chunks = [];
  // Each full chunk contains complete three-byte Base64 groups.
  const chunkSize = 24_576;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join('');
}
