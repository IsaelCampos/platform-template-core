'use strict';

const fs = require('fs');
const path = require('path');
const { createHash, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { readKey } = require('./installation-secrets');
const { privateDirectory } = require('./private-storage');
const { DatabaseSync } = require('node:sqlite');
const { SESSION_MAX_AGE } = require('../middleware/security');
const db = require('../database/db');
const { decrypt, encrypt, encryptionAvailable } = require('./secure-credentials');
const uploads = require('./uploads');
const FORMAT = 'blog-backup-v1';
const SEALED_FORMAT = 'blog-backup-v2';
const PACKAGE = 'backup.seg01';
const IMPORT_LIMIT = 32 * 1024 * 1024;
const DECODED_LIMIT = 24 * 1024 * 1024;
const IMPORT_TTL = 15 * 60 * 1000;
const privateKeys = /^(?:stripe_(?:secret_key|webhook_secret)|mercadopago_(?:access_token|webhook_secret)(?:_teste|_producao)?|notificacoes_whatsapp_webhook_token|google_calendar_credencial)$/;
const importError = message => Object.assign(new Error(message), { safeBackup: true });

function backupKey() {
  const key = readKey('BACKUP_ENCRYPTION_KEY');
  if (!key || new Set(key).size < 12 || key.equals(readKey('CREDENTIALS_ENCRYPTION_KEY') || Buffer.alloc(0))) {
    throw importError('Configure uma chave de backup própria de 32 bytes aleatórios.');
  }
  return key;
}

function seal(payload) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', backupKey(), iv);
  cipher.setAAD(Buffer.from(SEALED_FORMAT));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  const result = { format: SEALED_FORMAT, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
    content: ciphertext.toString('base64') };
  if (Buffer.byteLength(JSON.stringify(result)) > IMPORT_LIMIT) throw importError('O backup excede o limite de importação.');
  return result;
}

function unseal(payload) {
  const decode = value => {
    if (typeof value !== 'string') throw new Error();
    const bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value) throw new Error();
    return bytes;
  };
  const key = backupKey();
  try {
    const iv = decode(payload.iv), tag = decode(payload.tag);
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(SEALED_FORMAT));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(decode(payload.content)), decipher.final()]).toString('utf8'));
  } catch {
    throw importError('Backup autenticado inválido ou chave incorreta.');
  }
}

function readPackage(dir) {
  const file = path.join(dir, PACKAGE);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > IMPORT_LIMIT) throw importError('Pacote inválido.');
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (payload?.format !== SEALED_FORMAT) throw importError('Versão de pacote incompatível.');
  return payload;
}

const { backups: BACKUPS_DIR, uploads: UPLOADS_DIR, artigos: ARTIGOS_DIR } = require('./storage-paths');

function ensureBackupsDir() {
  privateDirectory(BACKUPS_DIR);
}

function safeName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 40);
}

function timestamp() {
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate())
  ].join('') + '-' + [pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join('');
}

function copyDirIfExists(from, to) {
  if (!fs.existsSync(from)) return;
  conferirArvore(from);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, force: true });
}

function getDirSize(target) {
  if (!fs.existsSync(target)) return 0;
  const stat = fs.lstatSync(target);
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  return fs.readdirSync(target).reduce((acc, item) => acc + getDirSize(path.join(target, item)), 0);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function writeManifest(dir, manifest) {
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
}

function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function getBackupPath(name) {
  if (typeof name !== 'string' || !/^\d{8}-\d{6}-[a-z0-9_-]{1,40}$/i.test(name)) {
    throw new Error('Backup inválido.');
  }
  const full = path.join(BACKUPS_DIR, name);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('Backup inválido.');
  return full;
}

function collectFiles(baseDir, currentDir = baseDir, budget = { bytes: 0, files: 0 }) {
  if (!fs.existsSync(currentDir)) return [];
  return fs.readdirSync(currentDir, { withFileTypes: true }).flatMap(entry => {
    const absolute = path.join(currentDir, entry.name);
    if (entry.isDirectory()) return collectFiles(baseDir, absolute, budget);
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.nlink !== 1) throw importError('Backup contém arquivo não regular.');
    budget.bytes += stat.size;
    if (++budget.files > 2000 || budget.bytes > DECODED_LIMIT) throw importError('Backup excede o limite de tamanho ou arquivos.');
    const relativePath = path.relative(baseDir, absolute).replace(/\\/g, '/');
    return [{
      path: relativePath,
      encoding: 'base64',
      content: fs.readFileSync(absolute).toString('base64'),
    }];
  });
}

