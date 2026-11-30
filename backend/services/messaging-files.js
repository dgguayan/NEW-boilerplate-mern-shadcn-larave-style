import crypto from 'node:crypto';
import { FILE_TYPES as DOC_TYPES } from './doc-storage.js';

/*
 * Files sent in messages: what is accepted, and short-lived links for showing them.
 *
 * Browsers load images, video and audio with plain GET requests that can't carry the app's
 * Authorization header, so the API hands out a link signed for one person and one file, valid
 * for LINK_TTL_MS. The download route still checks, on every request, that the person can see
 * a message (or group photo) holding that file.
 */

const MB = 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = Math.max(1, Number(process.env.MESSAGES_MAX_MB) || 25) * MB;
export const MAX_PHOTO_BYTES = 5 * MB;
export const MAX_ATTACHMENTS = 10;
export const LINK_TTL_MS = 30 * 60 * 1000;
export const BUCKET = 'messages';

const at = (b, offset, str) => b.subarray(offset, offset + str.length).toString('latin1') === str;
const ebml = (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
const ftyp = (b) => at(b, 4, 'ftyp');
const ole = (b) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
const mp3 = (b) => at(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);

const pick = (...exts) => Object.fromEntries(exts.map((e) => [e, DOC_TYPES[e]]));

// ext → { mimeType, label, kind, check(head) }; kind decides how the chat shows it.
export const MESSAGE_TYPES = {
  ...Object.fromEntries(Object.entries(pick('png', 'jpg', 'jpeg', 'gif', 'webp')).map(([e, t]) => [e, { ...t, kind: 'image' }])),
  mp4: { mimeType: 'video/mp4', label: 'MP4 video', kind: 'video', check: ftyp },
  m4v: { mimeType: 'video/mp4', label: 'MP4 video', kind: 'video', check: ftyp },
  mov: { mimeType: 'video/quicktime', label: 'QuickTime video', kind: 'video', check: (b) => ftyp(b) || at(b, 4, 'moov') || at(b, 4, 'wide') || at(b, 4, 'mdat') },
  webm: { mimeType: 'video/webm', label: 'WebM video', kind: 'video', check: ebml },
  mp3: { mimeType: 'audio/mpeg', label: 'MP3 audio', kind: 'audio', check: mp3 },
  m4a: { mimeType: 'audio/mp4', label: 'M4A audio', kind: 'audio', check: ftyp },
  ogg: { mimeType: 'audio/ogg', label: 'Ogg audio', kind: 'audio', check: (b) => at(b, 0, 'OggS') },
  oga: { mimeType: 'audio/ogg', label: 'Ogg audio', kind: 'audio', check: (b) => at(b, 0, 'OggS') },
  opus: { mimeType: 'audio/ogg', label: 'Opus audio', kind: 'audio', check: (b) => at(b, 0, 'OggS') },
  wav: { mimeType: 'audio/wav', label: 'WAV audio', kind: 'audio', check: (b) => at(b, 0, 'RIFF') && at(b, 8, 'WAVE') },
  weba: { mimeType: 'audio/webm', label: 'WebM audio', kind: 'audio', check: ebml },
  ...Object.fromEntries(Object.entries(pick('pdf', 'txt', 'md', 'csv', 'json', 'docx', 'xlsx', 'pptx')).map(([e, t]) => [e, { ...t, kind: 'file' }])),
  doc: { mimeType: 'application/msword', label: 'Word', kind: 'file', check: ole },
  xls: { mimeType: 'application/vnd.ms-excel', label: 'Excel', kind: 'file', check: ole },
  ppt: { mimeType: 'application/vnd.ms-powerpoint', label: 'PowerPoint', kind: 'file', check: ole },
  zip: { mimeType: 'application/zip', label: 'ZIP archive', kind: 'file', check: (b) => b[0] === 0x50 && b[1] === 0x4b },
};

export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** The accepted type of a file name, or a 415 that lists what is accepted. */
export function messageTypeOf(fileName, allowed = Object.keys(MESSAGE_TYPES)) {
  const ext = String(fileName).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (!ext || !allowed.includes(ext)) {
    throw httpError(415, `That file type can’t be sent. Accepted: images (${IMAGE_EXTS.filter((e) => e !== 'jpeg').join(', ')}), videos (mp4, mov, webm), audio (mp3, m4a, ogg, wav) and documents (pdf, Word, Excel, PowerPoint, txt, csv, zip).`);
  }
  return { ext: ext === 'jpeg' ? 'jpg' : ext, ...MESSAGE_TYPES[ext] };
}

// Links use their own key, derived from the access-token secret, so a file link can never be
// used as a sign-in token (or the other way round).
const key = () => crypto.createHash('sha256').update(`${process.env.JWT_ACCESS_SECRET}:messaging-files`).digest();

export function signFileLink({ tenantId, userId, fileId, now = Date.now() }) {
  const exp = Math.floor((now + LINK_TTL_MS) / 1000);
  const body = `${tenantId}.${userId}.${fileId}.${exp}`;
  const sig = crypto.createHmac('sha256', key()).update(body).digest('base64url');
  return { token: `${userId}.${exp}.${sig}`, expiresAt: new Date(exp * 1000) };
}

/** @returns { userId } when the token was signed for this workspace and file and hasn't expired. */
export function verifyFileLink({ tenantId, fileId, token, now = Date.now() }) {
  const [userId, exp, sig] = String(token || '').split('.');
  if (!userId || !exp || !sig || Number(exp) * 1000 < now) return null;
  const expected = crypto.createHmac('sha256', key()).update(`${tenantId}.${userId}.${fileId}.${exp}`).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  return { userId };
}
