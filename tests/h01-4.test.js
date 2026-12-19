'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { fixture } = require('./r02a-fixture');

const checkout = 'https://www.mercadopago.test/checkout';
const resposta = () => Response.json({ id: 'ORDTST-FIXTURE', checkout_url: checkout }, { status: 201 });

async function validarConcorrencia(metodo) {
  const http = global.fetch;
  const a = await fixture();
  let child;
  try {
    a.reset('mercadopago');
    a.config('mercadopago_api', 'orders');
    if (metodo === 'pix') {
      a.config('mercadopago_pix_teste', '1');
      a.config('mercadopago_access_token_teste', 'synthetic');
      a.config('mercadopago_webhook_secret_teste', 'synthetic-mp-secret');
    }
    const respostaPix = {
      id: 'ORDTST-FIXTURE',
      transactions: { payments: [{ payment_method: {
        id: 'pix', type: 'bank_transfer', ticket_url: 'https://www.mercadopago.com.br/pix-fixture',
      } }] },
    };
    let orders = 0;
    a.gateway(async (url, options) => {
      assert.equal(url, 'https://api.mercadopago.com/v1/orders');
      orders++;
      await new Promise(resolve => setTimeout(resolve, 650));
      if (metodo === "pix") {
        assert.equal(JSON.parse(options.body).transactions.payments[0].payment_method.id, "pix");
        return Response.json(respostaPix, { status: 201 });
      }
      return resposta();
    });

    const script = `
      const path = require('path');
      const express = require('express');
      const load = nome => require(path.join(process.env.FIXTURE_BASE, nome));
      Date.now = () => Date.parse('2030-01-07T13:00:00Z');
      global.fetch = async url => {
        if (url !== 'https://api.mercadopago.com/v1/orders') throw new Error('Integração não simulada');
        console.log('mock order');
        await new Promise(resolve => setTimeout(resolve, 650));
        return Response.json(${JSON.stringify(metodo === 'pix' ? respostaPix : { id: 'ORDTST-FIXTURE', checkout_url: checkout })}, { status: 201 });
      };
      load('database/db').init().then(() => {
        const app = express();
        app.use(express.urlencoded({ extended: false }));
        app.use((req, _res, next) => { req.flash = () => []; next(); });
        app.use(load('routes/public'));
        const server = app.listen(0, '127.0.0.1', () => console.log('porta:' + server.address().port));
      });
    `;
    child = spawn(process.execPath, ['-e', script], {
      env: { ...process.env, FIXTURE_BASE: a.base, NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    const porta = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => reject(new Error('Servidor sintético saiu: ' + code)));
      child.stdout.on('data', chunk => {
        stdout += chunk;
        const match = /porta:(\d+)/.exec(stdout);
        if (match) resolve(match[1]);
      });
    });
    const html = await (await a.request('/')).text();
    const token = html.match(/name="operacao_agendamento" value="([^"]+)"/)[1];
    const fields = { ...(metodo !== 'legado' && { metodo_pagamento: metodo }), operacao_agendamento: token, nome: 'Pessoa Teste', email: 'pessoa@example.test',
      telefone: '00000000000', data_consulta: '2030-01-08', horario: '14:00', tipo_atendimento: '60min' };
    const [first, second] = await Promise.all([
      a.book(fields),
      http('http://127.0.0.1:' + porta + '/agendar', { method: 'POST', redirect: 'manual', body: new URLSearchParams(fields) }),
    ]);
    const destino = first.headers.get('location');
    if (metodo === 'pix') assert.match(destino, /^https:\/\/blog.example.test\/pagamento\/pix\//);
    else assert.equal(destino, checkout);
    assert.equal(second.headers.get('location'), destino);
    assert.equal(orders + (stdout.match(/mock order/g) || []).length, 1);
    assert.equal(a.rows().length, 1);

    const emit = a.load('lib/envio-agendamento').emitir;
    for (const invalido of [{ email: 'outro@example.test' }, { operacao_agendamento: emit() },
      { operacao_agendamento: token.replace(/.$/, 'z') }]) {
      assert.equal((await a.book({ ...fields, ...invalido })).headers.get('location'), '/#agendamentos');
    }
    assert.equal(a.rows().length, 1);
    a.db.prepare("UPDATE agendamentos SET payment_status='indeterminado'").run();
    assert.equal((await a.book(fields)).headers.get('location'), '/#agendamentos');
    assert.equal(a.rows()[0].status, 'pendente');
    assert.equal(a.rows()[0].payment_status, 'indeterminado');

    // Em outro horário livre, duas operações de pacientes distintos chegam simultaneamente.
    const pessoas = await Promise.all(['a','b'].map(nome => a.book({
      ...fields, horario: '11:00', operacao_agendamento: emit(), email: nome + '@example.test',
    })));
    const destinos = pessoas.map(res => res.headers.get('location')).sort();
    assert.equal(destinos[0], '/#agendamentos');
    if (metodo === 'pix') assert.match(destinos[1], /^https:\/\/blog.example.test\/pagamento\/pix\//);
    else assert.equal(destinos[1], checkout);
    assert.equal(a.rows().length, 2);
    assert.equal(orders + (stdout.match(/mock order/g) || []).length, 2);
    a.db.prepare('UPDATE agendamentos SET criado=? WHERE id=?').run('2026-12-15 17:48:00', a.rows()[0].id);
    a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('fixture', require('bcryptjs').hashSync('senha-fixture', 4));
    const login = await a.formSession('/admin/login');
    const autenticado = await a.request('/admin/login', { method: 'POST', headers: { Cookie: login.cookie },
      body: new URLSearchParams({ usuario: 'fixture', senha: 'senha-fixture', _csrf: login.token }) });
    const painel = await a.formSession('/admin/agendamentos', autenticado.headers.get('set-cookie').split(';')[0]);
    assert.match(painel.html, /Criado: 15\/12\/2026.*14:48/);
  } finally {
    if (child && child.exitCode === null && !child.signalCode) {
      const encerrado = once(child, 'exit');
      child.kill();
      await encerrado;
    }
    await a.close();
  }
}

for (const metodo of ['legado', 'cartao', 'pix']) {
  test('Dois processos, apenas uma reserva e uma Order por operação: ' + metodo, () => validarConcorrencia(metodo));
}

test('H01.4: criação UTC é exibida em São Paulo independentemente do fuso do processo', () => {
  const script = `
    const assert = require('node:assert/strict');
    const { formatarCriacao } = require('./lib/horarios');
    const esperado = /15\\/12\\/2026.*14:48/;
    for (const valor of ['2026-12-15 17:48:00','2026-12-15T17:48:00Z','2026-12-15T14:48:00-03:00']) {
      assert.match(formatarCriacao(valor), esperado);
    }
  `;
  for (const TZ of ['UTC','America/Sao_Paulo']) {
    execFileSync(process.execPath, ['-e', script], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, TZ } });
  }
});
