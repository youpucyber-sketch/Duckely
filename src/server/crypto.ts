import crypto from 'crypto';

function getEncryptionKey(): Buffer {
  // Derive a 32-byte key from a dedicated backend secret.
  // Never exposed to frontend or logged.
  const rawSecret =
    process.env['MOODLE_TOKEN_SECRET'] ||
    process.env['SESSION_SECRET'] ||
    process.env['SQL_PASSWORD'] ||
    '';

  if (!rawSecret) {
    throw new Error('Server encryption secret is not configured. Set MOODLE_TOKEN_SECRET in environment variables.');
  }
  return crypto.createHash('sha256').update(`duckely-moodle-v1:${rawSecret}`).digest();
}

export function canEncryptTokens(): boolean {
  return Boolean(
    process.env['MOODLE_TOKEN_SECRET'] ||
      process.env['SESSION_SECRET'] ||
      process.env['SQL_PASSWORD'],
  );
}

export function encryptSecret(plaintext: string): {
  encrypted: string;
  iv: string;
  authTag: string;
} {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encrypted: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptSecret(encryptedB64: string, ivB64: string, authTagB64: string): string {
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(authTagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}
