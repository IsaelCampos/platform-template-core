'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

async function painel(a) {
  a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h072', hashSync('senha-fixture', 4));
  const entrada = await a.formSession('/admin/login');
  const login = await a.request('/admin/login', { method: 'POST', headers: { Cookie: entrada.cookie },
    body: new URLSearchParams({ _csrf: entrada.token, usuario: 'h072', senha: 'senha-fixture' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { cookie, ...(await a.formSession('/admin/configuracoes?aba=2', cookie)) };
}

test('H07.2: filtro agrupa aprovações manuais e automáticas sem alterar registros', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const { cookie } = await painel(a);
  const insert = a.db.prepare(`INSERT INTO agendamentos(nome,email,telefone,data_consulta,horario,
    tipo_atendimento,payment_provider,payment_status) VALUES (?,'fixture@example.test','123','2030-01-08','14:00','60min',?,?)`);
  insert.run('Cartão Automático Sintético', 'mercadopago', 'approved');
  insert.run('Pix Manual Sintético', 'pix_manual', 'paid');
  insert.run('Aguardando Antigo Sintético', null, null);
  insert.run('Aguardando Checkout Sintético', 'stripe', 'checkout_criado');
  insert.run('Reconciliar Sintético', 'mercadopago', 'pago_reconciliar');
  for (const alias of ['paid', 'approved']) {
    const pagina = await a.formSession('/admin/agendamentos?pagamento=' + alias, cookie);
    const select = pagina.html.match(/<select id="campo-pagamento"[^>]*>(.*?)<\/select>/s)[1];
    assert.equal(select.match(/>Pago</g).length, 1);
    assert.match(pagina.html, /Cartão Automático Sintético/);
    assert.match(pagina.html, /Pix Manual Sintético/);
    assert.doesNotMatch(pagina.html, /Aguardando Antigo Sintético|Reconciliar Sintético/);
  }
  const pendentes = await a.formSession('/admin/agendamentos?pagamento=pendente', cookie);
  assert.match(pendentes.html, /Aguardando Antigo Sintético/);
  assert.match(pendentes.html, /Aguardando Checkout Sintético/);
  assert.doesNotMatch(pendentes.html, /Pix Manual Sintético/);
  assert.deepEqual(a.rows().map(row => row.payment_status), ['approved', 'paid', null, 'checkout_criado', 'pago_reconciliar']);
});

test('H07.2: catálogo dinâmico, revisão concorrente e retrato contratado', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const { cookie, token, html } = await painel(a);
  assert.match(html, /Cadastrar modalidade/);
  const catalogo = a.load('lib/modalidades');
  const cfg = a.load('lib/agendamentos').getCfg;
  const listar = () => catalogo.ativas(cfg());
  const nova = { titulo: 'Acompanhamento', descricao: 'Descrição original', minutos: '65', ordem: '1', valor: '182,45', ativo: '1', exibirPreco: '1' };
  const salvar = (campos, csrf = token) =>
    a.request('/admin/configuracoes/modalidades', {
      method: 'POST', headers: { Cookie: cookie }, body: new URLSearchParams({ _csrf: csrf, ...nova, ...campos }),
    });
  assert.equal(listar().length, 4);
  assert.equal((await salvar({}, 'invalido')).status, 403);
  for (const alteracao of [{ minutos: '0' }, { minutos: '12.5' }, { minutos: '1441' }, { valor: '-100' }, { valor: 'abc' }]) {
    const res = await salvar(alteracao);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /role="alert"/);
  }
  assert.equal(listar().length, 4);
  assert.equal((await salvar({ ordem: '0' })).status, 302);
  assert.equal((await salvar({ titulo: 'Entrevista breve', ordem: '7', minutos: '15', exibirPreco: '0' })).status, 302);
  assert.equal(listar().length, 6);
  const id = listar().find(item => item.titulo === nova.titulo).id;
  const opcoes = async () => (await (await a.request('/')).text()).match(/data-tipo="[^"]+"/g) || [];
  const slots = async (tipo, revisao) => (await a.request('/api/slots?' +
    new URLSearchParams({ tipo, data: '2030-01-08', ...(revisao && { revisao }) }))).json();
  assert.equal((await opcoes()).length, 6);
  assert.match(await (await a.request('/')).text(), /182,45/);
  const revisao = listar().find(item => item.id === id).revisao;
  assert.equal((await slots(id, revisao)).valor, nova.valor);
  const qr = await (await a.request('/api/pix-qrcode?' + new URLSearchParams({ tipo: id, revisao }))).json();
  assert(qr.ok);
  assert.equal(qr.valor, nova.valor);

  // Outro processo altera o mesmo SQLite enquanto a consulta de ocupação está em trânsito.
  const consultarOriginal = a.calendar.consultarOcupacao;
  a.calendar.consultarOcupacao = async () => {
    execFileSync(process.execPath, ['-e', `
      const load = name => require(require('path').join(process.env.FIXTURE_BASE, name));
      const db = load('database/db');
      db.init().then(() => {
        const erro = db.transacao(() => load('lib/modalidades').salvar(load('lib/agendamentos').getCfg(),
          process.env.FIXTURE_MODALIDADE, JSON.parse(process.env.FIXTURE_EDICAO)));
        if (erro) throw new Error(erro);
        db.close();
      }).catch(err => { console.error(err); process.exitCode = 1; });
    `], { env: { ...process.env, FIXTURE_BASE: a.base, FIXTURE_MODALIDADE: id,
      FIXTURE_EDICAO: JSON.stringify({ ...nova, titulo: 'Sessão estendida', descricao: 'Descrição atual', valor: '210,30', minutos: '75' }),
      NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') }, timeout: 8000 });
    return [];
  };
  await a.book({ tipo_atendimento: id, modalidade_revisao: revisao });
  a.calendar.consultarOcupacao = consultarOriginal;
  assert.equal(a.rows().length, 0);
  assert.equal(listar().find(item => item.id === id).minutos, 75);
  assert.equal((await a.request('/api/pix-qrcode?' + new URLSearchParams({ tipo: id, revisao }))).status, 409);
  await a.book({ tipo_atendimento: id, modalidade_revisao: revisao });
  assert.equal(a.rows().length, 0);

  a.config('pagamento_provedor', 'mercadopago');
  a.config('mercadopago_api', 'orders');
  const checkout = 'https://www.mercadopago.test/checkout';
  a.gateway(async (url, options) => {
    assert.equal(url, 'https://api.mercadopago.com/v1/orders');
    assert.equal(JSON.parse(options.body).total_amount, '210.30');
    assert.equal((await salvar({ id, ordem: '8', valor: '99,99', minutos: '20' })).status, 302);
    return Response.json({ id: 'ORDTST-H072', checkout_url: checkout }, { status: 201 });
  });
  assert.equal((await a.book({ tipo_atendimento: id, valor: '0,01', duracao_minutos: '1' })).headers.get('location'), checkout);
  const [reserva] = a.rows();
  assert.deepEqual([reserva.tipo_atendimento_nome, reserva.tipo_atendimento_descricao, reserva.duracao_minutos, reserva.valor],
    ['Sessão estendida', 'Descrição atual', 75, '210,30']);
  assert.equal((await opcoes()).at(-1), `data-tipo="${id}"`);
  assert(!(await slots('30min')).slots.includes('15:00')); // 14:00–15:15, mesmo após reduzir a modalidade.
  assert.equal((await salvar({ id, acao: 'arquivar' })).status, 302);
  assert.equal((await slots(id)).ok, false);
  assert.equal((await opcoes()).length, 5);
  assert.deepEqual(a.rows()[0], reserva);
  a.db.close();
  await a.db.init();
  assert.equal(listar().some(item => item.id === id), false);
  assert.deepEqual(a.rows()[0], reserva);
  assert.equal((await salvar({ id, ordem: '9' })).status, 302);
  assert.equal(listar().at(-1).id, id);
  for (const item of listar()) assert.equal((await salvar({ id: item.id, acao: 'arquivar' })).status, 302);
  assert.equal((await opcoes()).length, 0);
  assert.match(await (await a.request('/')).text(), /Não há modalidades disponíveis/);
});
