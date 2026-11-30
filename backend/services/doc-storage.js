import crypto from 'node:crypto';
import { once } from 'node:events';
import mongoose from 'mongoose';

/*
 * File bytes for the document library, kept in GridFS (bucket "documents") in the workspace
 * database. Only the types below are accepted; each is checked against the file's first bytes,
 * so a renamed executable or HTML page is refused. Files are always served with the type from
 * this list (never the uploader's), with nosniff, so nothing uploaded can run in the app's origin.
 */

const MB = 1024 * 1024;
export const MAX_FILE_BYTES = Math.max(1, Number(process.env.DOCUMENTS_MAX_MB) || 25) * MB;
export const QUOTA_BYTES = Math.max(1, Number(process.env.DOCUMENTS_QUOTA_MB) || 1024) * MB;

const zip = (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const text = (b) => !b.includes(0); // no NUL bytes in the first 8 KB

// ext → { mimeType, label, inline (safe to show in the browser), check(head) }
export const FILE_TYPES = {
  pdf: { mimeType: 'application/pdf', label: 'PDF', preview: 'pdf', check: (b) => b.subarray(0, 1024).includes(Buffer.from('%PDF-')) },
  png: { mimeType: 'image/png', label: 'PNG image', preview: 'image', check: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { mimeType: 'image/jpeg', label: 'JPEG image', preview: 'image', check: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  jpeg: { mimeType: 'image/jpeg', label: 'JPEG image', preview: 'image', check: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  gif: { mimeType: 'image/gif', label: 'GIF image', preview: 'image', check: (b) => b.subarray(0, 4).toString('latin1') === 'GIF8' },
  webp: { mimeType: 'image/webp', label: 'WebP image', preview: 'image', check: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  txt: { mimeType: 'text/plain', label: 'Text', preview: 'text', check: text },
  md: { mimeType: 'text/markdown', label: 'Markdown', preview: 'text', check: text },
  csv: { mimeType: 'text/csv', label: 'CSV', preview: 'table', check: text },
  json: { mimeType: 'application/json', label: 'JSON', preview: 'text', check: text },
  docx: { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: 'Word', preview: null, check: zip },
  xlsx: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel', preview: null, check: zip },
  pptx: { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', label: 'PowerPoint', preview: null, check: zip },
};

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** The accepted type of a file name, or a 415 that lists what is accepted. */
export function typeOf(fileName) {
  const ext = String(fileName).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const type = ext && FILE_TYPES[ext];
  if (!type) throw httpError(415, `That file type isn’t accepted. Upload ${Object.keys(FILE_TYPES).filter((e) => e !== 'jpeg').join(', ')} files.`);
  return { ext: ext === 'jpeg' ? 'jpg' : ext, ...type };
}

const bucket = (bucketName = 'documents') => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName });

/**
 * Streams a request body into GridFS without holding it in memory.
 * Refuses an empty file, one over `maxBytes`, and one whose first bytes don't match its type.
 * Messaging passes its own bucket and type list.
 * @returns {{ fileId, size, sha256 }}
 */
export async function storeUpload(stream, { fileName, ext, maxBytes, metadata, bucketName, types = FILE_TYPES }) {
  const type = types[ext];
  const upload = bucket(bucketName).openUploadStream(fileName, { metadata: { ...metadata, ext } });
  upload.on('error', () => {}); // reported through the promises below; an abort must not crash the process
  const hash = crypto.createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  let checked = false;
  const check = () => {
    if (!type.check(head)) throw httpError(415, `This file isn’t a valid ${type.label} file. Check that it opens on your computer, then upload it again.`);
    checked = true;
  };
  try {
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > maxBytes) throw httpError(413, `Files can be up to ${Math.round(maxBytes / MB)} MB.`);
      if (!checked) {
        head = Buffer.concat([head, chunk]).subarray(0, 8192);
        if (head.length >= 8192) check();
      }
      hash.update(chunk);
      if (!upload.write(chunk)) await once(upload, 'drain');
    }
    if (!size) throw httpError(422, 'That file is empty.');
    if (!checked) check();
    await new Promise((resolve, reject) => {
      upload.once('finish', resolve);
      upload.once('error', reject);
      upload.end();
    });
  } catch (err) {
    await upload.abort().catch(() => {});
    if (err.code === 'ECONNRESET' || err.message === 'aborted') throw httpError(400, 'The upload was interrupted.');
    throw err;
  }
  return { fileId: upload.id, size, sha256: hash.digest('hex') };
}

/** Stores a Buffer (seed data, copies). */
export async function storeBuffer(buffer, { fileName, ext, metadata, bucketName, types }) {
  const { Readable } = await import('node:stream');
  return storeUpload(Readable.from([buffer]), { fileName, ext, maxBytes: Infinity, metadata, bucketName, types });
}

/** `range` ({ start, end }, end exclusive) streams part of the file, for video and audio seeking. */
export const openDownload = (fileId, { bucketName, range } = {}) =>
  bucket(bucketName).openDownloadStream(new mongoose.Types.ObjectId(String(fileId)), range);

export const fileInfo = (fileId, bucketName) =>
  bucket(bucketName).find({ _id: new mongoose.Types.ObjectId(String(fileId)) }).next();

export async function removeFiles(fileIds, bucketName) {
  const b = bucket(bucketName);
  await Promise.all(
    fileIds.map((id) =>
      b.delete(new mongoose.Types.ObjectId(String(id))).catch((err) => {
        if (!/not found/i.test(err.message)) throw err;
      })
    )
  );
}
