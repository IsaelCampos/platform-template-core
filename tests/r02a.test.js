'use strict';

const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { test } = require('node:test');
const { fixture } = require('./r02a-fixture');

test('R02-A: rotas reais, dados sintéticos', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const count = n => assert.equal(a.rows().length, n);
  const slots = async (date = '2030-01-08', tipo = '60min') =>
    (await (await a.request(`/api/slots?data=${date}&tipo=${tipo}`)).json()).slots;
  async function scenario(name, fn, provider) {
    await t.test(name, async () => {
      a.reset(provider);
      await fn();
    });
  }
  async function admin(route, status, confirmar = '') {
    const pass = require('bcryptjs').hashSync('senha-sintetica', 4);
    a.db.prepare('INSERT OR REPLACE INTO usuarios (usuario,senha) VALUES (?,?)').run('r02a', pass);
    const inicial = await a.formSession('/admin/login');
    const login = await a.request('/admin/login', {
      method: 'POST', headers: { Cookie: inicial.cookie },
      body: new URLSearchParams({ usuario: 'r02a', senha: 'senha-sintetica', _csrf: inicial.token }),
    });
    const sessao = await a.formSession('/admin/dashboard', login.headers.get('set-cookie').split(';')[0]);
    return a.request(route, {
      method: 'POST', headers: { Cookie: sessao.cookie, 'X-CSRF-Token': sessao.token },
      body: new URLSearchParams({ status, confirmar }),
    });
  }
  await scenario('reserva válida e PIX manual preservado', async () => {
    assert((await slots()).includes('14:00'));
    assert.equal((await (await a.request('/api/pix-qrcode?tipo=60min')).json()).ok, true);
    await a.book();
    count(1);
    assert.equal(a.rows()[0].payment_status, 'manual_pending');
  });
  for (const [name, overrides] of [
    ['fora da disponibilidade', { horario: '07:00' }],
    ['dia não habilitado', { data_consulta: '2030-01-10' }],
    ['horário desativado pelo admin', { horario: '16:00' }],
    ['data passada', { data_consulta: '2030-01-06' }],
    ['data inexistente', { data_consulta: '2030-02-30' }],
    ['antecedência inválida', { data_consulta: '2030-01-07', horario: '11:00' }],
    ['tipo inválido', { tipo_atendimento: '15min' }],
    ['horário inválido', { horario: '25:00' }],
  ]) {
    await scenario(name, async () => {
      await a.book(overrides);
      count(0);
    });
  }
  await scenario('limite exato de antecedência', async () => {
    await a.book({ data_consulta: '2030-01-07', horario: '12:00' });
    count(1);
  });
  await scenario('duplicada e repetição do POST', async () => {
    await a.book();
    await a.book();
    count(1);
  });
  await scenario('sobreposição parcial também some da API', async () => {
    await a.book();
    await a.book({ horario: '14:30', tipo_atendimento: '40min' });
    count(1);
    assert(!(await slots(undefined, '40min')).includes('14:30'));
  });
  await scenario('sobreposição completa', async () => {
    await a.book();
    await a.book({ horario: '14:30', tipo_atendimento: '30min' });
    count(1);
  });
  await scenario('consultas consecutivas [início, fim)', async () => {
    await a.book();
    await a.book({ horario: '15:00' });
    count(2);
  });
  await scenario('dois POSTs simultâneos no mesmo horário', async () => {
    await Promise.all([a.book(), a.book()]);
    count(1);
  });
  await scenario('upload concorrente não remove o comprovante da reserva vencedora', async () => {
    function enviar(nome) {
      const body = new FormData();
      for (const [key, value] of Object.entries({
        nome, email: 'pessoa@example.test', telefone: '00000000000', data_consulta: '2030-01-08',
        horario: '14:00', tipo_atendimento: '60min',
      })) body.set(key, value);
      body.set('comprovante', new Blob([`%PDF-1.7 ${nome}\n%%EOF`], { type: 'application/pdf' }), 'fixture.pdf');
      return a.request('/agendar', { method: 'POST', body });
    }
    await Promise.all([enviar('Teste A'), enviar('Teste B')]);
    count(1);
    const [{ comprovante, nome }] = a.rows();
    assert.equal(a.comprovante(comprovante), `%PDF-1.7 ${nome}\n%%EOF`);
  });
  await scenario('limite futuro só quando configurado, em dias civis', async () => {
    process.env.AGENDAMENTO_MAX_DIAS = '1';
    try {
      assert((await slots()).includes('14:00'));
      assert.deepEqual(await slots('2030-01-09'), []);
      await a.book({ data_consulta: '2030-01-09' });
      count(0);
    } finally {
      delete process.env.AGENDAMENTO_MAX_DIAS;
    }
  });
  await scenario('ocupação externa usa duração e falha sem abrir horário', async () => {
    const original = a.calendar.consultarOcupacao;
    try {
      a.calendar.consultarOcupacao = async () => [{
        inicio: Date.parse('2030-01-08T17:30:00Z'), fim: Date.parse('2030-01-08T18:00:00Z'),
      }];
      assert(!(await slots()).includes('14:00'));
      assert((await slots(undefined, '30min')).includes('14:00'));
      await a.book();
      count(0);
      a.calendar.consultarOcupacao = async () => { throw new Error('fixture: agenda indisponível'); };
      assert.equal((await a.request('/api/slots?data=2030-01-08')).status, 503);
      await a.book({ tipo_atendimento: '30min' });
      count(0);
    } finally {
      a.calendar.consultarOcupacao = original;
    }
  });
  await scenario('checagem externa concorrente não quebra a exclusão local', async () => {
    const original = a.calendar.consultarOcupacao;
    let liberar;
    const espera = new Promise(resolve => { liberar = resolve; });
    let chegadas = 0;
    try {
      a.calendar.consultarOcupacao = async () => {
        if (++chegadas === 2) liberar();
        await espera;
        return [];
      };
      await Promise.all([a.book(), a.book({ horario: '14:30' })]);
      count(1);
    } finally {
      a.calendar.consultarOcupacao = original;
    }
  });
  await scenario('Stripe: rejeição explícita de criação libera horário', async () => {
    a.gateway(() => new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'fixture' } }), { status: 400 }));
    await a.book();
    assert.equal(a.rows()[0].status, 'cancelado');
    assert((await slots()).includes('14:00'));
  }, 'stripe');
  await scenario('Stripe: falha indeterminada mantém reserva', async () => {
    a.gateway(() => { throw new Error('fixture: conexão interrompida'); });
    await a.book();
    assert.equal(a.rows()[0].status, 'pendente');
    assert.equal(a.rows()[0].payment_status, 'indeterminado');
    assert(!(await slots()).includes('14:00'));
  }, 'stripe');
  const checkout = () => Response.json({ id: 'cs_fixture', url: 'https://checkout.example.test', payment_status: 'unpaid' });
  const stripeEvent = (type, paymentStatus, overrides = {}) => {
    const body = JSON.stringify({ type, data: { object: {
      id: 'cs_fixture', metadata: { agendamento_id: String(a.rows()[0].id) },
      payment_status: paymentStatus, amount_total: 15000, currency: 'brl', ...overrides,
    } } });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', 'synthetic').update(`${timestamp}.${body}`).digest('hex');
    return a.request('/webhooks/stripe', {
      method: 'POST', body, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${timestamp},v1=${signature}` },
    });
  };
  await scenario('checkout e pagamento pendente bloqueiam; evento pago é monotônico', async () => {
    let chamadas = 0;
    a.gateway(() => { chamadas++; return checkout(); });
    assert.match((await a.book()).headers.get('location'), /^https:\/\/checkout\.example\.test/);
    await a.book();
    assert.equal(chamadas, 1);
    assert(!(await slots()).includes('14:00'));
    await stripeEvent('checkout.session.completed', 'unpaid');
    assert.equal(a.rows()[0].status, 'pendente');
    await stripeEvent('checkout.session.completed', 'paid', { id: 'cs_fixture_nao_correspondente' });
    assert.equal(a.rows()[0].status, 'pendente');
    await stripeEvent('checkout.session.async_payment_succeeded', 'paid');
    await stripeEvent('checkout.session.async_payment_succeeded', 'paid');
    await stripeEvent('checkout.session.completed', 'unpaid');
    assert.equal(a.rows()[0].status, 'confirmado');
    assert.equal(a.rows()[0].payment_status, 'paid');
  }, 'stripe');
  await scenario('expiração comprovada libera; pagamento tardio não reabre', async () => {
    a.gateway(checkout);
    await a.book();
    await stripeEvent('checkout.session.expired', 'unpaid');
    assert((await slots()).includes('14:00'));
    await stripeEvent('checkout.session.async_payment_succeeded', 'paid');
    assert.equal(a.rows()[0].status, 'cancelado');
    assert.equal(a.rows()[0].payment_status, 'pago_reconciliar');
  }, 'stripe');
  await scenario('webhook recebido antes da resposta do checkout não tem seu estado revertido', async () => {
    a.gateway(async (_url, options) => {
      const reference = new URLSearchParams(options.body).get('metadata[reserva_ref]');
      assert(reference);
      assert.equal((await stripeEvent('checkout.session.completed', 'paid', {
        metadata: { agendamento_id: String(a.rows()[0].id), reserva_ref: reference },
      })).status, 200);
      return checkout();
    });
    assert.match((await a.book()).headers.get('location'), /^\/pagamento\/retorno\?/);
    assert.equal(a.rows()[0].payment_status, 'paid');
    assert.equal(a.rows()[0].status, 'confirmado');
  }, 'stripe');
  await scenario('pagamento de valor divergente é retido para reconciliação', async () => {
    a.gateway(checkout);
    await a.book();
    await stripeEvent('checkout.session.completed', 'paid', { amount_total: 3000 });
    assert.equal(a.rows()[0].status, 'pendente');
    assert.equal(a.rows()[0].payment_status, 'pago_reconciliar');
    assert(!(await slots()).includes('14:00'));
  }, 'stripe');
  await scenario('admin não cancela ou apaga checkout aberto, inclusive na limpeza em lote', async () => {
    a.gateway(checkout);
    await a.book();
    const id = a.rows()[0].id;
    await admin(`/admin/agendamentos/status/${id}`, 'cancelado');
    assert.equal((await admin(`/admin/agendamentos/excluir/${id}`, '', 'excluir')).status, 302);
    assert.equal((await admin('/admin/estatisticas/limpar-agendamentos', '', 'limpar-agendamentos')).status, 302);
    count(1);
    assert.equal(a.rows()[0].status, 'pendente');
    assert(!(await slots()).includes('14:00'));
  }, 'stripe');
  await scenario('Mercado Pago: referência vinculada, pendência e aprovação', async () => {
    let referencia;
    let pagamento = { id: 123, status: 'pending', transaction_amount: 150, currency_id: 'BRL' };
    a.gateway((url, options) => {
      if (options.method === 'POST') {
        assert.equal(url, 'https://api.mercadopago.com/checkout/preferences');
        referencia = JSON.parse(options.body).external_reference;
        return Response.json({ id: 'pref_fixture', init_point: 'https://checkout.example.test' });
      }
      assert.equal(url, 'https://api.mercadopago.com/v1/payments/123');
      return Response.json({ external_reference: referencia, ...pagamento });
    });
    await a.book();
    const evento = () => {
      const ts = Date.now();
      const v1 = createHmac('sha256', 'synthetic-mp-secret').update(`id:123;request-id:fixture;ts:${ts};`).digest('hex');
      return a.request('/webhooks/mercadopago?data.id=123', { method: 'POST',
        headers: { 'x-request-id': 'fixture', 'x-signature': `ts=${ts},v1=${v1}` } });
    };
    await evento();
    assert.equal(a.rows()[0].payment_status, 'pending');
    pagamento = { ...pagamento, status: 'cancelled' };
    await evento();
    assert(!(await slots()).includes('14:00'));
    pagamento = { ...pagamento, status: 'approved' };
    await evento();
    assert.equal(a.rows()[0].status, 'confirmado');
    assert.equal(a.rows()[0].payment_status, 'approved');
    assert.equal(a.rows()[0].payment_external_id, 'pref_fixture');
  }, 'mercadopago');
  await scenario('cancelamento pelo admin libera PIX manual', async () => {
    await a.book();
    const id = a.rows()[0].id;
    await admin(`/admin/agendamentos/status/${id}`, 'cancelado');
    assert.equal(a.rows()[0].status, 'cancelado');
    assert((await slots()).includes('14:00'));
    await a.book();
    count(2);
    await admin(`/admin/agendamentos/status/${id}`, 'confirmado');
    assert.equal(a.rows()[0].status, 'cancelado');
  });
});
