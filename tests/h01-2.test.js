'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./r02a-fixture');

test('H01.2: token válido sem segredo de webhook bloqueia antes da API e explica a causa', async () => {
  const a = await fixture();
  const anterior = process.env.MERCADOPAGO_WEBHOOK_SECRET;
  try {
    delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    const payments = a.load('lib/payments');
    const cfg = { mercadopago_access_token: 'token-sintetico' };
    const diagnostico = payments.diagnosticarConfiguracaoMercadoPago({ cfg, baseUrl: 'https://example.test' });
    assert.deepEqual(diagnostico, { ok: false, problemas: ['webhook_secret_ausente'] });
    let chamadas = 0;
    a.gateway(async () => { chamadas += 1; return Response.json({ id: 'nao-deve-chamar' }); });
    await assert.rejects(() => payments.createMercadoPagoPreference({
      agendamento: { id: 1, valor: '150,00', payment_reference: 'ref-fixture', tipo_atendimento: '60min' },
      cfg, baseUrl: 'https://example.test', statusToken: 'status-fixture',
    }), err => err instanceof payments.CheckoutRecusado && err.diagnostic?.problemas.includes('webhook_secret_ausente'));
    assert.equal(chamadas, 0);
  } finally {
    if (anterior === undefined) delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    else process.env.MERCADOPAGO_WEBHOOK_SECRET = anterior;
    await a.close();
  }
});
