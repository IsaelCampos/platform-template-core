'use strict';

const crypto = require('node:crypto');
const { readKey } = require('./installation-secrets');

function keyFromEnvironment() {
  return readKey('CREDENTIALS_ENCRYPTION_KEY');
}

function encryptionAvailable() { return !!keyFromEnvironment(); }

function encrypt(value) {
  const key = keyFromEnvironment();
  if (!key) throw new Error('CREDENTIALS_ENCRYPTION_KEY ausente ou inválida.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ciphertext.toString('base64url')}`;
}

function decrypt(value) {
  if (typeof value !== 'string' || !value.startsWith('enc:v1:')) return value;
  const key = keyFromEnvironment();
  if (!key) throw new Error('CREDENTIALS_ENCRYPTION_KEY necessária para ler credencial protegida.');
  const parts = value.split(':');
  const [iv, tag, ciphertext] = parts.slice(2).map(part => {
    const bytes = Buffer.from(part, 'base64url');
    if (bytes.toString('base64url') !== part) throw new Error('Formato de credencial inválido.');
    return bytes;
  });
  if (parts.length !== 5 || iv.length !== 12 || tag.length !== 16) throw new Error('Formato de credencial inválido.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt, encryptionAvailable };
