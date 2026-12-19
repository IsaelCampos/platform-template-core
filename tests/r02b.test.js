'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const bcrypt = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('R02-B: contratos defensivos em ambiente sintético', async t => {
  const a = await fixture();
  t.after(() => a.close());
  a.db.prepare('INSERT INTO usuarios (usuario,senha) VALUES (?,?)').run('r02b', bcrypt.hashSync('senha-sintetica', 4));
  const headers = cookie => ({ Cookie: cookie });
  const post = (url, cookie, values, extra = {}) => a.request(url, {
    method: 'POST', headers: { ...headers(cookie), ...extra }, body: new URLSearchParams(values),
  });
  let sessao;
  await t.test('rotas administrativas exigem sessão, inclusive ações e arquivos', async () => {
    assert.equal((await a.request('/admin/dashboard')).headers.get('location'), '/admin/login');
    assert.equal((await post('/admin/backups/criar', '', {})).headers.get('location'), '/admin/login');
    assert.equal((await a.request('/admin/comprovante/comp_fixture.pdf')).headers.get('location'), '/admin/login');
    assert.equal((await a.request('/admin/backups/download/20300107-100000-manual')).headers.get('location'), '/admin/login');
  });
  await t.test('login, cookie de desenvolvimento e renovação do identificador', async () => {
    const inicial = await a.formSession('/admin/login');
    assert(inicial.cookie && inicial.token);
    const errado = await post('/admin/login', inicial.cookie, { usuario: 'r02b', senha: 'incorreta', _csrf: inicial.token });
    assert.equal(errado.headers.get('location'), '/admin/login');
    const literal = await post('/admin/login', inicial.cookie, { usuario: "r02b' --", senha: 'senha-sintetica', _csrf: inicial.token });
    assert.equal(literal.headers.get('location'), '/admin/login');
    assert.equal(a.db.prepare('SELECT COUNT(*) n FROM usuarios').get().n, 1);
    const certo = await post('/admin/login', inicial.cookie, { usuario: 'r02b', senha: 'senha-sintetica', _csrf: inicial.token });
    const cookie = certo.headers.get('set-cookie');
    assert.match(cookie, /^blog_admin_sid=.*HttpOnly.*SameSite=Lax/i);
    assert.doesNotMatch(cookie, /; Secure/i);
    sessao = await a.formSession('/admin/dashboard', cookie.split(';')[0]);
    assert.notEqual(sessao.cookie, inicial.cookie);
    assert.notEqual(sessao.token, inicial.token);
    assert.equal((await a.request('/admin/dashboard', { headers: headers(inicial.cookie) })).status, 302);
  });
  await t.test('CSRF ausente, inválido, origem indevida e operação legítima', async () => {
    const url = '/admin/depoimentos/novo';
    assert.equal((await post(url, sessao.cookie, { texto: 'fixture' })).status, 403);
    assert.equal((await post(url, sessao.cookie, { texto: 'fixture', _csrf: '0'.repeat(64) })).status, 403);
    assert.equal((await post(url, sessao.cookie, { texto: 'fixture', _csrf: sessao.token }, { Origin: 'https://outro.example.test' })).status, 403);
    assert.equal((await post(url, sessao.cookie, { texto: 'fixture', _csrf: sessao.token }, { Origin: a.url })).status, 302);
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM depoimentos').get().n, 1);
  });
  await t.test('headers em HTML e CSS, sem HSTS local', async () => {
    for (const path of ['/', '/css/style.css']) {
      const res = await a.request(path);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.match(res.headers.get('content-security-policy'), /nonce-.*frame-ancestors 'self'/);
      assert.match(res.headers.get('content-security-policy'), /script-src-attr 'none'/);
      assert.equal(res.headers.get('strict-transport-security'), null);
    }
  });
  await t.test('upload validado, limite e comprovante privado', async () => {
    const enviar = (file, filename) => {
      const body = new FormData();
      for (const [k, v] of Object.entries({ nome: 'Fixture', email: 'p@example.test', telefone: '00000000000',
        data_consulta: '2030-01-08', horario: '14:00', tipo_atendimento: '60min' })) body.set(k, v);
      body.set('comprovante', new Blob([file], { type: 'application/pdf' }), filename);
      return a.request('/agendar', { method: 'POST', body });
    };
    assert.equal((await enviar('fixture-texto', 'fixture.pdf')).status, 400);
    assert.equal((await enviar(Buffer.alloc(5 * 1024 * 1024 + 1), 'fixture.pdf')).status, 413);
    assert.equal((await enviar('%PDF-1.7\n%%EOF', 'fixture.pdf')).status, 302);
    const [{ comprovante }] = a.rows();
    assert.equal((await a.request('/uploads/' + comprovante)).status, 404);
    const privado = await a.request('/admin/comprovante/' + comprovante, { headers: headers(sessao.cookie) });
    assert.equal(privado.status, 200);
    assert.match(privado.headers.get('content-disposition'), /^attachment/);
    assert.equal((await a.request('/admin/comprovante/nome-sem-extensao', { headers: headers(sessao.cookie) })).status, 404);
  });
  await t.test('webhooks recusam entrada sem autenticação antes de acionar gateway', async () => {
    let chamadas = 0;
    a.gateway(() => { chamadas++; throw new Error('não deveria consultar'); });
    assert.equal((await a.request('/webhooks/mercadopago?data.id=123', { method: 'POST' })).status, 401);
    assert.equal((await a.request('/webhooks/stripe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
    const ts = Date.now();
    const assinatura = '0'.repeat(64);
    assert.equal((await a.request('/webhooks/mercadopago?data.id=123', {
      method: 'POST', headers: { 'x-request-id': 'fixture', 'x-signature': `ts=${ts},v1=${assinatura}` },
    })).status, 401);
    assert.equal((await a.request('/webhooks/stripe', {
      method: 'POST', headers: { 'Content-Type': 'application/json',
        'Stripe-Signature': `t=${Math.floor(ts / 1000)},v1=${assinatura}` }, body: '{}',
    })).status, 400);
    assert.equal(chamadas, 0);
  });
  await t.test('texto armazenado renderiza como texto e editor mantém a lista permitida', async () => {
    const texto = '<strong>Fixture público</strong>';
    const resposta = await post('/contato', '', { nome: 'Fixture', email: 'fixture@example.test', mensagem: texto });
    assert.equal(resposta.status, 302);
    const mensagens = await a.formSession('/admin/mensagens', sessao.cookie);
    assert.match(mensagens.html, /&lt;strong&gt;Fixture público&lt;\/strong&gt;/);
    const artigo = await post('/admin/artigos/novo', sessao.cookie, {
      _csrf: sessao.token, titulo: 'Editor Fixture', tipo: 'editor',
      conteudo_html: '<p><strong>Texto</strong><fixture-element> exemplo</fixture-element></p>',
    });
    assert.equal(artigo.status, 302);
    const html = await (await a.request('/artigo/editor-fixture')).text();
    assert.match(html, /<strong>Texto<\/strong>/);
    assert.doesNotMatch(html, /<fixture-element>/);
  });
  await t.test('logout POST invalida a sessão e remove o cookie correto', async () => {
    assert.equal((await a.request('/admin/logout', { headers: headers(sessao.cookie) })).status, 404);
    const res = await post('/admin/logout', sessao.cookie, { _csrf: sessao.token });
    assert.equal(res.headers.get('location'), '/admin/login');
    assert.match(res.headers.get('set-cookie'), /^blog_admin_sid=;/);
    assert.equal((await a.request('/admin/dashboard', { headers: headers(sessao.cookie) })).status, 302);
  });
  await t.test('limite de login permanece ativo', async () => {
    const inicial = await a.formSession('/admin/login');
    for (let i = 0; i < 10; i++) await post('/admin/login', inicial.cookie, { usuario: 'fixture', senha: 'incorreta', _csrf: inicial.token });
    const pagina = await a.formSession('/admin/login', inicial.cookie);
    assert.match(pagina.html, /Muitas tentativas/);
  });
});

test('configuração de produção rejeita segredo inseguro e usa cookie Secure', () => {
  const script = `const assert=require('node:assert/strict');
  const { sessionOptions, headers, SESSION_MAX_AGE }=require('./middleware/security');
  const { autenticado }=require('./middleware/auth');
  assert.throws(sessionOptions);
  process.env.SESSION_SECRET=require('node:crypto').randomBytes(32).toString('hex');
  assert.equal(sessionOptions().cookie.secure,true);
  assert.equal(autenticado({ session: { adminId: 1, adminAuthenticatedAt: Date.now() - SESSION_MAX_AGE } }), false);
  for (const secure of [false,true]) {
    const sent={}; headers({secure},{locals:{},set:(key,value)=>Object.assign(sent,typeof key==='string'?{[key]:value}:key)},()=>{});
    assert.equal(Object.hasOwn(sent,'Strict-Transport-Security'),secure);
  }`;
  const resultado = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production', SESSION_SECRET: 'placeholder' },
  });
  assert.equal(resultado.status, 0, resultado.stderr);
});

test('entrada real de produção falha antes do banco com segredo inválido', () => {
  const dir = fs.mkdtempSync(path.join(process.env.R02A_TMP || os.tmpdir(), 'blog-r02b-start-'));
  try {
    fs.mkdirSync(path.join(dir, 'middleware'));
    fs.copyFileSync('server.js', path.join(dir, 'server.js'));
    fs.copyFileSync('middleware/security.js', path.join(dir, 'middleware/security.js'));
    fs.copyFileSync('middleware/auth.js', path.join(dir, 'middleware/auth.js'));
    const deps = path.resolve(process.env.R02B_DEPS || '.', 'node_modules');
    const resultado = spawnSync(process.execPath, [path.join(dir, 'server.js')], {
      cwd: dir, encoding: 'utf8', timeout: 5000, env: {
        ...process.env, NODE_ENV: 'production', NODE_PATH: deps, SESSION_SECRET: 'placeholder',
      },
    });
    assert.equal(resultado.status, 1);
    assert.match(resultado.stderr, /SESSION_SECRET/);
    assert.equal(fs.existsSync(path.join(dir, 'database')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
