'use strict';

function readKey(name) {
  const raw = (process.env[name] || '').trim();
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  const bytes = Buffer.from(raw, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === raw ? bytes : null;
}

function validateProductionSecrets() {
  if (process.env.NODE_ENV !== 'production') return;
  const secrets = ['SESSION_SECRET', 'ICS_SECRET'].map(name => {
    const value = process.env[name];
    if (!value || value.length < 32 || new Set(value).size < 12 ||
        /mude|change.?me|placeholder|example|senha|password|secret.?key/i.test(value)) {
      throw new Error(name + ' precisa ser um segredo forte.');
    }
    return readKey(name) || Buffer.from(value);
  });
  for (const name of ['CREDENTIALS_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY']) {
    const key = readKey(name);
    if (!key || new Set(key).size < 12) throw new Error(name + ' precisa de 32 bytes aleatórios.');
    secrets.push(key);
  }
  if (new Set(secrets.map(secret => secret.toString('hex'))).size !== secrets.length) {
    throw new Error('Use segredos diferentes por finalidade.');
  }
}

module.exports = { readKey, validateProductionSecrets };
