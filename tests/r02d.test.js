'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { fixture } = require('./r02a-fixture');

function executar(base, codigo) {
  const child = spawn(process.execPath, ['-e', `
    const path = require('node:path');
    Date.now = () => Date.parse('2030-01-07T13:00:00Z');
    const load = nome => require(path.join(process.env.FIXTURE_BASE, nome));
    const db = load('database/db');
    db.init().then(async () => { ${codigo} }).catch(err => { console.error(err); process.exitCode = 1; });
  `], { env: { ...process.env, FIXTURE_BASE: base, NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') },
    stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', b => { stdout += b; });
  child.stderr.on('data', b => { stderr += b; });
  const saida = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (status, sinal) => resolve({ status, sinal, stdout, stderr }));
  });
  return { child, saida };
}

test('R02-D: persistência real em banco sintético', async t => {
  const a = await fixture();
  t.after(() => a.close());
  await t.test('processos concorrentes não aceitam consultas sobrepostas', async () => {
    a.reset();
    const codigo = hora => `
      const env = load('lib/calendar');
      env.consultarOcupacao = async () => { await new Promise(r=>setTimeout(r,100)); return []; };
      const { comDisponibilidade } = load('lib/disponibilidade');
      const r = await comDisponibilidade('2030-01-08','60min',(_,libre)=>{
        if (!libre) return false;
        db.prepare("INSERT INTO agendamentos(nome,email,telefone,data_consulta,horario) VALUES ('Fixture','p@example.test','000','2030-01-08',?)").run('${hora}');
        return true;
      },{hora:'${hora}'});
      console.log(r);
      db.close();
    `;
    const resultados = await Promise.all(['14:00', '14:30'].map(hora => executar(a.base, codigo(hora)).saida));
    for (const r of resultados) assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(resultados.map(r => r.stdout.trim()).sort(), ['false','true']);
    assert.equal(a.rows().length, 1);
  });

  await t.test('commit sobrevive a interrupção abrupta e escrita não confirmada é desfeita', async () => {
    const { child, saida } = executar(a.base, `
      db.prepare("INSERT INTO mensagens(nome,email,mensagem) VALUES ('Fixture','p@example.test','confirmada')").run();
      db.exec('BEGIN IMMEDIATE');
      db.prepare("INSERT INTO mensagens(nome,email,mensagem) VALUES ('Fixture','p@example.test','incompleta')").run();
      console.log('pronto');
      await new Promise(resolve => setTimeout(resolve, 30000));
    `);
    await new Promise((resolve, reject) => {
      child.stdout.once('data', texto => String(texto).includes('pronto') ? resolve() : reject(new Error(String(texto))));
      child.once('exit', status => reject(new Error(`Processo encerrou antes da escrita: ${status}`)));
    });
    child.kill('SIGKILL');
    await saida;
    a.db.close();
    await a.db.init();
    assert.deepEqual(a.db.prepare('SELECT mensagem FROM mensagens ORDER BY id').all(), [{ mensagem: 'confirmada' }]);
  });

  await t.test('sessões e limites atravessam reabertura, logout impede ressurreição', async () => {
    const { SQLiteSessions, SQLiteRateLimit } = a.load('middleware/sqlite-stores');
    const sessao = new SQLiteSessions(60_000);
    const operacao = (metodo, ...args) => new Promise((resolve, reject) =>
      sessao[metodo](...args, (err, valor) => err ? reject(err) : resolve(valor)));
    const store = new SQLiteRateLimit('fixture');
    store.init({ windowMs: 60_000 });
    const dados = { adminId: 1, adminAuthenticatedAt: Date.now(), cookie: { expires: new Date(Date.now()+60_000) } };
    await operacao('set','sid-fixture',dados);
    assert.equal(store.increment('127.0.0.1').totalHits, 1);
    a.db.close();
    await a.db.init();
    assert.equal((await operacao('get','sid-fixture')).adminId, 1);
    assert.equal(store.increment('127.0.0.1').totalHits, 2);
    await operacao('destroy','sid-fixture');
    await operacao('set','sid-fixture',dados);
    assert.equal(await operacao('get','sid-fixture'), null);
    await operacao('set','expirada',{ ...dados, adminAuthenticatedAt: Date.now()-60_000 });
    assert.equal(await operacao('get','expirada'), null);
  });

  await t.test('webhook em dois processos e recuperação de efeito interrompido', async () => {
    a.reset('stripe');
    const { lastInsertRowid: id } = a.db.prepare(`INSERT INTO agendamentos
      (nome,email,telefone,data_consulta,horario,valor,payment_provider,payment_status,payment_reference)
      VALUES ('Fixture','p@example.test','000','2030-01-08','14:00','150,00','stripe','criando_checkout','ref-fixture')`).run();
    a.db.exec('CREATE TABLE IF NOT EXISTS efeitos_fixture (id INTEGER)');
    const codigo = `
      load('lib/calendar').criarEventoPsicologo = async () => {
        db.prepare('INSERT INTO efeitos_fixture VALUES (?)').run(${id});
        await new Promise(resolve => setTimeout(resolve, 100));
        return { ok:true,eventId:'evento-fixture' };
      };
      const { registrarPagamento } = load('lib/agendamentos');
      await registrarPagamento(${id}, { provider:'stripe', chave:'evt_fixture', externalId:'cs_fixture',
        payload:{id:'cs_fixture'}, pago:true, centavos:15000, moeda:'brl', status:'paid', corresponde:()=>true });
    `;
    for (const r of await Promise.all([executar(a.base, codigo).saida, executar(a.base, codigo).saida])) {
      assert.equal(r.status, 0, r.stderr);
    }
    assert.equal(a.rows()[0].payment_status, 'paid');
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM financeiro_eventos').get().n, 1);
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM efeitos_fixture').get().n, 1);
    a.db.prepare("INSERT INTO financeiro_efeitos(agendamento_id,status,tentativa_apos,lease) VALUES (?,'confirmado',0,'lease-anterior')").run(id);
    a.db.close();
    await a.db.init();
    await a.load('lib/agendamentos').processarEfeitos();
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM financeiro_efeitos').get().n, 0);
    assert.equal(a.rows()[0].calendar_event_id, 'evento-fixture');
  });

  await t.test('backup íntegro, restauração de comprovante, divergência financeira e corrupção', async () => {
    a.reset();
    await a.book();
    const id = a.rows()[0].id;
    const nome = 'comp_fixture.pdf';
    fs.writeFileSync(path.join(a.base, 'uploads', nome), '%PDF-1.7\n%%EOF');
    a.db.prepare('UPDATE agendamentos SET comprovante=? WHERE id=?').run(nome,id);
    const backups = a.load('lib/backups');
    assert.equal(a.db.prepare('PRAGMA journal_mode=WAL').get().journal_mode, 'wal');
    a.db.prepare("INSERT INTO mensagens(nome,email,mensagem) VALUES ('Fixture','fixture@example.test','somente-WAL')").run();
    const { name, path: dir } = backups.createBackup('fixture');
    a.db.exec('DELETE FROM mensagens');
    a.db.prepare("UPDATE agendamentos SET status='cancelado' WHERE id=?").run(id);
    fs.unlinkSync(path.join(a.base, 'uploads', nome));
    // Sem o vínculo no banco atual, o backup de segurança não referencia arquivo ausente.
    a.db.prepare('UPDATE agendamentos SET comprovante=NULL WHERE id=?').run(id);
    backups.restoreBackup(name);
    assert.equal(a.rows()[0].id, id);
    assert.equal(a.rows()[0].status, 'pendente');
    assert.equal(a.comprovante(nome), '%PDF-1.7\n%%EOF');
    assert.ok(a.db.prepare('SELECT 1 FROM mensagens WHERE mensagem=?').get('somente-WAL'));
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM sessoes').get().n, 0);
    a.db.prepare("UPDATE agendamentos SET payment_provider='stripe', payment_status='indeterminado' WHERE id=?").run(id);
    assert.throws(() => backups.restoreBackup(name), /financeiro/);
    assert.equal(a.rows()[0].payment_status, 'indeterminado');
    const envelopePath = path.join(dir, 'backup.seg01');
    const envelope = JSON.parse(fs.readFileSync(envelopePath, 'utf8'));
    envelope.tag = Buffer.alloc(16).toString('base64');
    fs.writeFileSync(envelopePath, JSON.stringify(envelope));
    assert.throws(() => backups.restoreBackup(name), /autenticado inválido/);
    assert.equal(a.rows()[0].payment_status, 'indeterminado');
  });
});

