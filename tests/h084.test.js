'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashSync } = require('bcryptjs');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { fixture } = require('./r02a-fixture');

test('H08.4: presets, rascunhos, publicação, temas, prévias e portabilidade', async t => {
  const app = await fixture({ temaReal: true });
  t.after(() => app.close());
  const central = app.load('lib/central-aparencia');
  const base = '/admin/configuracoes/visual';
  app.config('cor_fundo', '#E2DCD2');
  app.config('site_nome', 'Nome público sintético');
  app.config('hero_foto', 'arte-sintetica.webp');
  app.config('pix_chave', 'CHAVE-EXCLUSIVA-DA-FIXTURE');
  const artigoAntes = await app.request('/');
  assert.match(await artigoAntes.text(), /Nome público sintético/);
  assert.match(await (await app.request('/css/tema.css')).text(), /#E2DCD2/);
  assert.equal((await app.request(base + '/previa')).status, 302);

  app.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h084', hashSync('senha-fixture', 4));
  const entrada = await app.formSession('/admin/login');
  const autenticado = await app.request('/admin/login', {method:'POST', headers:{Cookie:entrada.cookie},
    body:new URLSearchParams({_csrf:entrada.token,usuario:'h084',senha:'senha-fixture'})});
  const cookie = autenticado.headers.get('set-cookie').split(';')[0];
  const painel = await app.formSession('/admin/configuracoes?aba=7', cookie);
  assert(painel.token, painel.html.slice(0, 180));
  assert.match(painel.html, /Central de aparência/);
  const post = (rota, campos, revisao = central.ler().revisao, token = painel.token) => app.request(rota, {
    method:'POST', headers:{Cookie:cookie}, body:new URLSearchParams({_csrf:token,revisao,...campos}),
  });
  const acao = (campo, extras = {}, revisao, token) => post(base, {acao:campo,...extras}, revisao, token);
  const aplicar = (id, preservar = '0') => acao('aplicar', {origem:'preset',id,preservar,confirmar:'1'});
  const confirmar = {confirmar:'1'};

  assert.equal((await acao('criar', {}, undefined, 'invalido')).status, 403);
  const revisaoInicial = central.ler().revisao;
  assert.equal((await acao('criar')).status, 302);
  assert.equal((await acao('descartar', confirmar, revisaoInicial)).status, 409);
  for (const id of Object.keys(central.presets)) {
    const resultado = await aplicar(id);
    assert.equal(resultado.status,302, (await resultado.text()).slice(0,160));
    assert.deepEqual(central.ler().rascunho.configuracoes, central.presets[id].configuracoes);
    assert.equal(central.ler().publicada.cor_fundo, '#E2DCD2');
  }
  const guardado = central.ler().rascunho.configuracoes.cor_fundo;
  assert.equal((await aplicar('editorial','1')).status, 302);
  assert.equal(central.ler().rascunho.configuracoes.cor_fundo, guardado);
  assert.equal((await aplicar('sofisticado')).status, 302);
  const hero = '/admin/configuracoes/aparencia/hero';
  assert.equal((await post(hero, {aparencia_hero_modelo:'invertido'})).status, 302);
  assert.equal((await post(hero, {aparencia_hero_modelo:'<script>'})).status, 400);
  assert.equal((await post(hero, {aparencia_hero_modelo:'original', revisao:'antiga'})).status, 409);
  assert.equal(central.ler().rascunho.configuracoes.aparencia_hero_modelo,'invertido');
  assert.equal((await acao('salvar-edicao',{campos:JSON.stringify({aparencia_hero_modelo:'centralizado',depoimentos_modelo:'focus'})})).status,302);
  assert.equal(central.ler().rascunho.configuracoes.depoimentos_modelo,'focus');
  assert.match(await (await app.request('/')).text(), /data-hero-modelo="original"/);
  const legado = await post('/admin/configuracoes', {_aba:'6',cor_fundo:'#181B20'});
  assert.equal(legado.status,302);
  assert.equal(central.ler().publicada.cor_fundo,'#E2DCD2');
  assert.equal(central.ler().rascunho.configuracoes.cor_fundo,'#181B20');

  for (const [pagina, marcador] of Object.entries({inicio:'hero-titulo',blog:'blog-cabecalho',artigo:'artigo-corpo',agendamento:'modalidade_visual'})) {
    const previa = await app.request(base + '/previa?pagina=' + pagina, {headers:{Cookie:cookie}});
    const html = await previa.text();
    assert.equal(previa.status, 200, pagina + ' ' + html.slice(0,180));
    assert.match(previa.headers.get('cache-control'), /no-store/);
    assert.match(previa.headers.get('content-security-policy'), /form-action 'none'/);
    assert.match(previa.headers.get('x-robots-tag'), /noindex/);
    assert.match(html, new RegExp(marcador));
    assert.match(html, /#181B20/);
    assert.doesNotMatch(html, /CHAVE-EXCLUSIVA|Nome público sintético/);
  }

  assert.equal((await acao('salvar-tema',{nome:'Meu tema',descricao:'Rascunho visual'})).status,302);
  const original = central.ler().temas[0];
  assert.equal((await acao('duplicar',{id:original.id,nome:'Cópia'})).status,302);
  const copia=central.ler().temas[0].id;
  assert.equal((await acao('renomear',{id:copia,nome:'Renomeado'})).status,302);
  assert.equal((await acao('atualizar',{id:copia,...confirmar})).status,302);
  assert.equal((await acao('excluir',{id:copia})).status,400);
  assert.equal((await acao('excluir',{id:copia,...confirmar})).status,302);
  assert.equal((await acao('excluir',{id:'original',...confirmar})).status,404);
  const exportado = await app.request(base + '/exportar/tema/' + original.id, {headers:{Cookie:cookie}});
  const json = await exportado.text();
  assert.equal(exportado.status,200);
  assert.match(exportado.headers.get('content-disposition'), /tema-visual.json/);
  assert.deepEqual(Object.keys(JSON.parse(json)),['formato','nome','descricao','configuracoes']);
  assert.doesNotMatch(json,/pix|senha|Nome público sintético/);
  const antesImportar = central.ler();
  assert.equal((await acao('revisar-importacao',{json})).status,200);
  assert.deepEqual(central.ler(),antesImportar);
  for (const [invalido, status] of [
    ['{',400],['A'.repeat(17000),413],
    [JSON.stringify({...JSON.parse(json),formato:2}),400],
    [JSON.stringify({...JSON.parse(json),css:'body{}'}),400],
    [JSON.stringify({...JSON.parse(json),configuracoes:{...original.configuracoes,cor_texto:'url(https://example.invalid)'}}),400],
  ]) assert.equal((await acao('revisar-importacao',{json:invalido})).status,status);
  assert.equal((await acao('importar',{json,destino:'tema',...confirmar})).status,302);
  assert.equal(central.ler().publicada.cor_fundo,'#E2DCD2');

  const antes = central.ler();
  app.db.exec("CREATE TRIGGER falha_visual BEFORE INSERT ON configuracoes WHEN NEW.chave='cor_texto' BEGIN SELECT RAISE(ABORT,'falha sintética'); END");
  assert.notEqual((await acao('publicar',confirmar)).status,302);
  assert.deepEqual(central.ler(),antes);
  app.db.exec('DROP TRIGGER falha_visual');
  assert.equal((await acao('publicar',confirmar)).status,302);
  const publicado = central.ler();
  assert.equal(publicado.publicada.cor_fundo,'#181B20');
  assert.equal(publicado.historico.length,2);
  assert.equal(publicado.historico[1].configuracoes.cor_fundo,'#E2DCD2');
  assert.equal(publicado.rascunho,null);
  assert.match(await (await app.request('/css/tema.css')).text(), /#181B20/);
  assert.match(await (await app.request('/')).text(), /Nome público sintético/);
  assert.equal(app.load('lib/agendamentos').getCfg().pix_chave,'CHAVE-EXCLUSIVA-DA-FIXTURE');
  assert.equal(app.load('lib/agendamentos').getCfg().hero_foto,'arte-sintetica.webp');
  assert.equal((await acao('aplicar',{origem:'versao',id:publicado.historico[1].id,...confirmar})).status,302);
  assert.equal((await acao('publicar',confirmar)).status,302);
  const restaurado = central.ler();
  assert.equal(restaurado.historico.length,3);
  assert.equal(restaurado.publicada.cor_fundo,'#E2DCD2');
  app.db.close();
  await app.db.init();
  assert.deepEqual(central.ler(),restaurado);
  assert.equal(app.rows().length,0);

  const editarEmOutroProcesso = revisao => new Promise((resolve,reject) => {
    const script = "const db=require('./database/db'); const c=require('./lib/central-aparencia'); db.init().then(()=>{try{c.editar(process.argv[1],{aparencia_hero_modelo:'centralizado'});}catch(e){process.exitCode=e.status===409?9:1;}finally{db.close();}});";
    const filho=spawn(process.execPath,['-e',script,revisao],{cwd:app.base,env:{...process.env,DATABASE_PATH:path.join(app.base,'database','blog.db')},stdio:'ignore'});
    filho.once('error',reject); filho.once('exit',resolve);
  });
  assert.deepEqual((await Promise.all([editarEmOutroProcesso(restaurado.revisao),editarEmOutroProcesso(restaurado.revisao)])).sort(),[0,9]);
  assert.equal(central.ler().rascunho.configuracoes.aparencia_hero_modelo,'centralizado');
  assert.equal(central.ler().publicada.aparencia_hero_modelo,'original');
});