function createBackup(label = 'manual') {
  backupKey();
  ensureBackupsDir();
  const backupName = `${timestamp()}-${safeName(label || 'manual').slice(0, 30) || 'manual'}-${randomBytes(4).toString('hex')}`;
  const backupDir = path.join(BACKUPS_DIR, backupName);
  const stage = fs.mkdtempSync(path.join(BACKUPS_DIR, '.staging-'));
  try {
    fs.mkdirSync(path.join(stage, 'database'), { mode: 0o700 });
    db.snapshot(path.join(stage, 'database', 'blog.db'));
    if (process.platform !== 'win32') fs.chmodSync(path.join(stage, 'database', 'blog.db'), 0o600);
    protegerSnapshot(path.join(stage, 'database', 'blog.db'));
    copyDirIfExists(UPLOADS_DIR, path.join(stage, 'uploads'));
    copyDirIfExists(ARTIGOS_DIR, path.join(stage, 'artigos'));
    verificarSnapshot(stage);
    writeManifest(stage, { name: backupName, label, createdAt: new Date().toISOString(), formatVersion: 1, hashes: hashes(stage) });
    const portable = legacyPayload(stage, backupName);
    // Validate with the same rules used during recovery before publishing.
    withExtracted(portable, () => {});
    const payload = seal(portable);
    const published = fs.mkdtempSync(path.join(BACKUPS_DIR, '.package-'));
    try {
      fs.writeFileSync(path.join(published, PACKAGE), JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
      fs.renameSync(published, backupDir);
    } finally { fs.rmSync(published, { recursive: true, force: true }); }
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }

  return {
    ok: true,
    name: backupName,
    path: backupDir,
    sizeBytes: getDirSize(backupDir),
  };
}

function listBackups() {
  ensureBackupsDir();
  expireImports();
  return fs.readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => {
      const dir = path.join(BACKUPS_DIR, entry.name);
      const manifest = readManifest(dir) || {};
      const sizeBytes = getDirSize(dir);
      return {
        name: entry.name,
        label: manifest.label || entry.name.match(/^\d{8}-\d{6}-(.+)-[a-f0-9]{8}$/)?.[1] || '',
        createdAt: manifest.createdAt || fs.statSync(dir).mtime.toISOString(),
        sizeBytes,
        sizeLabel: formatBytes(sizeBytes),
      };
    })
    .sort((a, b) => String(b.name).localeCompare(String(a.name)));
}

function conferirArvore(dir) {
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entrada.isDirectory()) conferirArvore(path.join(dir, entrada.name));
    else if (!entrada.isFile() || fs.lstatSync(path.join(dir, entrada.name)).nlink !== 1) {
      throw new Error('Backup contém arquivo não regular.');
    }
  }
}

const tabelas = ['usuarios', 'artigos', 'mensagens', 'configuracoes', 'estatisticas', 'depoimentos', 'disponibilidade', 'agendamentos'];
const hash = arquivo => createHash('sha256').update(fs.readFileSync(arquivo)).digest('hex');

function hashes(dir, atual = dir) {
  return Object.fromEntries(fs.readdirSync(atual, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))
    .flatMap(entrada => {
      const absoluto = path.join(atual, entrada.name);
      if (entrada.isDirectory()) return Object.entries(hashes(dir, absoluto));
      if (!entrada.isFile() || absoluto === path.join(dir, 'manifest.json')) return [];
      return [[path.relative(dir, absoluto).split(path.sep).join('/'), hash(absoluto)]];
    }));
}

function protegerSnapshot(arquivo) {
  const snapshot = new DatabaseSync(arquivo);
  try {
    snapshot.exec('PRAGMA secure_delete=ON; DELETE FROM sessoes; DELETE FROM sessoes_revogadas; DELETE FROM rate_limits;');
    for (const { chave, valor } of snapshot.prepare('SELECT chave,valor FROM configuracoes').all()) {
      if (!privateKeys.test(chave) || !valor || String(valor).startsWith('enc:v1:')) continue;
      snapshot.prepare('UPDATE configuracoes SET valor=? WHERE chave=?').run(encryptionAvailable() ? encrypt(valor) : '', chave);
    }
    snapshot.exec('VACUUM');
  } finally { snapshot.close(); }
}

