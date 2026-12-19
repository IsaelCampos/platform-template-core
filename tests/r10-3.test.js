'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./r02a-fixture');

test('R10.3: diagnóstico Mercado Pago diferencia configuração local de URL inválida', async () => {
  const a = await fixture();
  try {
    const payments = a.load('lib/payments');
    const base = { id: 7, valor: '150,00', payment_reference: 'ref-fixture' };
    const cfg = { mercadopago_access_token: 'token-sintetico' };
    const local = payments.diagnosticarMercadoPago({ agendamento: base, cfg, baseUrl: 'http://localhost:3000', statusToken: 'token' });
    assert.equal(local.ok, false);
    assert.deepEqual(local.problemas, ['base_url_https_publica_ausente']);
    const publico = payments.diagnosticarMercadoPago({ agendamento: base, cfg, baseUrl: 'https://example.test', statusToken: 'token' });
    assert.equal(publico.ok, true);
    assert.equal(publico.ambiente, 'test_or_development');
  } finally { await a.close(); }
});

test('R10.3: Mercado Pago distingue recusa definitiva de falha indeterminada', async () => {
  const a = await fixture();
  const payments = a.load('lib/payments');
  const input = {
    agendamento: { id: 10, nome: 'Pessoa Fixture', email: 'fixture@example.test', tipo_atendimento: '60min', valor: '150,00', payment_reference: 'ref-failure' },
    cfg: { mercadopago_access_token: 'token-sintetico' },
    baseUrl: 'https://example.test', statusToken: 'status-fixture',
  };
  try {
    a.gateway(async () => Response.json({ error: { type: 'invalid_request_error', message: 'payload rejeitado' } }, { status: 422 }));
    await assert.rejects(() => payments.createMercadoPagoPreference(input), err => err instanceof payments.CheckoutRecusado && err.httpStatus === 422 && err.providerCode === 'invalid_request_error');
    a.gateway(async () => Response.json({ message: 'indisponível' }, { status: 503 }));
    await assert.rejects(() => payments.createMercadoPagoPreference(input), err => !(err instanceof payments.CheckoutRecusado) && err.httpStatus === 503 && err.providerCode === undefined);
  } finally { await a.close(); }
});

test('R10.3: preferência Mercado Pago usa BRL, referência, retorno e webhook HTTPS', async () => {
  const a = await fixture();
  try {
    const payments = a.load('lib/payments'); let request;
    a.gateway(async (url, options) => { request = { url, options }; return Response.json({ id: 'pref-fixture', init_point: 'https://checkout.example.test' }); });
    const result = await payments.createMercadoPagoPreference({
      agendamento: { id: 8, nome: 'Pessoa Fixture', email: 'fixture@example.test', tipo_atendimento: '60min', valor: '150,00', payment_reference: 'ref-fixture' },
      cfg: { mercadopago_access_token: 'token-sintetico', mercadopago_checkout_tipo: 'todos', mercadopago_binary_mode: '0' },
      baseUrl: 'https://example.test', statusToken: 'ics-token-fixture',
    });
    const payload = JSON.parse(request.options.body);
    assert.equal(result.externalId, 'pref-fixture'); assert.equal(payload.items[0].currency_id, 'BRL'); assert.equal(payload.items[0].unit_price, 150); assert.match(payload.external_reference, /^8:/); assert.equal(payload.auto_return, 'approved'); assert.match(payload.notification_url, /^https:\/\//);
  } finally { await a.close(); }
});

test('R10.3: ICS é estável, usa duração real e não expõe valor ou contato', async () => {
  const a = await fixture();
  try {
    const calendar = a.load('lib/calendar');
    const agend = { id: 9, nome: 'Pessoa Fixture', email: 'fixture@example.test', telefone: '11999999999', data_consulta: '2030-01-08', horario: '14:00', tipo_atendimento: '30min', valor: '150,00' };
    const icsA = calendar.gerarICS(agend, { sobre_nome: 'Profissional Fixture' }); const icsB = calendar.gerarICS(agend, { sobre_nome: 'Profissional Fixture' });
    assert.equal(icsA, icsB); assert.match(icsA, /X-WR-TIMEZONE:America\/Sao_Paulo/); assert.match(icsA, /DTSTART;TZID=America\/Sao_Paulo:20300108T140000/); assert.match(icsA, /DTEND;TZID=America\/Sao_Paulo:20300108T143000/); assert.doesNotMatch(icsA, /150,00|fixture@example|119999/);
    assert.match(calendar.gerarLinkGoogleAgenda(agend, { sobre_nome: 'Profissional Fixture' }), /ctz=America\/Sao_Paulo/);
  } finally { await a.close(); }
});
