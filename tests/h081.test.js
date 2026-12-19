'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashSync } = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const { fixture } = require('./r02a-fixture');

test('H08.1: rota administrativa, publicação, restauração e fallback da tipografia', async t => {
  const app = await fixture({ temaReal: true });
  t.after(() => app.close());
  const tipografia = app.load('lib/tipografia');
  const rota = '/admin/configuracoes/tipografia';
  const css = async (escopo = '') => {
    const res = await app.request('/css/tema.css' + escopo);
    assert.match(res.headers.get('cache-control'), /no-store/);
    return res.text();
  };
  const valores = Object.fromEntries(Object.entries({
    fonte_titulo: 'lora', fonte_texto: 'inter', peso_titulo: '600', peso_texto: '500', peso_botao: '600',
    escala_titulo: '110', escala_texto: '105', altura_linha: '180', espaco_titulo: '10',
  }).map(([key, value]) => ['tipografia_' + key, value]));
  app.config('cor_fundo', '#EFF4FA');
  app.config('cor_navy', '#13283B');
  app.config('site_nome', 'Conteúdo sintético');
  app.config('credencial_ficticia', 'não alterar');
  app.config('tipografia_fonte_titulo', 'valor legado inválido');
  assert.doesNotMatch(await css(), /--fonte-serif|url\('\/fonts/);

  app.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h081-fixture', hashSync('senha-fixture', 4));
  const inicial = await app.formSession('/admin/login');
  const entrada = await app.request('/admin/login', { method: 'POST', headers: { Cookie: inicial.cookie },
    body: new URLSearchParams({ _csrf: inicial.token, usuario: 'h081-fixture', senha: 'senha-fixture' }) });
  const cookie = entrada.headers.get('set-cookie').split(';')[0];
  const painel = await app.formSession('/admin/configuracoes?aba=7', cookie);
  assert.match(painel.html, /Tipografia/);
  assert.match(painel.html, /name="tipografia_fonte_titulo"/);
  const central = app.load('lib/central-aparencia');
  const publicar = async () => {
    const estado = central.ler();
    if (!estado.rascunho || !central.diferencas(estado.rascunho.configuracoes, estado.publicada).length) return;
    const resposta = await app.request('/admin/configuracoes/visual', {
      method: 'POST', headers: {Cookie:cookie},
      body: new URLSearchParams({_csrf:painel.token,revisao:estado.revisao,acao:'publicar',confirmar:'1'}),
    });
    assert.equal(resposta.status,302);
  };
  const enviar = (body, auth = cookie, token = painel.token) => app.request(rota, {
    method: 'POST', headers: auth ? { Cookie: auth } : {},
    body: new URLSearchParams({ _csrf: token, revisao: central.ler().revisao, ...body }),
  });
  assert.equal((await enviar(valores, null)).headers.get('location'), '/admin/login');
  assert.equal((await enviar(valores, cookie, 'invalido')).status, 403);
  const cfg = app.load('lib/agendamentos').getCfg;
  const padrao = Object.fromEntries(Object.entries(tipografia.campos).map(([campo, definicao]) =>
    ['tipografia_' + campo, definicao.padrao]));
  const expirarLimite = () => app.db.prepare("DELETE FROM rate_limits WHERE escopo='configuracao_admin'").run();
  for (const chave of tipografia.chaves) {
    expirarLimite();
    assert.equal((await enviar({ ...padrao, [chave]: valores[chave] })).status, 302, chave);
    assert.equal(central.ler().rascunho.configuracoes[chave], valores[chave]);
  }
  expirarLimite();
  assert.equal((await enviar(valores)).headers.get('location'), '/admin/configuracoes?aba=7#tipografia');
  await publicar();
  for (const chave of tipografia.chaves) assert.equal(cfg()[chave], valores[chave]);
  const publicado = await css();
  for (const esperado of ["'Lora'", "'Inter'", '--peso-titulo:600', '--peso-texto:500', '--peso-botao:600',
    '--escala-titulo:1.1', '--escala-texto:1.05', '--altura-texto:1.8', '--espaco-titulo:0.01em']) {
    assert(publicado.includes(esperado));
  }
  assert.equal((publicado.match(/@font-face/g) || []).length, 2);
  assert.doesNotMatch(await css('?escopo=admin'), /--peso-texto:|--escala-titulo:/);
  const antes = cfg();
  for (const [alteracao, rotulo] of [
    [{ tipografia_fonte_titulo: 'inexistente' }, 'Fonte dos títulos'],
    [{ tipografia_peso_titulo: '900' }, 'Peso dos títulos'],
    [{ tipografia_escala_titulo: '200' }, 'Escala dos títulos'],
    [{ tipografia_espaco_titulo: '0;}</style><script>alert(1)</script>' }, 'Espaçamento entre letras dos títulos'],
    [{ cor_fundo: '#000000' }, 'apenas os campos de Tipografia'],
  ]) {
    // Expira a cota sintética de configuração para validar cada caso separadamente.
    expirarLimite();
    const erro = await enviar({ ...valores, ...alteracao });
    assert.equal(erro.status, 400);
    assert.match(await erro.text(), new RegExp('role="alert"[^>]*>[^<]*' + rotulo));
    assert.deepEqual(cfg(), antes);
  }
  app.db.close();
  await app.db.init();
  assert.equal(await css(), publicado);
  const destino = path.join(app.base, 'snapshot-h081.sqlite');
  app.db.snapshot(destino);
  const snapshot = new DatabaseSync(destino, { readOnly: true });
  try {
    for (const chave of tipografia.chaves) {
      assert.equal(snapshot.prepare('SELECT valor FROM configuracoes WHERE chave=?').get(chave).valor, valores[chave]);
    }
  } finally {
    snapshot.close();
  }
  assert.equal((await enviar({ acao: 'restaurar' })).status, 400);
  assert.equal((await enviar({ acao: 'restaurar', confirmar: '1' })).status, 302);
  await publicar();
  assert.doesNotMatch(await css(), /--fonte-serif|--peso-titulo/);
  for (const chave of tipografia.chaves) assert.equal(cfg()[chave], padrao[chave]);
  for (const chave of ['cor_fundo', 'cor_navy', 'site_nome', 'credencial_ficticia', 'pix_chave']) {
    assert.equal(cfg()[chave], antes[chave]);
  }
});