function verificarSnapshot(dir, imported = false) {
  conferirArvore(dir);
  const arquivo = path.join(dir, 'database', 'blog.db');
  if (!fs.lstatSync(arquivo, { throwIfNoEntry: false })?.isFile()) throw new Error('Banco ausente no backup.');
  const manifest = readManifest(dir);
  if (manifest?.hashes) {
    const actual = hashes(dir);
    const expected = manifest.hashes;
    if (typeof expected !== 'object' || Array.isArray(expected) ||
        Object.keys(expected).length !== Object.keys(actual).length ||
        Object.entries(actual).some(([name, digest]) => expected[name] !== digest)) {
      throw importError('Backup adulterado ou incompleto.');
    }
  }
  const snapshot = new DatabaseSync(arquivo, { readOnly: true, enableDoubleQuotedStringLiterals: false });
  try {
    snapshot.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    if (imported) validateSchema(snapshot);
    if (snapshot.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        snapshot.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Banco do backup inválido.');
    for (const tabela of tabelas) {
      if (!snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(tabela)) {
        throw new Error('Schema de backup incompatível.');
      }
    }
    const arquivos = snapshot.prepare(`
      SELECT comprovante AS arquivo,'uploads' AS pasta FROM agendamentos WHERE comprovante IS NOT NULL AND comprovante<>''
      UNION ALL SELECT valor,'uploads' FROM configuracoes WHERE chave IN ('hero_foto','sobre_foto') AND valor<>''
      UNION ALL SELECT arquivo,'artigos' FROM artigos WHERE tipo='html' AND arquivo IS NOT NULL AND arquivo<>''
    `).all();
    for (const { arquivo, pasta } of arquivos) {
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(arquivo) ||
          !fs.lstatSync(path.join(dir, pasta, arquivo), { throwIfNoEntry: false })?.isFile()) {
        throw new Error('Arquivo referenciado ausente no backup.');
      }
    }
  } finally { snapshot.close(); }
  return arquivo;
}

function recuperarArquivos(from, to, created) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  if (!fs.lstatSync(to).isDirectory()) throw importError('Destino de arquivos incompatível.');
  for (const entrada of fs.readdirSync(from, { withFileTypes: true })) {
    const origem = path.join(from, entrada.name), destino = path.join(to, entrada.name);
    if (fs.existsSync(destino)) {
      const stat = fs.lstatSync(destino);
      if (entrada.isDirectory() ? !stat.isDirectory() : !stat.isFile() || hash(origem) !== hash(destino)) {
        throw new Error('Conflito de arquivo na restauração.');
      }
    }
    if (entrada.isDirectory()) recuperarArquivos(origem, destino, created);
    else if (!fs.existsSync(destino)) {
      fs.copyFileSync(origem, destino, fs.constants.COPYFILE_EXCL);
      created.push(destino);
    }
  }
}

function restoreBackup(name) {
  ensureBackupsDir();
  const backupDir = getBackupPath(name);
  if (!fs.existsSync(backupDir)) {
    throw new Error('Backup não encontrado.');
  }
  const sealed = readPackage(backupDir);
  if (sealed) return withExtracted(unseal(sealed), dir => restoreDirectory(dir, true));
  verificarSnapshot(backupDir, true);
  return withExtracted(legacyPayload(backupDir, name), dir => restoreDirectory(dir, true));
}

