'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { fixture } = require('./r02a-fixture');

test('Pix Orders: seleção, instruções, webhook, divergência e encerramento', async () => {
  const a = await fixture();
  try {
    a.reset('mercadopago');
    a.config('mercadopago_api', 'orders');
    a.config('mercadopago_access_token_teste', 'synthetic-pix');
    a.config('mercadopago_webhook_secret_teste', 'synthetic-pix-webhook');
    const emitir = a.load('lib/envio-agendamento').emitir;
    const consultar = a.load('lib/reconciliacao-mercadopago').reconciliar;
    const calendar = a.load('lib/calendar');
    let chamadas = 0;
    let order;
    const carregar = () => a.gateway(async (url, options) => {
      assert.match(url, /^https:\/\/api\.mercadopago\.com\/v1\/orders(?:\/ORDTST-PIX)?$/);
      if (options.method === 'POST') {
        chamadas++;
        const body = JSON.parse(options.body);
        assert.equal(options.headers.Authorization, 'Bearer synthetic-pix');
        assert.match(options.headers['X-Idempotency-Key'], /^pix_/);
        assert.equal(body.processing_mode, 'automatic');
        assert.equal(body.total_amount, '150.00');
        assert.deepEqual(body.transactions.payments, [
          { amount: '150.00', payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'PT30M' },
        ]);
        order = {
          id: 'ORDTST-PIX', user_id: '123', country_code: 'BRA', live_mode: false,
          external_reference: body.external_reference, total_amount: body.total_amount,
          status: 'action_required', status_detail: 'waiting_transfer', created_date: '2030-01-07T13:00:00Z',
          transactions: { payments: [{ amount: '150.00', payment_method: {
            id: 'pix', type: 'bank_transfer', qr_code: 'CODIGO-PIX-SINTETICO',
          } }] },
        };
        return Response.json(order, { status: 201 });
      }
      return Response.json(order);
    });
    carregar();
    const webhook = (secret = 'synthetic-pix-webhook') => {
      const ts = Math.round(Date.now() / 1000);
      const sig = createHmac('sha256', secret).update('id:ordtst-pix;request-id:pix-fixture;ts:' + ts + ';').digest('hex');
      return a.request('/webhooks/mercadopago?type=order&data.id=ORDTST-PIX', {
        method: 'POST', headers: { 'x-request-id': 'pix-fixture', 'x-signature': 'ts=' + ts + ',v1=' + sig },
      });
    };
    const fields = () => ({ metodo_pagamento: 'pix', operacao_agendamento: emitir() });
    assert.equal((await a.book(fields())).headers.get('location'), '/#agendamentos');
    assert.equal(a.rows().length, 0);
    assert.doesNotMatch(await (await a.request('/')).text(), /name="metodo_pagamento" value="pix"/);
    a.config('mercadopago_pix_teste', '1');
    assert.match(await (await a.request('/')).text(), /name="metodo_pagamento" value="pix"/);
    const dados = fields();
    const resposta = await a.book(dados);
    const destino = resposta.headers.get('location');
    assert.match(destino, /^https:\/\/blog.example.test\/pagamento\/pix\//);
    const local = await a.request(new URL(destino).pathname);
    assert.equal(local.status, 200);
    const html = await local.text();
    assert.match(html, /CODIGO-PIX-SINTETICO/);
    assert.match(html, /data:image\/png;base64,/);
    assert.match(html, /150,00/);
    assert.match(html, /ORDTST-PIX/);
    assert.match(html, /10:30/);
    assert.match(html, /Aguardando pagamento/);
    assert.match(html, /Ambiente de teste/);
    const paginaPix = async params => (await a.request(new URL(destino).pathname + (params || ''))).text();
    assert.match(await paginaPix('?verificar=1&status=success'), /Aguardando pagamento/);
    assert.equal(chamadas, 1);
    assert.equal((await a.book(dados)).headers.get('location'), destino);
    assert.equal((await a.book({ ...dados, metodo_pagamento: 'cartao' })).headers.get('location'), '/#agendamentos');
    assert.equal(chamadas, 1);
    assert.equal((await webhook('invalido')).status, 401);
    assert.equal((await webhook()).status, 200);
    const id = a.rows()[0].id;
    const token = calendar.gerarTokenICS(id);
    await a.request('/pagamento/retorno?status=success&agendamento=' + encodeURIComponent(token));
    assert.equal(a.rows()[0].status, 'pendente');
    order.status = 'processed';
    order.status_detail = 'accredited';
    order.total_paid_amount = '151.00';
    assert.equal(await consultar(id, 1), 'divergente');
    assert.equal(a.rows()[0].status, 'pendente');
    order.total_paid_amount = '150.00';
    assert.equal(await consultar(id, 1), 'confirmado');
    assert.equal((await webhook()).status, 200);
    assert.equal(a.rows()[0].status, 'confirmado');
    assert.match(await paginaPix(), /Pagamento confirmado/);
    assert.equal(a.db.prepare('SELECT count(*) AS n FROM financeiro_eventos WHERE agendamento_id=?').get(id).n, 2);

    for (const terminal of ['expired', 'canceled']) {
      a.reset('mercadopago');
      a.config('mercadopago_api', 'orders');
      a.config('mercadopago_pix_teste', '1');
      a.config('mercadopago_access_token_teste', 'synthetic-pix');
      a.config('mercadopago_webhook_secret_teste', 'synthetic-pix-webhook');
      carregar();
      const criada = await a.book(fields());
      const pixPath = new URL(criada.headers.get('location')).pathname;
      order.status = terminal;
      assert.equal((await webhook()).status, 200);
      assert.equal(a.rows()[0].status, 'cancelado');
      assert.equal(a.rows()[0].payment_status, 'expirado');
      assert.match(await (await a.request(pixPath)).text(), terminal === 'expired' ? /Cobrança expirada/ : /Pagamento cancelado/);
      const slots = await a.request('/api/slots?data=2030-01-08&tipo=60min');
      assert((await slots.json()).slots.includes('14:00'));
      order.status = 'processed';
      order.status_detail = 'accredited';
      order.total_paid_amount = terminal === 'canceled' ? '151.00' : '150.00';
      assert.equal((await webhook()).status, 200);
      assert.equal(a.rows()[0].status, 'cancelado');
      assert.equal(a.rows()[0].payment_status, 'pago_reconciliar');
      assert.match(await (await a.request(pixPath)).text(), /Pagamento em verificação/);
    }

    let tentativa = 0;
    a.gateway(async () => { tentativa++; throw new Error('Falha de comunicação simulada'); });
    const incerto = { ...fields(), horario: '15:00' };
    await a.book(incerto);
    await a.book(incerto);
    assert.equal(tentativa, 1);
    assert.equal(a.rows().at(-1).payment_status, 'indeterminado');
    assert.equal(a.rows().at(-1).status, 'pendente');

    a.reset('mercadopago');
    a.config('mercadopago_api', 'orders');
    a.config('mercadopago_checkout_tipo', 'pix');
    a.gateway(async (_url, options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.processing_mode, 'manual');
      assert.equal(body.transactions, undefined);
      assert.equal(body.config.payment_method, undefined);
      return Response.json({ id: 'ORDTST-CARD', checkout_url: 'https://www.mercadopago.test/cartao' });
    });
    const cartao = await a.book({ metodo_pagamento: 'cartao', operacao_agendamento: emitir() });
    assert.equal(cartao.headers.get('location'), 'https://www.mercadopago.test/cartao');

    for (const metodo of ['stripe', 'pix_manual']) {
      a.reset(metodo);
      const pagina = await (await a.request('/')).text();
      assert.match(pagina, new RegExp('name="metodo_pagamento" value="' + metodo + '"'));
      assert.doesNotMatch(pagina, /name="metodo_pagamento" value="pix"/);
    }
  } finally {
    await a.close();
  }
});


