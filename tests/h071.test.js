'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H07.1: exportações independentes, validação, persistência e isolamento das configurações', async t => {
  const a = await fixture();
  t.after(() => a.close());
  a.config('rs_instagram', 'http://legacy.example.test');
  a.config('notificacoes_whatsapp_template_lembrete', 'Lembrete {legado}');
  a.config('mercadopago_webhook_secret', 'segredo-apenas-fixture');
  a.config('google_calendar_credencial', 'credencial-sintetica-existente');
  a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h071', hashSync('senha-fixture', 4));
  const loginPage = await a.formSession('/admin/login');
  const login = await a.request('/admin/login', { method: 'POST', headers: { Cookie: loginPage.cookie },
    body: new URLSearchParams({ _csrf: loginPage.token, usuario: 'h071', senha: 'senha-fixture' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const { token } = await a.formSession('/admin/configuracoes', cookie);
  const salvar = (dados, aba = '8', endpoint = '') => {
    const body = new FormData();
    for (const [key, value] of Object.entries({ _csrf: token, _aba: aba, ...dados })) body.set(key, value);
    return a.request('/admin/configuracoes' + endpoint, { method: 'POST', headers: { Cookie: cookie }, body });
  };
  const ler = chave => a.db.prepare('SELECT valor FROM configuracoes WHERE chave=?').get(chave)?.valor;
  const chaves = ['nome', 'email', 'telefone'].map(campo => 'google_sheets_exportar_' + campo);
  const flags = valores => Object.fromEntries(chaves.map((chave, i) => [chave, valores[i]]));
  for (let i = 0; i < chaves.length; i++) {
    const selecao = chaves.map((_, j) => i === j ? '1' : '0');
    assert.equal((await salvar(flags(selecao))).headers.get('location'), '/admin/configuracoes?aba=8');
    assert.deepEqual(chaves.map(ler), selecao);
  }
  await salvar({ ...flags(['1', '1', '1']), google_sheets_ativado: '1' });
  a.db.close();
  await a.db.init();
  assert.deepEqual(chaves.map(ler), ['1', '1', '1']);
  const invalido = await salvar({ [chaves[0]]: '0', [chaves[1]]: 'true' });
  assert.equal(invalido.status, 400);
  assert.match(await invalido.text(), /role="alert"[^>]*>Campo Exportar E-mail/);
  assert.deepEqual(chaves.map(ler), ['1', '1', '1']);
  assert.equal((await salvar(flags(['0', '0', '0']))).status, 429);
  // Simula a janela seguinte no banco temporário; o limite real permanece ativo.
  a.db.prepare("DELETE FROM rate_limits WHERE escopo='configuracao_admin'").run();
  assert.equal((await salvar(flags(['0', '0', '0']))).status, 302);
  assert.deepEqual(chaves.map(ler), ['0', '0', '0']);
  assert.equal(ler('google_sheets_ativado'), '1');
  assert.equal(ler('rs_instagram'), 'http://legacy.example.test');
  const whatsapp = await salvar({ notificacoes_whatsapp_template_recebido: 'Olá, {{nome}}!', mercadopago_webhook_secret: '' }, '9');
  assert.equal(whatsapp.headers.get('location'), '/admin/configuracoes?aba=9');
  assert.equal(ler('notificacoes_whatsapp_template_recebido'), 'Olá, {{nome}}!');
  assert.equal(ler('mercadopago_webhook_secret'), 'segredo-apenas-fixture');
  assert.equal((await salvar({ notificacoes_whatsapp_template_recebido: '{{invalida}}' }, '9')).status, 400);
  const agenda = await a.request('/admin/configuracoes/calendar', { method: 'POST', headers: { Cookie: cookie },
    body: new URLSearchParams({ _csrf: token, acao: 'salvar', calendar_id: 'agenda@example.test', credencial: '' }) });
  assert.equal(agenda.headers.get('location'), '/admin/configuracoes#google-calendar');
  assert.equal(ler('google_calendar_id'), 'agenda@example.test');
  assert.equal(ler('google_calendar_credencial'), 'credencial-sintetica-existente');
});
