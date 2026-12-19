'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHmac } = require('node:crypto');
const { fixture } = require('./r02a-fixture');

test('H07: sitemap só expõe páginas públicas e o demo desabilita a indexação', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const anterior = process.env.BLOCK_INDEXING;
  t.after(() => {
    if (anterior === undefined) delete process.env.BLOCK_INDEXING;
    else process.env.BLOCK_INDEXING = anterior;
  });
  process.env.BLOCK_INDEXING = '0';
  a.db.prepare(`INSERT INTO artigos (titulo,slug,tipo,publicado)
    VALUES ('Público','publico','editor',1),('Rascunho','rascunho','editor',0)`).run();
  const sitemap = await a.request('/sitemap.xml');
  assert.equal(sitemap.status, 200);
  const xml = await sitemap.text();
  assert.match(xml, /<loc>https:\/\/blog\.example\.test\/artigo\/publico<\/loc>/);
  assert.doesNotMatch(xml, /rascunho|\/admin|\/consulta|\/pagamento/);
  const privada = await a.request('/admin/login');
  assert.match(privada.headers.get('x-robots-tag'), /noindex/);
  process.env.BLOCK_INDEXING = '1';
  assert.match((await a.request('/')).headers.get('x-robots-tag'), /noindex/);
  assert.match(await (await a.request('/robots.txt')).text(), /Disallow: \//);
  assert.equal((await a.request('/sitemap.xml')).status, 404);
});

test('H07: prévia se mantém atômica entre processos e descarta somente Orders de teste', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const inserir = a.db.prepare(`INSERT INTO agendamentos
    (nome,email,telefone,data_consulta,horario,tipo_atendimento,status,valor,payment_provider,payment_status,payment_reference,payment_external_id,payment_mp_ambiente)
    VALUES ('Fixture','paciente@example.test','11987654321','2030-01-07','13:30','50min','confirmado','140,00',
      'mercadopago','approved','fixture',?,?)`);
  const teste = Number(inserir.run('ORDTST_FIXTURE', 'teste').lastInsertRowid);
  const desconhecido = Number(inserir.run('ORD_SEM_PROVA', 'teste').lastInsertRowid);
  const real = Number(inserir.run('ORD_REAL_FIXTURE', 'producao').lastInsertRowid);
  a.db.prepare('UPDATE agendamentos SET payment_payload=? WHERE id=?').run(JSON.stringify({
    id: 'ORD_REAL_FIXTURE', external_reference: `agendamento_${real}_fixture`, live_mode: true,
  }), real);
  a.db.prepare("UPDATE agendamentos SET criado='2030-01-07 13:00:00'").run();
  const { analytics } = a.load('lib/estatisticas');
  const periodo = { periodo: 'hoje' };
  assert.equal(analytics({ ...periodo, ambiente: 'teste' }).receivedCents, 14000);
  assert.equal(analytics({ ...periodo, ambiente: 'producao' }).receivedCents, 14000);
  assert.equal(analytics({ ...periodo, ambiente: 'desconhecido' }).receivedCents, 14000);
  const limpeza = a.load('lib/limpeza-testes');
  const previa = limpeza.previa();
  assert.deepEqual(previa.registros.map(item => item.id), [teste]);
  assert.equal(limpeza.descartar(1, 'desatualizada').atualizada, true);
  const script = `const db = require('./database/db');
    db.init().then(() => {
      const limpeza = require('./lib/limpeza-testes');
      console.log(JSON.stringify(limpeza.descartar(1, process.argv[1])));
    }).catch(error => { console.error(error); process.exitCode = 1; });`;
  const executar = promisify(execFile);
  const duas = await Promise.all([1, 2].map(() => executar(process.execPath, ['-e', script, previa.versao], {
    cwd: a.base, env: { ...process.env },
  })));
  assert.deepEqual(duas.map(({ stdout }) => JSON.parse(stdout).removidos).sort(), [0, 1]);
  assert.deepEqual(a.rows().map(row => row.id), [desconhecido, real]);
  assert.equal(a.db.prepare('SELECT admin_id FROM agendamentos_teste_descartados WHERE agendamento_id=?').get(teste).admin_id, 1);
  assert(a.db.prepare('SELECT 1 FROM sheets_efeitos WHERE agendamento_id=? AND revisao<>sincronizada').get(teste));
  let chamadas = 0;
  a.gateway(() => { chamadas++; throw new Error('Order descartada não deve ser consultada'); });
  const ts = Math.floor(Date.now() / 1000);
  const assinatura = createHmac('sha256', 'synthetic-mp-secret')
    .update(`id:ordtst_fixture;request-id:fixture-h07;ts:${ts};`).digest('hex');
  const webhook = await a.request('/webhooks/mercadopago?type=order&data.id=ORDTST_FIXTURE', {
    method: 'POST', headers: { 'x-request-id': 'fixture-h07', 'x-signature': `ts=${ts},v1=${assinatura}` },
  });
  assert.equal(webhook.status, 200);
  assert.equal(chamadas, 0);
  assert(Number(inserir.run('ORDTST_NOVA', 'teste').lastInsertRowid) > real);
});

test('H07: Agenda armazena credencial separada e não expõe a chave em configuração geral', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const anterior = process.env.CREDENTIALS_ENCRYPTION_KEY;
  t.after(() => {
    if (anterior === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = anterior;
  });
  process.env.CREDENTIALS_ENCRYPTION_KEY = 'f1'.repeat(32);
  const chave = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
    .export({ type: 'pkcs8', format: 'pem' });
  a.config('google_sheets_ativado', '1');
  a.calendar.salvarConfiguracao('agenda@example.test', JSON.stringify({
    type: 'service_account', client_email: 'demo@fixture.iam.gserviceaccount.com', private_key: chave,
  }), false);
  assert.equal(a.calendar.configuracao().propria, true);
  const cfg = a.load('lib/agendamentos').getCfg();
  assert.equal(cfg.google_sheets_ativado, '1');
  assert.equal(Object.hasOwn(cfg, 'google_calendar_credencial'), false);
  assert.match(a.db.prepare("SELECT valor FROM configuracoes WHERE chave='google_calendar_credencial'").get().valor, /^enc:v1:/);
  a.calendar.salvarConfiguracao('agenda@example.test', '', true);
  assert.equal(a.calendar.configuracao().credencial, false);
});

test('H07: modelos são texto e somente pagamento aprovado gera aviso de aprovação', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const m = a.load('lib/notificacoes');
  const cfg = { notificacoes_whatsapp_ativado: '1', notificacoes_whatsapp_template_pagamento: '{{nome}}: {{pagamento_status}}. {{link}}' };
  const row = { id: 1, nome: 'Ana <teste>', telefone: '11987654321', status: 'confirmado', criado: '2030-01-07 10:00:00' };
  assert.equal(m.gerarLink({ ...row, payment_status: 'pending' }, 'pagamento', cfg), null);
  const url = new URL(m.gerarLink({ ...row, payment_status: 'approved' }, 'pagamento', cfg));
  assert.equal(url.origin, 'https://wa.me');
  assert.match(url.searchParams.get('text'), /^Ana: Aprovado\. https:\/\//);
  assert.equal(m.modeloValido('{{nome_completo}}'), true);
  assert.equal(m.modeloValido('{{variavel_desconhecida}}'), false);
});