test('Cartão hospedado: operações novas, reenvio normalizado e HTTP 400', async () => {
  const a = await fixture();
  try {
    a.reset('mercadopago');
    a.config('mercadopago_api', 'orders');
    async function novaOperacao() {
      const res = await a.request('/');
      assert.match(res.headers.get('cache-control'), /no-store/);
      return (await res.text()).match(/name="operacao_agendamento" value="([^"]+)"/)[1];
    }
    const operacoes = await Promise.all([novaOperacao(), novaOperacao(), novaOperacao()]);
    assert.equal(new Set(operacoes).size, 3);
    let pedidos = 0;
    a.gateway(async (url, options) => {
      assert.equal(url, 'https://api.mercadopago.com/v1/orders');
      const body = JSON.parse(options.body);
      assert.equal(body.config.payment_method, undefined);
      assert.equal(body.processing_mode, 'manual');
      assert.match(options.headers['X-Idempotency-Key'], /^[0-9a-f-]{36}$/);
      pedidos++;
      if (pedidos === 2) return new Response('resposta sem contrato reconhecido', { status: 400 });
      if (pedidos === 3) return Response.json({ errors: [{ code: 'property_value', message: 'dado-sintetico' }] }, { status: 400 });
      return Response.json({ id: 'ORDTST-CARD1', checkout_url: 'https://www.mercadopago.test/cartao' }, { status: 201 });
    });
    const dados = { metodo_pagamento: 'cartao', operacao_agendamento: operacoes[0] };
    assert.equal((await a.book(dados)).headers.get('location'), 'https://www.mercadopago.test/cartao');
    const equivalente = { ...dados, nome: ' Pessoa Teste ', email: 'PESSOA@EXAMPLE.TEST' };
    assert.equal((await a.book(equivalente)).headers.get('location'), 'https://www.mercadopago.test/cartao');
    assert.equal((await a.book({ ...dados, horario: '11:00' })).headers.get('location'), '/#agendamentos');
    assert.equal((await a.book({ ...dados, metodo_pagamento: 'pix' })).headers.get('location'), '/#agendamentos');
    const incerta = { ...dados, horario: '11:00', operacao_agendamento: operacoes[1] };
    assert.equal((await a.book(incerta)).headers.get('location'), '/#agendamentos');
    assert.equal((await a.book(incerta)).headers.get('location'), '/#agendamentos');
    await a.book({ ...dados, horario: '12:00', operacao_agendamento: operacoes[2] });
    assert.equal(pedidos, 3);
    assert.deepEqual(a.rows().map(row => [row.status, row.payment_status]), [
      ['pendente', 'checkout_criado'], ['pendente', 'indeterminado'], ['cancelado', 'falha_checkout'],
    ]);
  } finally { await a.close(); }
});