function restoreDirectory(backupDir, imported = false) {
  const arquivo = verificarSnapshot(backupDir, imported);
  const credentials = credentialChanges(arquivo);
  const version = db.prepare('PRAGMA data_version').get().data_version;
  const created = [];
  const safeguard = createBackup('pre-restore');
  db.prepare('ATTACH DATABASE ? AS origem').run(arquivo);
  try {
    db.transacao(() => {
      if (db.prepare('PRAGMA main.data_version').get().data_version !== version) {
        throw importError('O estado mudou durante a preparação. Tente novamente.');
      }
      const cols = (schema, table) => db.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map(c => c.name);
      const live = cols('main', 'agendamentos');
      const salvo = cols('origem', 'agendamentos');
      const manual = schema => cols(schema, 'agendamentos').includes('payment_provider')
        ? "COALESCE(payment_provider,'pix_manual')='pix_manual'" : '1';
      if (db.prepare('SELECT 1 FROM financeiro_efeitos LIMIT 1').get()) {
        throw importError('Reconcilie efeitos pendentes antes de restaurar.');
      }
      const camposFinanceiros = live.filter(c => c.startsWith('payment_') || c === 'id' || c === 'status' ||
        ['data_consulta','horario','tipo_atendimento','tipo_atendimento_nome','tipo_atendimento_descricao','duracao_minutos','valor','calendar_event_id'].includes(c));
      const consulta = schema => `SELECT ${camposFinanceiros.map(c => cols(schema, 'agendamentos').includes(c) ? c : 'NULL').join(',')}
        FROM ${schema}.agendamentos WHERE NOT (${manual(schema)})`;
      if (db.prepare(`${consulta('main')} EXCEPT ${consulta('origem')}`).get() ||
          db.prepare(`${consulta('origem')} EXCEPT ${consulta('main')}`).get()) {
        throw importError('O backup diverge do financeiro atual; reconciliação obrigatória.');
      }
      if (db.prepare('SELECT 1 FROM sheets_efeitos WHERE lease IS NOT NULL AND tentativa_apos>?').get(Date.now())) {
        throw importError('Aguarde a sincronização em andamento antes de restaurar.');
      }
      const paid = schema => cols(schema, 'agendamentos').includes('payment_status')
        ? "(status='confirmado' OR payment_status IN ('paid','approved','pago_reconciliar'))" : "status='confirmado'";
      const manualPayments = (schema, condition = paid(schema)) => {
        const columns = cols(schema, 'agendamentos');
        const fields = ['id','status','valor','data_consulta','horario','tipo_atendimento','tipo_atendimento_nome',
          'tipo_atendimento_descricao','duracao_minutos','comprovante','payment_status'];
        return 'SELECT ' + fields.map(c => columns.includes(c) ? c : c === 'data_consulta' ? 'dia' : 'NULL').join(',') +
          ' FROM ' + schema + '.agendamentos WHERE (' + manual(schema) + ') AND (' + condition + ')';
      };
      if (db.prepare(manualPayments('main') + ' EXCEPT ' + manualPayments('origem')).get() ||
          db.prepare(manualPayments('origem') + ' EXCEPT ' + manualPayments('main')).get()) {
        throw importError('O backup diverge dos pagamentos manuais confirmados; reconciliação obrigatória.');
      }
      const receipt = "COALESCE(comprovante,'')<>''";
      if (db.prepare(manualPayments('main', receipt) + ' EXCEPT ' + manualPayments('origem', '1')).get()) {
        throw importError('O backup não preserva comprovantes atuais; reconciliação obrigatória.');
      }
      const shared = live.filter(c => salvo.includes(c));
      const legacyDate = !salvo.includes('data_consulta') && salvo.includes('dia');
      const mainFields = [...shared, ...(legacyDate ? ['data_consulta'] : [])];
      const sourceFields = [...shared, ...(legacyDate ? ['dia'] : [])];
      const selectManual = (schema, fields) =>
        `SELECT ${fields.map(c => '"' + c + '"').join(',')} FROM ${schema}.agendamentos WHERE ${manual(schema)}`;
      const current = selectManual('main', mainFields);
      const incoming = selectManual('origem', sourceFields);
      db.exec('CREATE TEMP TABLE restore_manual_ids (id INTEGER PRIMARY KEY)');
      db.exec(`INSERT OR IGNORE INTO restore_manual_ids SELECT id FROM (${incoming} EXCEPT ${current})`);
      db.exec(`INSERT OR IGNORE INTO restore_manual_ids SELECT id FROM (${current} EXCEPT ${incoming})`);
      db.exec(`
        DELETE FROM sheets_efeitos WHERE agendamento_id IN (SELECT id FROM restore_manual_ids);
        CREATE TEMP TABLE restore_registered AS
          SELECT * FROM whatsapp_efeitos WHERE registrado<>0 AND agendamento_id IN (SELECT id FROM restore_manual_ids);
      `);
      const temSequencia = db.prepare("SELECT 1 FROM origem.sqlite_schema WHERE name='sqlite_sequence'").get();
      for (const tabela of tabelas) {
        const antigas = tabela === 'agendamentos' ? salvo : cols('origem', tabela);
        const atuais = tabela === 'agendamentos' ? live : cols('main', tabela);
        const campos = atuais.filter(c => antigas.includes(c));
        const origem = campos.map(c => `"${c}"`);
        if (tabela === 'agendamentos' && !campos.includes('data_consulta') && antigas.includes('dia')) {
          campos.push('data_consulta');
          origem.push('dia');
        }
        const affected = 'id IN (SELECT id FROM restore_manual_ids)';
        const where = tabela === 'agendamentos' ? ` WHERE (${manual('origem')}) AND ${affected}` : '';
        db.exec(`DELETE FROM main.${tabela}${tabela === 'agendamentos' ? ` WHERE (${manual('main')}) AND ${affected}` : ''}`);
        db.exec(`INSERT INTO main.${tabela}(${campos.map(c => `"${c}"`).join(',')}) SELECT ${origem.join(',')} FROM origem.${tabela}${where}`);
        const anterior = temSequencia && db.prepare('SELECT seq FROM origem.sqlite_sequence WHERE name=?').get(tabela);
        if (anterior && Number.isSafeInteger(anterior.seq) && anterior.seq >= 0) {
          const hoje = db.prepare('SELECT seq FROM main.sqlite_sequence WHERE name=?').get(tabela);
          if (!hoje) db.prepare('INSERT INTO main.sqlite_sequence VALUES (?,?)').run(tabela, anterior.seq);
          else db.prepare('UPDATE main.sqlite_sequence SET seq=MAX(seq,?) WHERE name=?').run(anterior.seq, tabela);
        }
      }
      db.exec(`
        UPDATE sheets_efeitos SET sincronizada=revisao WHERE agendamento_id IN (SELECT id FROM restore_manual_ids);
        INSERT OR IGNORE INTO whatsapp_efeitos SELECT r.* FROM restore_registered r
          JOIN main.agendamentos a ON a.id=r.agendamento_id;
        DROP TABLE restore_registered;
        DROP TABLE restore_manual_ids;
      `);
      for (const [key, value] of credentials.changes) {
        db.prepare('INSERT OR REPLACE INTO configuracoes VALUES (?,?)').run(key, value);
      }
      if (db.prepare('PRAGMA main.integrity_check').get().integrity_check !== 'ok' ||
          db.prepare('PRAGMA main.foreign_key_check').get()) throw importError('Falha na integridade após restauração.');
      recuperarArquivos(path.join(backupDir, 'uploads'), UPLOADS_DIR, created);
      recuperarArquivos(path.join(backupDir, 'artigos'), ARTIGOS_DIR, created);
      db.prepare('INSERT OR REPLACE INTO sessoes_revogadas SELECT sid,? FROM sessoes')
        .run(Date.now() + SESSION_MAX_AGE);
      db.exec('DELETE FROM sessoes');
    });
  } catch (err) {
    for (const file of created.reverse()) fs.unlinkSync(file);
    throw err;
  } finally { db.exec('DETACH DATABASE origem'); }

  return { ok: true, safeguard: safeguard.name, credentialsDisabled: credentials.disabled };
}


