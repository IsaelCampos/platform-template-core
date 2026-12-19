'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H08.3: opções públicas persistem, restauram por grupo e rejeitam entradas inválidas', async t => {
  const app = await fixture({ temaReal: true });
  t.after(() => app.close());
  const { categorias, chave, ler } = app.load('lib/aparencia');
  const { getCfg } = app.load('lib/agendamentos');
  const grupos = Object.keys(categorias).slice(2);
  const html = async () => (await app.request('/')).text();
  for (const grupo of grupos) {
    for (const [campo, { padrao }] of Object.entries(categorias[grupo].campos)) {
      assert.match(await html(), new RegExp('data-' + grupo + '-' + campo + '="' + padrao + '"'));
    }
  }
  const protegidas = {
    aparencia_botoes_primario: 'suave', aparencia_cartoes_modelo: 'premium',
    tipografia_fonte_texto: 'inter', site_nome: 'Conteúdo sintético',
    cor_fundo: '#18222D', artigos_modelo: 'gallery', depoimentos_modelo: 'stack',
  };
  for (const [campo, valor] of Object.entries(protegidas)) app.config(campo, valor);

  app.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h083', hashSync('senha-fixture', 4));
  const login = await app.formSession('/admin/login');
  const auth = await app.request('/admin/login', {method: 'POST', headers: {Cookie: login.cookie},
    body: new URLSearchParams({_csrf: login.token, usuario: 'h083', senha: 'senha-fixture'})});
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const painel = await app.formSession('/admin/configuracoes?aba=7', cookie);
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
  const enviar = (grupo, dados, token = painel.token, sessao = cookie) => app.request('/admin/configuracoes/aparencia/' + grupo, {
    method: 'POST', headers: sessao ? {Cookie: sessao} : {},
    body: new URLSearchParams({_csrf: token, revisao: central.ler().revisao, ...dados}),
  });
  const defaultHero = {aparencia_hero_modelo: 'original'};
  assert.equal((await enviar('hero', defaultHero, painel.token, null)).headers.get('location'), '/admin/login');
  assert.equal((await enviar('hero', defaultHero, 'inválido')).status, 403);
  for (const grupo of grupos) {
    const campos = Object.entries(categorias[grupo].campos);
    const opcoes = campos.map(([, campo]) => Object.keys(campo.opcoes));
    assert.match(painel.html, new RegExp('id="configuracoes-' + grupo + '"'));
    for (let i = 0; i < Math.max(...opcoes.map(lista => lista.length)); i++) {
      const dados = Object.fromEntries(campos.map(([campo], j) => [
        chave(grupo, campo), opcoes[j][i % opcoes[j].length],
      ]));
      const res = await enviar(grupo, dados);
      assert.equal(res.status, 302, grupo);
      assert.equal(res.headers.get('location'), '/admin/configuracoes?aba=7#' + grupo);
      for (const [campo] of campos) assert.equal(central.ler().rascunho.configuracoes[chave(grupo,campo)], dados[chave(grupo,campo)]);
    }
  }

  await publicar();
  const salvo = getCfg();
  for (const [grupo, dados] of [
    ['hero', {aparencia_hero_modelo: 'constructor'}],
    ['hero', {aparencia_hero_modelo: 'original', cor_fundo: '#000000'}],
    ['hero', {aparencia_hero_modelo: '"><script>alert(1)</script>'}],
    ['espacos', {...Object.fromEntries(Object.entries(ler(salvo, 'espacos')).map(([campo, valor]) =>
      [chave('espacos', campo), valor])), aparencia_espacos_largura: '9999'}],
  ]) {
    const res = await enviar(grupo, dados);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /selecione uma opção válida|Envie apenas os campos/);
    assert.deepEqual(getCfg(), salvo);
  }
  app.db.close();
  await app.db.init();
  assert.deepEqual(getCfg(), salvo);
  assert.match((await app.request('/css/tema.css')).headers.get('cache-control'), /no-store/);
  for (const grupo of grupos) {
    assert.equal((await enviar(grupo, {acao: 'restaurar'})).status, 400);
    const antes = central.ler().rascunho?.configuracoes || central.ler().publicada;
    assert.equal((await enviar(grupo, {acao: 'restaurar', confirmar: '1'})).status, 302);
    const depois = central.ler().rascunho.configuracoes;
    for (const [campo, valor] of Object.entries(antes)) {
      if (campo.startsWith('aparencia_' + grupo + '_')) assert.equal(depois[campo], central.original[campo]);
      else if (campo !== 'config_version') assert.equal(depois[campo], valor);
    }
  }
  await publicar();
  for (const [campo, valor] of Object.entries(protegidas)) assert.equal(getCfg()[campo], valor);
});