test('migração aditiva preserva IDs e financeiro de exportação sql.js', async () => {
  const deps = createRequire(path.resolve(process.env.R02B_DEPS || '.', 'package.json'));
  const pasta = fs.mkdtempSync(path.join(process.env.R02A_TMP || os.tmpdir(), 'blog-r02d-legacy-'));
  const anterior = process.env.DATABASE_PATH;
  let legado;
  const db = require('../database/db');
  try {
    const SQL = await deps('sql.js')();
    legado = new SQL.Database();
    legado.run(`
      CREATE TABLE agendamentos (id INTEGER PRIMARY KEY AUTOINCREMENT, dia TEXT NOT NULL,
        payment_provider TEXT, payment_status TEXT, payment_reference TEXT);
      INSERT INTO agendamentos VALUES (71,'2030-01-08','stripe','paid','ref-fixture');
      CREATE TABLE artigos (id INTEGER PRIMARY KEY AUTOINCREMENT);
    `);
    process.env.DATABASE_PATH = path.join(pasta,'legado.db');
    fs.writeFileSync(process.env.DATABASE_PATH, legado.export());
    await db.init();
    assert.deepEqual(db.prepare('SELECT id,data_consulta,payment_provider,payment_status,payment_reference FROM agendamentos').get(),
      { id: 71, data_consulta: '2030-01-08', payment_provider:'stripe', payment_status: 'paid', payment_reference: 'ref-fixture' });
    assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='agendamentos'").get().seq, 71);
    const leitura = new DatabaseSync(process.env.DATABASE_PATH,{readOnly:true});
    try { assert.equal(leitura.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); }
    finally { leitura.close(); }
  } finally {
    db.close();
    legado?.close();
    if (anterior === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = anterior;
    fs.rmSync(pasta,{recursive:true,force:true});
  }
});