function validateSchema(snapshot) {
  if (snapshot.prepare('PRAGMA user_version').get().user_version !== 0) {
    throw importError('Versão do schema SQLite incompatível.');
  }
  const allowed = new Map(db.prepare('PRAGMA main.table_list').all().map(row => [row.name, row]));
  for (const { name, type } of snapshot.prepare('PRAGMA main.table_list').all()) {
    if (type !== 'table' || !allowed.has(name)) throw importError('Estrutura SQLite incompatível.');
    const live = db.prepare('SELECT * FROM pragma_table_xinfo(?)').all(name);
    const actual = snapshot.prepare('SELECT * FROM pragma_table_xinfo(?)').all(name);
    if (actual.some(c => c.hidden || (!live.some(l => l.name === c.name) && !(name === 'agendamentos' && c.name === 'dia')))) {
      throw importError('Colunas SQLite incompatíveis.');
    }
    if (tabelas.includes(name) && live.some(c => (c.pk || (c.notnull && c.dflt_value === null)) &&
        !actual.some(a => a.name === c.name || (c.name === 'data_consulta' && a.name === 'dia')))) {
      throw importError('Colunas obrigatórias ausentes.');
    }
  }
  // The source is read only. Never install its triggers, views or indexes.
  if (snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").get()) {
    throw importError('Tabelas virtuais não são aceitas.');
  }
}

