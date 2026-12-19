'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { fixture } = require('./r02a-fixture');

test('SEG01: instalação em volume vazio, validação de segredos e bootstrap idempotente', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'seg01-clean-'));
  const root = path.resolve(__dirname, '..');
  try {
    for (const file of ['database/db.js', 'database/init.js', 'lib/private-storage.js',
      'lib/whatsapp-schema.js', 'lib/installation-secrets.js']) {
      const target = path.join(base, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, file), target);
    }
    const file = path.join(base, 'private', 'new.db');
    const env = {
      ...process.env, NODE_ENV: 'production', DATABASE_PATH: file,
      NODE_PATH: path.resolve(process.env.R02B_DEPS || root, 'node_modules'),
      ADMIN_INITIAL_USER: 'operador.fixture', ADMIN_INITIAL_PASSWORD: randomBytes(24).toString('hex'),
    };
    for (const name of ['SESSION_SECRET', 'ICS_SECRET', 'CREDENTIALS_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY']) {
      env[name] = randomBytes(32).toString('hex');
    }
    const init = overrides => spawnSync(process.execPath, ['database/init.js'], { cwd: base, env: { ...env, ...overrides } });
    assert.equal(init({ BACKUP_ENCRYPTION_KEY: env.CREDENTIALS_ENCRYPTION_KEY }).status, 1);
    assert.equal(fs.existsSync(file), false);
    assert.equal(init({ ADMIN_INITIAL_USER: 'admin' }).status, 1);
    assert.equal(init().status, 0);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const user = db.prepare('SELECT usuario,senha FROM usuarios').get();
      assert.equal(user.usuario, env.ADMIN_INITIAL_USER);
      assert.match(user.senha, /^\$2[aby]\$12\$/);
      assert.equal(init({ ADMIN_INITIAL_USER: 'outro.fixture' }).status, 0);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM usuarios').get().n, 1);
      assert.equal(db.prepare('SELECT senha FROM usuarios').get().senha, user.senha);
      for (const table of ['agendamentos', 'mensagens', 'depoimentos', 'wa_config', 'financeiro_eventos', 'sessoes']) {
        assert.equal(db.prepare('SELECT COUNT(*) n FROM ' + table).get().n, 0, table);
      }
      assert.equal(db.prepare("SELECT valor FROM configuracoes WHERE chave='pix_chave'").get().valor, '');
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    } finally { db.close(); }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('SEG01: arquivos privados não são públicos, mesmo com nomes arbitrários', async () => {
  const app = await fixture();
  try {
    for (const url of ['/database/blog.db', '/database/blog.db-wal', '/database/blog.db-shm',
      '/blog.db', '/uploads/comp_fixture.pdf', '/backups/backup.seg01', '/.env']) {
      assert.equal((await app.request(url)).status, 404, url);
    }
    const target = path.join(app.base, 'public', 'arbitrary-name');
    assert.throws(() => app.load('lib/private-storage').databaseFile(target), /diretório público/);
    assert.equal(fs.existsSync(target), false);
  } finally { await app.close(); }
});
