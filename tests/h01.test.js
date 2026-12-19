'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H01: credenciais administrativas são preservadas, substituídas e removidas explicitamente', async () => {
  const a = await fixture();
  try {
    a.db.prepare('INSERT INTO usuarios (usuario,senha) VALUES (?,?)').run('h01', bcrypt.hashSync('senha-sintetica', 4));
    const inicial = await a.formSession('/admin/login');
    const login = await a.request('/admin/login', {
      method: 'POST',
      headers: { Cookie: inicial.cookie },
      body: new URLSearchParams({ usuario: 'h01', senha: 'senha-sintetica', _csrf: inicial.token }),
    });
    const sessao = await a.formSession('/admin/configuracoes', login.headers.get('set-cookie').split(';')[0]);
    const multipart = async values => {
      const form = new FormData();
      Object.entries(values).forEach(([key, value]) => form.set(key, value));
      return a.request('/admin/configuracoes', { method: 'POST', headers: { Cookie: sessao.cookie }, body: form });
    };

    await multipart({ _csrf: sessao.token, site_nome: 'Nome atualizado', mercadopago_access_token: '' });
    assert.equal(a.db.prepare('SELECT valor FROM configuracoes WHERE chave=?').get('mercadopago_access_token').valor, 'synthetic');

    await multipart({ _csrf: sessao.token, site_nome: 'Nome atualizado', mercadopago_access_token: 'APP_USR-substituto-sintetico' });
    assert.equal(a.db.prepare('SELECT valor FROM configuracoes WHERE chave=?').get('mercadopago_access_token').valor, 'APP_USR-substituto-sintetico');

    const pagina = await a.request('/admin/configuracoes', { headers: { Cookie: sessao.cookie } });
    const html = await pagina.text();
    assert.doesNotMatch(html, /APP_USR-substituto-sintetico/);
    assert.match(html, /Mercado Pago — legado<\/h3>\s*<div class="credencial-item">\s*<p>Access Token: <strong>Configurado<\/strong>/);

    const removido = await a.request('/admin/configuracoes/credencial', {
      method: 'POST', headers: { Cookie: sessao.cookie },
      body: new URLSearchParams({ _csrf: sessao.token, acao: 'remover', chave: 'mercadopago_access_token' }),
    });
    assert.equal(removido.status, 302);
    assert.equal(removido.headers.get('location'), '/admin/configuracoes?aba=10');
    assert.equal(a.db.prepare('SELECT valor FROM configuracoes WHERE chave=?').get('mercadopago_access_token').valor, '');

    const senha = { senha_atual: 'senha-sintetica', nova_senha: 'nova-senha-fixture', confirmar_senha: 'nova-senha-fixture' };
    const trocar = dados => a.request('/admin/senha', {
      method: 'POST', headers: { Cookie: sessao.cookie }, body: new URLSearchParams(dados),
    });
    assert.equal((await trocar(senha)).status, 403);
    assert.equal((await trocar({ ...senha, _csrf: sessao.token, senha_atual: 'incorreta' })).headers.get('location'),
      '/admin/configuracoes?aba=10');
    const alterada = await trocar({ ...senha, _csrf: sessao.token });
    assert.equal(alterada.headers.get('location'), '/admin/configuracoes?aba=10');
    assert(bcrypt.compareSync(senha.nova_senha, a.db.prepare('SELECT senha FROM usuarios WHERE usuario=?').get('h01').senha));
  } finally { await a.close(); }
});

test('H01: teste de conexão Mercado Pago autentica sem criar cobrança e não expõe token', async () => {
  const a = await fixture();
  try {
    a.db.prepare('INSERT INTO usuarios (usuario,senha) VALUES (?,?)').run('h01b', bcrypt.hashSync('senha-sintetica', 4));
    a.config('mercadopago_access_token', 'APP_USR-teste-conexao');
    const inicial = await a.formSession('/admin/login');
    const login = await a.request('/admin/login', {
      method: 'POST', headers: { Cookie: inicial.cookie },
      body: new URLSearchParams({ usuario: 'h01b', senha: 'senha-sintetica', _csrf: inicial.token }),
    });
    const sessao = await a.formSession('/admin/configuracoes', login.headers.get('set-cookie').split(';')[0]);
    let chamada;
    a.gateway(async (url, options) => { chamada = { url, options }; return Response.json({ id: 123 }); });
    const resposta = await a.request('/admin/configuracoes/testar-integracao', {
      method: 'POST', headers: { Cookie: sessao.cookie },
      body: new URLSearchParams({ _csrf: sessao.token, provedor: 'mercadopago' }),
    });
    assert.equal(resposta.status, 302);
    assert.equal(resposta.headers.get('location'), '/admin/configuracoes?aba=10');
    assert.equal(chamada.url, 'https://api.mercadolibre.com/users/me');
    assert.equal(chamada.options.method, 'GET');
    assert.equal(chamada.options.headers.Authorization, 'Bearer APP_USR-teste-conexao');
    assert.equal(chamada.options.body, undefined);
  } finally { await a.close(); }
});
