'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { createHmac } = require('node:crypto');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H01.5: consulta autorizada, validações e corrida entre processos com o webhook', async () => {
  const http = global.fetch;
  const a = await fixture();
  let worker;
  try {
    a.config('mercadopago_ambiente', 'producao');
    a.config('mercadopago_access_token_teste', 'token-teste-fixture');
    a.config('mercadopago_access_token_producao', 'token-producao-fixture');
    const adminId = a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)')
      .run('fixture', hashSync('senha-fixture', 4)).lastInsertRowid;
    const insert = (orderId, status = 'pendente', pagamento = 'checkout_criado') => a.db.prepare(`
      INSERT INTO agendamentos (nome,email,telefone,data_consulta,horario,tipo_atendimento,valor,
        status,payment_provider,payment_status,payment_reference,payment_external_id,criado)
      VALUES ('Fixture','pessoa@example.test','000','2030-01-08','14:00','60min','150,00',?,
        'mercadopago',?,'ref-fixture',?,'2026-12-15 17:48:00')`).run(status, pagamento, orderId).lastInsertRowid;
    const id = insert('ORDTST001');
    const rota = '/admin/agendamentos/consultar-pagamento/' + id;
    const aprovado = { id: 'ORDTST001', external_reference: 'agendamento_' + id + '_ref-fixture',
      status: 'processed', status_detail: 'accredited', live_mode: false, total_amount: '150.00',
      total_paid_amount: '150.00', currency: 'BRL' };
    const post = (route, cookie, body) => a.request(route, { method: 'POST', headers: { Cookie: cookie || '' }, body: new URLSearchParams(body) });
    assert.equal((await post(rota)).headers.get('location'), '/admin/login');
    const login = await a.formSession('/admin/login');
    const auth = await post('/admin/login', login.cookie, { _csrf: login.token, usuario: 'fixture', senha: 'senha-fixture' });
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    const painel = await a.formSession('/admin/agendamentos', cookie);
    assert.match(painel.html, /title="Consultar pagamento"/);
    assert.equal((await post(rota, cookie)).status, 403);
    let consultas = 0;
    let responder = () => ({ ...aprovado, status: 'created', status_detail: 'pending', total_paid_amount: '0.00' });
    a.gateway(async (url, options) => {
      consultas++;
      assert.match(url, /^https:\/\/api\.mercadopago\.com\/v1\/orders\/ORDTST/);
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, 'Bearer token-teste-fixture');
      return Response.json(responder());
    });
    const consultar = async (path = rota) => {
      const res = await post(path, cookie, { _csrf: painel.token });
      assert.equal(res.status, 302);
      return (await a.formSession(res.headers.get('location'), cookie)).html;
    };
    const consulta = () => a.db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
    assert.match(await consultar(), /Pagamento pendente no Mercado Pago/);
    a.db.prepare("UPDATE agendamentos SET payment_status='indeterminado' WHERE id=?").run(id);
    responder = () => ({ ...aprovado, total_paid_amount: '149.99' });
    assert.match(await consultar(), /Dados da Order divergentes/);
    responder = () => ({ ...aprovado, external_reference: aprovado.external_reference + 'outro' });
    assert.match(await consultar(), /Dados da Order divergentes/);
    responder = () => ({ ...aprovado, live_mode: true });
    assert.match(await consultar(), /Dados da Order divergentes/);
    responder = () => { throw new Error('offline sintético'); };
    assert.match(await consultar(), /Não foi possível consultar a API/);
    assert.equal((await post(rota, cookie, { _csrf: painel.token })).status, 429);
    assert.equal(consultas, 5);
    assert.equal(consulta().status, 'pendente');
    assert.equal(consulta().payment_status, 'indeterminado');
    const revisaoAntes = a.db.prepare('SELECT revisao FROM sheets_efeitos WHERE agendamento_id=?').get(id).revisao;
    assert.deepEqual(a.db.prepare('SELECT resultado FROM financeiro_consultas_admin ORDER BY id').all().map(x => x.resultado),
      ['pendente', 'divergente', 'divergente', 'divergente', 'api_indisponivel']);
    a.db.exec('DELETE FROM rate_limits');

    const efeitos = path.join(a.base, 'calendar-fixture.log');
    a.calendar.criarEventoPsicologo = async () => {
      fs.appendFileSync(efeitos, 'agenda\n');
      return { ok: true, eventId: 'evento-fixture' };
    };
    responder = () => aprovado;
    a.config('mercadopago_ambiente', 'teste');
    const script = `
      const path = require('node:path');
      const fs = require('node:fs');
      const express = require('express');
      const local = name => require(path.join(process.env.FIXTURE_BASE, name));
      Date.now = () => Date.parse('2030-01-07T13:00:00Z');
      global.fetch = async (_url, options) => {
        if (options.method !== 'GET') throw new Error('Método inesperado');
        return Response.json(JSON.parse(process.env.ORDER_FIXTURE));
      };
      local('lib/calendar').criarEventoPsicologo = async () => {
        fs.appendFileSync(path.join(process.env.FIXTURE_BASE, 'calendar-fixture.log'), 'agenda\\n');
        return { ok: true, eventId: 'evento-fixture' };
      };
      local('database/db').init().then(() => {
        const app = express();
        app.use(express.json());
        app.use(local('routes/public'));
        const server = app.listen(0, '127.0.0.1', () => console.log('porta:' + server.address().port));
      });
    `;
    worker = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, FIXTURE_BASE: a.base, ORDER_FIXTURE: JSON.stringify(aprovado),
        NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const porta = await new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Servidor sintético saiu: ' + code)));
      worker.stdout.on('data', data => {
        const match = /porta:(\d+)/.exec(String(data));
        if (match) resolve(match[1]);
      });
    });
    const ts = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', 'synthetic-mp-secret')
      .update('id:ordtst001;request-id:fixture-order;ts:' + ts + ';').digest('hex');
    const [manual, webhook] = await Promise.all([
      consultar(),
      http('http://127.0.0.1:' + porta + '/webhooks/mercadopago?type=order&data.id=ORDTST001', {
        method: 'POST', headers: { 'x-request-id': 'fixture-order', 'x-signature': 'ts=' + ts + ',v1=' + signature },
      }),
    ]);
    assert.equal(webhook.status, 200);
    assert.match(manual, /Consulta confirmada/);
    assert.match(await consultar(), /Consulta confirmada/);
    assert.equal(consulta().payment_status, 'approved');
    assert.equal(consulta().calendar_event_id, 'evento-fixture');
    assert.equal(fs.readFileSync(efeitos, 'utf8'), 'agenda\n');
    assert.equal(a.db.prepare('SELECT COUNT(*) AS total FROM financeiro_eventos').get().total, 1);
    assert.equal(a.db.prepare('SELECT revisao FROM sheets_efeitos WHERE agendamento_id=?').get(id).revisao, revisaoAntes + 1);
    assert.deepEqual(a.db.prepare('SELECT evento FROM whatsapp_efeitos WHERE agendamento_id=?').all(id), [{ evento: 'pagamento' }]);
    assert.equal(a.load('lib/agendamentos').getAutoStats().atendimentos_ano, 1);
    assert.equal(a.db.prepare('SELECT DISTINCT admin_id FROM financeiro_consultas_admin').get().admin_id, adminId);

    const cancelado = insert('ORDTST002', 'cancelado');
    responder = () => ({ ...aprovado, id: 'ORDTST002', external_reference: 'agendamento_' + cancelado + '_ref-fixture' });
    assert.match(await consultar('/admin/agendamentos/consultar-pagamento/' + cancelado), /não é elegível/);
    const tardio = a.db.prepare('SELECT status,payment_status FROM agendamentos WHERE id=?').get(cancelado);
    assert.deepEqual(tardio, { status: 'cancelado', payment_status: 'pago_reconciliar' });
    assert.equal(fs.readFileSync(efeitos, 'utf8'), 'agenda\n');
    const outro = insert('ORDTST003');
    const outraRota = '/admin/agendamentos/consultar-pagamento/' + outro;
    const outraOrder = { ...aprovado, id: 'ORDTST003', external_reference: 'agendamento_' + outro + '_ref-fixture' };
    responder = () => ({ ...outraOrder, status: 'failed', status_detail: 'rejected', total_paid_amount: '0.00' });
    assert.match(await consultar(outraRota), /cobrança foi rejeitada/);
    responder = () => ({ ...outraOrder, currency: 'USD' });
    assert.match(await consultar(outraRota), /Dados da Order divergentes/);
    assert.equal(a.db.prepare('SELECT status FROM agendamentos WHERE id=?').get(outro).status, 'pendente');
  } finally {
    if (worker && worker.exitCode === null && !worker.signalCode) {
      const encerrado = once(worker, 'exit');
      worker.kill();
      await encerrado;
    }
    await a.close();
  }
});
