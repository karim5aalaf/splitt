import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * Encryption at rest for identity documents (national ID, licences, selfies): AES-256-GCM.
 * File layout: "SPLT1" | 12-byte IV | 16-byte auth tag | ciphertext.
 * The key comes from FILE_ENCRYPTION_KEY (32 bytes, base64). Development falls back to a fixed
 * key with a warning; production refuses to start without a real one (see productionCheck.js).
 */
const MAGIC = Buffer.from('SPLT1');
let warned = false;

export function encryptionKey() {
  if (config.fileEncryptionKey) {
    const key = Buffer.from(config.fileEncryptionKey, 'base64');
    if (key.length !== 32) throw new Error('FILE_ENCRYPTION_KEY must be 32 bytes encoded in base64 (run: npm run gen-key).');
    return key;
  }
  if (!warned && !process.env.NODE_TEST_CONTEXT) {
    console.warn('[security] FILE_ENCRYPTION_KEY is not set — using a development key. Never do this in production.');
    warned = true;
  }
  return crypto.createHash('sha256').update('splitt-development-only-file-key').digest();
}

export const isEncrypted = (buf) => buf.length > MAGIC.length + 28 && buf.subarray(0, MAGIC.length).equals(MAGIC);

export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

/** Decrypts; files stored before encryption existed are returned as they are. */
export function decrypt(buf) {
  if (!isEncrypted(buf)) return buf;
  const iv = buf.subarray(5, 17);
  const tag = buf.subarray(17, 33);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(33)), decipher.final()]);
}

/** Real file type from the first bytes (the browser-supplied MIME type can be faked). */
export function sniffType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}
