'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { fixture } = require('./r02a-fixture');

test('H01.3: cria Order com contrato oficial, idempotência e sem external_reference inválida', async () => {
  const a = await fixture();
  try {
    const payments = a.load('lib/payments');
    let recebido;
    a.gateway(async (url, options) => {
      recebido = { url, options };
      return Response.json({ id: 'ORDTST01SINTETICO', checkout_url: 'https://www.mercadopago.test/checkout', status: 'created' }, { status: 201 });
    });
    const result = await payments.createMercadoPagoOrder({
      agendamento: { id: 12, email: 'pessoa@example.test', valor: '150,00', payment_reference: 'ref:com:dois', tipo_atendimento: '60min' },
      cfg: { mercadopago_access_token: 'synthetic', mercadopago_webhook_secret: 'secret' },
      baseUrl: 'https://blog.example.test', statusToken: 'status-fixture',
    });
    const body = JSON.parse(recebido.options.body);
    assert.equal(recebido.url, 'https://api.mercadopago.com/v1/orders');
    assert.equal(recebido.options.headers['X-Idempotency-Key'], 'ref:com:dois');
    assert.equal(body.type, 'online');
    assert.equal(body.processing_mode, 'manual');
    assert.equal(body.capture_mode, 'automatic_async');
    assert.equal(body.total_amount, '150.00');
    assert.match(body.external_reference, /^agendamento_12_/);
    assert.doesNotMatch(body.external_reference, /:/);
    assert.equal(result.checkoutUrl, 'https://www.mercadopago.test/checkout');
  } finally { await a.close(); }
});

test('H01.3: credenciais administrativas usam envelope autenticado quando há chave externa', () => {
  const anterior = process.env.CREDENTIALS_ENCRYPTION_KEY;
  process.env.CREDENTIALS_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  try {
    const secure = require('../lib/secure-credentials');
    const cifrado = secure.encrypt('token-sintetico');
    assert.match(cifrado, /^enc:v1:/);
    assert.equal(secure.decrypt(cifrado), 'token-sintetico');
    assert.notEqual(cifrado, 'token-sintetico');
  } finally {
    if (anterior === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = anterior;
  }
});

test('H01.3: webhook de Order consulta a Order e reconcilia somente status confirmado pelo provedor', async () => {
  const a = await fixture();
  try {
    const payments = a.load('lib/payments');
    a.config('pagamento_provedor', 'mercadopago');
    a.config('mercadopago_api', 'orders');
    a.config('mercadopago_webhook_secret', 'synthetic-mp-secret');
    a.config('mercadopago_access_token', 'synthetic');
    const reserva = a.db.prepare(`INSERT INTO agendamentos (nome,email,telefone,data_consulta,horario,tipo_atendimento,valor,status,payment_provider,payment_status,payment_reference,payment_external_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('Pessoa', 'pessoa@example.test', '0', '2030-01-08', '14:00', '60min', '150,00', 'pendente', 'mercadopago', 'checkout_criado', 'ref-order', 'ORDTST01SINTETICO');
    const id = Number(reserva.lastInsertRowid);
    const ts = Math.floor(Date.now() / 1000);
    const rawId = 'ORDTST01SINTETICO';
    const sig = crypto.createHmac('sha256', 'synthetic-mp-secret').update(`id:${rawId.toLowerCase()};request-id:fixture-order;ts:${ts};`).digest('hex');
    a.gateway(async (url) => {
      assert.equal(url, `https://api.mercadopago.com/v1/orders/${rawId}`);
      return Response.json({ id: rawId, external_reference: `agendamento_${id}_ref-order`, status: 'processed', status_detail: 'accredited', total_paid_amount: '150.00', currency: 'BRL' });
    });
    const resposta = await a.request(`/webhooks/mercadopago?type=order&data.id=${rawId}`, { method: 'POST', headers: { 'x-request-id': 'fixture-order', 'x-signature': `ts=${ts},v1=${sig}` } });
    assert.equal(resposta.status, 200);
    assert.equal(a.db.prepare('SELECT payment_status,status FROM agendamentos WHERE id=?').get(id).payment_status, 'approved');
    const again = await a.request(`/webhooks/mercadopago?type=order&data.id=${rawId}`, { method: 'POST', headers: { 'x-request-id': 'fixture-order', 'x-signature': `ts=${ts},v1=${sig}` } });
    assert.equal(again.status, 200);
  } finally { await a.close(); }
});