function credentialChanges(file) {
  const source = new DatabaseSync(file, { readOnly: true });
  const changes = new Map();
  let disabled = false;
  try {
    source.exec('PRAGMA trusted_schema=OFF');
    for (const { chave, valor } of source.prepare('SELECT chave,valor FROM configuracoes').all()) {
      if (!privateKeys.test(chave) || !valor) continue;
      try {
        if (!String(valor).startsWith('enc:v1:')) {
          if (!encryptionAvailable()) throw new Error();
          changes.set(chave, encrypt(valor));
        } else decrypt(valor);
      } catch {
        disabled = true;
        changes.set(chave, '');
        if (chave.startsWith('stripe_')) {
          changes.set('stripe_secret_key', '');
          changes.set('stripe_webhook_secret', '');
        }
        if (chave.startsWith('mercadopago_')) changes.set('mercadopago_ativo', '0');
        if (chave.startsWith('notificacoes_')) changes.set('notificacoes_whatsapp_ativado', '0');
      }
    }
  } finally { source.close(); }
  return { changes, disabled };
}

function importPath(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) throw importError('Validação expirada ou inexistente.');
  return path.join(BACKUPS_DIR, '.import-' + token);
}

function expireImports() {
  const cutoff = Date.now() - IMPORT_TTL;
  for (const entry of fs.readdirSync(BACKUPS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\.import-(?:[a-f0-9]{32}|stage-[a-z0-9]+|restore-[a-f0-9]{32})$/i.test(entry.name)) continue;
    const dir = path.join(BACKUPS_DIR, entry.name);
    if (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs < cutoff) fs.rmSync(dir, { recursive: true, force: true });
  }
}

function stageImport(buffer, previous) {
  ensureBackupsDir();
  expireImports();
  if (previous) fs.rmSync(importPath(previous), { recursive: true, force: true });
  if (!Buffer.isBuffer(buffer) || buffer.length > IMPORT_LIMIT) throw importError('Selecione um JSON de até 32 MiB.');
  let payload;
  try { payload = JSON.parse(buffer.toString('utf8')); }
  catch { throw importError('O arquivo não é um JSON válido.'); }
  const sealed = payload?.format === SEALED_FORMAT ? payload : null;
  return withExtracted(sealed ? unseal(sealed) : payload, (dir, info) => {
    const token = randomBytes(16).toString('hex');
    const destination = importPath(token);
    if (sealed) {
      // Keep only the encrypted envelope between upload and confirmation.
      const stage = fs.mkdtempSync(path.join(BACKUPS_DIR, '.import-stage-'));
      try {
        fs.writeFileSync(path.join(stage, PACKAGE), buffer, { mode: 0o600, flag: 'wx' });
        fs.utimesSync(stage, new Date(), new Date());
        fs.renameSync(stage, destination);
      } finally { fs.rmSync(stage, { recursive: true, force: true }); }
    } else {
      fs.utimesSync(dir, new Date(), new Date());
      fs.renameSync(dir, destination);
    }
    setTimeout(() => { try { fs.rmSync(destination, { recursive: true, force: true }); } catch {} }, IMPORT_TTL).unref();
    return { ...info, token, format: sealed ? SEALED_FORMAT : FORMAT };
  });
}

