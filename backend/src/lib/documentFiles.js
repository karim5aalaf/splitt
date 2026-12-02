import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { AppError } from './errors.js';
import { decrypt, encrypt, sniffType } from './fileCrypto.js';

const DOC_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

/**
 * Stores an identity document encrypted on disk (AES-256-GCM). The type is taken from the file's
 * real content, not the name or MIME type the phone sent. Returns the stored name and type.
 */
export function writeDocumentFile(userId, label, buffer) {
  const mimeType = sniffType(buffer);
  if (!mimeType) throw new AppError(400, 'INVALID_FILE', 'Upload a JPG, PNG, WEBP or PDF file.');
  const fileName = `${userId}-${label}-${Date.now()}.${DOC_EXT[mimeType]}.enc`;
  fs.mkdirSync(config.uploadDir, { recursive: true });
  fs.writeFileSync(path.join(config.uploadDir, fileName), encrypt(buffer), { mode: 0o600 });
  return { fileName, mimeType };
}

/** Deletes a stored document file (missing files are fine). */
export function removeDocumentFile(fileName) {
  if (fileName) fs.rmSync(path.join(config.uploadDir, path.basename(fileName)), { force: true });
}

/** The decrypted content of a stored document, for admins. */
export function readDocumentFile(fileName) {
  const file = path.join(config.uploadDir, path.basename(fileName));
  if (!fs.existsSync(file)) throw new AppError(404, 'NOT_FOUND', 'Document file not found.');
  return decrypt(fs.readFileSync(file));
}
