// npm run gen-key — prints fresh random secrets to paste into backend/.env on the server.
import crypto from 'node:crypto';

console.log(`JWT_SECRET=${crypto.randomBytes(48).toString('base64url')}`);
console.log(`FILE_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('base64')}`);
console.log('\nKeep FILE_ENCRYPTION_KEY safe (password manager). Without it, stored ID documents cannot be opened.');