function withExtracted(payload, use) {
  const files = payload?.backup?.files;
  if (payload?.format !== FORMAT || !Array.isArray(files) || !files.length || files.length > 2000) {
    throw importError('Formato incompatível: esperado blog-backup-v1 com até 2.000 arquivos.');
  }
  const dir = fs.mkdtempSync(path.join(BACKUPS_DIR, '.import-stage-'));
  try {
    const seen = new Set();
    let total = 0;
    for (const entry of files) {
      const name = entry?.path;
      if (typeof name !== 'string' || !/^(?:database\/blog\.db|manifest\.json|(?:uploads|artigos)\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,175})$/.test(name)) {
        throw importError('O backup contém caminhos ou arquivos não permitidos.');
      }
      const filename = path.posix.basename(name);
      if (seen.has(name.toLowerCase()) || filename.endsWith('.') || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(filename)) {
        throw importError('O backup contém nomes duplicados ou reservados.');
      }
      seen.add(name.toLowerCase());
      if (entry.encoding !== 'base64' || typeof entry.content !== 'string') throw importError('Codificação inválida.');
      const bytes = Buffer.from(entry.content, 'base64');
      total += bytes.length;
      if (total > DECODED_LIMIT || bytes.toString('base64') !== entry.content) throw importError('Conteúdo inválido ou acima de 24 MiB.');
      if (name.startsWith('uploads/') || name.startsWith('artigos/')) {
        const kind = name.startsWith('artigos/') && uploads.artigoLocal(filename) ? 'artigo'
          : uploads.fotoPublica(filename) ? 'foto' : uploads.comprovante(filename) ? 'comprovante' : null;
        if (!kind || kind === 'artigo' && !name.startsWith('artigos/') ||
            kind !== 'artigo' && !name.startsWith('uploads/')) throw importError('Arquivo inesperado no backup.');
        try { uploads.preparar({ originalname: filename, buffer: bytes }, kind); }
        catch { throw importError('Arquivo de mídia ou HTML inválido.'); }
      } else if (name === 'database/blog.db') {
        if (bytes.subarray(0, 16).toString('hex') !== '53514c69746520666f726d6174203300') throw importError('Banco SQLite inválido.');
      } else if (name !== 'manifest.json' || bytes.length > 512 * 1024) throw importError('Manifesto inválido.');
      const target = path.join(dir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
    }
    const manifest = readManifest(dir);
    if (seen.has('manifest.json') && (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
        (manifest.formatVersion !== undefined && (manifest.formatVersion !== 1 || !manifest.hashes)))) {
      throw importError('Versão ou manifesto incompatível.');
    }
    const file = verificarSnapshot(dir, true);
    const credentialsDisabled = credentialChanges(file).disabled;
    const date = manifest?.createdAt || payload.backup.createdAt;
    return use(dir, { createdAt: typeof date === 'string' && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : '',
      hashes: !!manifest?.hashes, count: seen.size, credentialsDisabled });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function restoreImport(token) {
  const dir = importPath(token);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.mtimeMs < Date.now() - IMPORT_TTL) throw importError('Validação expirada. Envie o arquivo novamente.');
  const claimed = path.join(BACKUPS_DIR, '.import-restore-' + randomBytes(16).toString('hex'));
  fs.renameSync(dir, claimed);
  try {
    fs.utimesSync(claimed, new Date(), new Date());
    const sealed = readPackage(claimed);
    if (sealed) return withExtracted(unseal(sealed), source => restoreDirectory(source, true));
    return restoreDirectory(claimed, true);
  }
  finally { fs.rmSync(claimed, { recursive: true, force: true }); }
}

function exportBackup(name) {
  ensureBackupsDir();
  const backupDir = getBackupPath(name);
  if (!fs.existsSync(backupDir)) throw new Error('Backup não encontrado.');

  const sealed = readPackage(backupDir);
  if (sealed) {
    unseal(sealed);
    return sealed;
  }
  verificarSnapshot(backupDir, true);
  const payload = legacyPayload(backupDir, name);
  return withExtracted(payload, () => payload);
}

function legacyPayload(backupDir, name) {
  const manifest = readManifest(backupDir) || {};
  return {
    format: FORMAT,
    exportedAt: new Date().toISOString(),
    backup: {
      name,
      label: manifest.label || '',
      createdAt: manifest.createdAt || '',
      files: collectFiles(backupDir),
    }
  };
}

function deleteBackup(name) {
  ensureBackupsDir();
  const backupDir = getBackupPath(name);
  if (!fs.existsSync(backupDir)) throw new Error('Backup não encontrado.');
  fs.rmSync(backupDir, { recursive: true, force: true });
  return { ok: true };
}

module.exports = {
  BACKUPS_DIR,
  createBackup,
  deleteBackup,
  exportBackup,
  listBackups,
  restoreBackup,
  stageImport,
  restoreImport,
  IMPORT_LIMIT,
};
