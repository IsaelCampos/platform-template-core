'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H08.2: aparência isolada, validada e persistida pelos formulários', async t => {
  const app = await fixture({ temaReal: true });
  t.after(() => app.close());
  const { categorias, chave } = app.load('lib/aparencia');
  const cfg = app.load('lib/agendamentos').getCfg;
  const valores = grupo => Object.fromEntries(Object.entries(categorias[grupo].campos)
    .map(([campo, { padrao }]) => [chave(grupo, campo), padrao]));
  const publico = async () => (await app.request('/')).text();
  assert.match(await publico(), /data-botoes-primario="original".*data-cartoes-modelo="classico"/);
  app.config('aparencia_cartoes_modelo', 'inválido');
  assert.match(await publico(), /data-cartoes-modelo="classico"/);
  app.config('tipografia_fonte_texto', 'inter');
  app.config('cor_fundo', '#EFEAFE');
  app.config('site_nome', 'Conteúdo sintético');
  const foraDoEscopo = ['tipografia_fonte_texto', 'cor_fundo', 'site_nome', 'pix_chave', 'pagamento_provedor'];
  const anteriores = foraDoEscopo.map(campo => cfg()[campo]);
  app.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h082-fixture', hashSync('senha-fixture', 4));
  const entrada = await app.formSession('/admin/login');
  const auth = await app.request('/admin/login', { method: 'POST', headers: { Cookie: entrada.cookie },
    body: new URLSearchParams({ _csrf: entrada.token, usuario: 'h082-fixture', senha: 'senha-fixture' }) });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const painel = await app.formSession('/admin/configuracoes?aba=7', cookie);
  assert.match(painel.html, /name="aparencia_botoes_primario"/);
  assert.match(painel.html, /name="aparencia_cartoes_modelo"/);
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
  const enviar = (grupo, dados, sessao = cookie, token = painel.token) => app.request('/admin/configuracoes/aparencia/' + grupo, {
    method: 'POST', headers: sessao ? { Cookie: sessao } : {},
    body: new URLSearchParams({ _csrf: token, revisao: central.ler().revisao, ...dados }),
  });
  assert.equal((await enviar('botoes', valores('botoes'), null)).headers.get('location'), '/admin/login');
  assert.equal((await enviar('botoes', valores('botoes'), cookie, 'inválido')).status, 403);
  for (const estilo of Object.keys(categorias.botoes.campos.primario.opcoes)) {
    const dados = { ...valores('botoes'), aparencia_botoes_primario: estilo, aparencia_botoes_secundario: estilo,
      aparencia_botoes_raio: '24', aparencia_botoes_borda: '3', aparencia_botoes_espaco: '32' };
    assert.equal((await enviar('botoes', dados)).status, 302);
    await publicar();
    assert.match(await publico(), new RegExp('data-botoes-primario="' + estilo + '"'));
  }
  for (const modelo of Object.keys(categorias.cartoes.campos.modelo.opcoes)) {
    assert.equal((await enviar('cartoes', { ...valores('cartoes'), aparencia_cartoes_modelo: modelo })).status, 302);
    await publicar();
    assert.match(await publico(), new RegExp('data-cartoes-modelo="' + modelo + '"'));
  }
  const salvo = cfg();
  for (const alteracao of [
    { aparencia_botoes_primario: 'constructor' },
    { aparencia_botoes_borda: '999' },
    { aparencia_botoes_raio: '0;}<script>alert(1)</script>' },
    { cor_fundo: '#000000' },
  ]) {
    const res = await enviar('botoes', { ...valores('botoes'), ...alteracao });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /role="alert"/);
    assert.deepEqual(cfg(), salvo);
  }
  app.db.close();
  await app.db.init();
  assert.deepEqual(cfg(), salvo);
  const tema = await app.request('/css/tema.css');
  assert.match(tema.headers.get('cache-control'), /no-store/);
  assert.match(await tema.text(), /--acao-raio:24px/);
  const arquivo = path.join(app.base, 'aparencia-sintetica.sqlite');
  app.db.snapshot(arquivo);
  const snapshot = new DatabaseSync(arquivo, { readOnly: true });
  try {
    assert.deepEqual(snapshot.prepare("SELECT chave,valor FROM configuracoes WHERE chave GLOB 'aparencia_*' ORDER BY chave").all()
      .map(({ chave, valor }) => [chave, valor]), Object.entries(salvo).filter(([chave]) => chave.startsWith('aparencia_')).sort());
  } finally {
    snapshot.close();
  }

  assert.equal((await enviar('cartoes', { acao: 'restaurar' })).status, 400);
  assert.equal((await enviar('cartoes', { acao: 'restaurar', confirmar: '1' })).status, 302);
  await publicar();
  assert.equal(cfg().aparencia_botoes_primario, 'editorial');
  assert.match(await publico(), /data-cartoes-modelo="classico"/);
  assert.equal((await enviar('cartoes', { ...valores('cartoes'), aparencia_cartoes_modelo: 'horizontal' })).status, 302);
  assert.equal((await enviar('botoes', { acao: 'restaurar', confirmar: '1' })).status, 302);
  await publicar();
  assert.match(await publico(), /data-botoes-primario="original".*data-cartoes-modelo="horizontal"/);
  assert.deepEqual(foraDoEscopo.map(campo => cfg()[campo]), anteriores);
  app.db.prepare("UPDATE rate_limits SET total=60 WHERE escopo='aparencia_admin'").run();
  const limite = await enviar('botoes', valores('botoes'));
  assert.equal(limite.status, 429);
  assert.match(await limite.text(), /Muitas alterações de aparência/);
});
