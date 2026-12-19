'use strict';

const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const { test } = require('node:test');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H06.3: configuração, fila, webhooks e consentimento em SQLite isolado', async () => {
  const a = await fixture();
  const original = process.env.CREDENTIALS_ENCRYPTION_KEY;
  process.env.CREDENTIALS_ENCRYPTION_KEY = '86'.repeat(32);
  try {
    const cloud = a.load('lib/whatsapp-cloud');
    const fila = a.load('lib/whatsapp-fila');
    const plano = { modo: 'hibrido', phone_id: '12345', waba_id: '67890',
      access_token: 'token-fixture', app_secret: 'app-fixture', verify_token: 'verify-fixture' };
    for (const evento of Object.keys(cloud.EVENTOS)) {
      plano['ativo_' + evento] = '1';
      plano['modelo_' + evento] = 'aviso_' + evento;
      plano['idioma_' + evento] = 'pt_BR';
      plano['parametros_' + evento] = 'data,horario';
    }
    assert.equal(cloud.painel().modo, 'desativado');
    a.config('notificacoes_whatsapp_ativado', '1');
    assert.equal(cloud.painel().modo, 'manual');
    a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('fixture', hashSync('senha-fixture', 4));
    const login = await a.formSession('/admin/login');
    const post = (route, cookie, body) => a.request(route, { method: 'POST', headers: cookie ? { Cookie: cookie } : {}, body: new URLSearchParams(body) });
    const resposta = await post('/admin/login', login.cookie, { _csrf: login.token, usuario: 'fixture', senha: 'senha-fixture' });
    const admin = await a.formSession('/admin/configuracoes', resposta.headers.get('set-cookie').split(';')[0]);
    assert.equal((await post('/admin/configuracoes/whatsapp', null, plano)).headers.get('location'), '/admin/login');
    assert.equal((await post('/admin/configuracoes/whatsapp', admin.cookie, plano)).status, 403);
    assert.equal((await post('/admin/configuracoes/whatsapp', admin.cookie, { ...plano, _csrf: admin.token })).status, 302);
    assert.equal(cloud.painel().modo, 'hibrido');
    assert.equal(cloud.painel().pronto, false);
    const ciphertext = a.db.prepare("SELECT valor FROM wa_config WHERE chave='access_token'").get().valor;
    assert.match(ciphertext, /^enc:v1:/);
    const tela = await a.formSession('/admin/configuracoes', admin.cookie);
    assert.doesNotMatch(tela.html, /token-fixture|app-fixture|verify-fixture/);
    const semSegredos = { ...plano, access_token: '', app_secret: '', verify_token: '' };
    cloud.salvar({ ...semSegredos, modo: 'automatico' });
    assert.equal(cloud.painel().modo, 'automatico');
    assert.equal(a.db.prepare("SELECT valor FROM wa_config WHERE chave='access_token'").get().valor, ciphertext);

    const envios = [];
    let enviar = () => Response.json({ messages: [{ id: 'wamid.synthetic_' + envios.length }] });
    a.gateway(async (url, op) => {
      url = new URL(url);
      assert.equal(url.hostname, 'graph.facebook.com');
      assert.equal(op.headers.Authorization, 'Bearer token-fixture');
      if (op.method === 'POST') {
        envios.push(JSON.parse(op.body));
        return enviar();
      }
      if (url.pathname.endsWith('/phone_numbers')) return Response.json({ data: [{ id: '12345' }] });
      if (url.pathname.endsWith('/message_templates')) return Response.json({ data: [{
        name: url.searchParams.get('name'), language: 'pt_BR', status: 'APPROVED', category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Aviso para {{1}} às {{2}}.' }],
      }] });
      return Response.json({ id: '12345' });
    });
    assert.equal((await post('/admin/configuracoes/whatsapp/testar', admin.cookie, { _csrf: admin.token })).status, 302);
    assert.equal(envios.length, 0);
    const webhook = '/webhooks/whatsapp';
    assert.equal((await a.request(webhook + '?hub.mode=subscribe&hub.challenge=123&hub.verify_token=incorreto')).status, 403);
    assert.equal(await (await a.request(webhook + '?hub.mode=subscribe&hub.challenge=123&hub.verify_token=verify-fixture')).text(), '123');
    assert.equal(cloud.painel().pronto, true);

    assert.equal((await a.book({ telefone: '11911112222' })).status, 302);
    const semConsentimento = a.rows()[0].id;
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM wa_fila').get().n, 0);
    assert.equal((await a.book({ telefone: '11912345678', data_consulta: '2030-01-07', horario: '12:00', whatsapp_consentimento: '1' })).status, 302);
    const id = a.rows().find(row => row.id !== semConsentimento).id;
    const item = evento => a.db.prepare('SELECT * FROM wa_fila WHERE agendamento_id=? AND evento=? ORDER BY revisao DESC LIMIT 1').get(id, evento);
    assert.equal(item('recebido').estado, 'aguardando');
    a.db.close();
    await a.db.init();
    await Promise.all([fila.processar(), fila.processar()]);
    assert.equal(envios.length, 1);
    assert.equal(envios[0].type, 'template');
    assert.equal(envios[0].to, '5511912345678');
    assert.equal(envios[0].template.components[0].parameters[1].text, '12:00');
    assert.equal(item('recebido').estado, 'aceito');
    const webhookPost = async (value, segredo = 'app-fixture') => {
      const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [
        { id: '67890', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '12345' }, ...value } }] },
      ] });
      return a.request(webhook, { method: 'POST', body, headers: { 'Content-Type': 'application/json',
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', segredo).update(body).digest('hex') } });
    };
    const status = estado => ({ statuses: [{ id: 'wamid.synthetic_1', status: estado }] });
    assert.equal((await webhookPost(status('delivered'), 'errado')).status, 403);
    assert.equal((await webhookPost(status('read'))).status, 200);
    await webhookPost(status('sent'));
    await webhookPost(status('failed'));
    await webhookPost(status('read'));
    assert.equal(item('recebido').estado, 'lido');
    assert.match((await a.formSession('/admin/notificacoes?wa_estado=lido', admin.cookie)).html, /<td>Lido/);

    a.db.prepare("UPDATE agendamentos SET status='confirmado',payment_status='approved' WHERE id=?").run(id);
    assert.ok(item('pagamento'));
    assert.equal(item('confirmacao'), undefined);
    enviar = () => Response.json({ error: { code: 130429 } }, { status: 429 });
    await fila.processar();
    assert.equal(item('pagamento').estado, 'aguardando');
    assert.equal(item('pagamento').tentativas, 1);
    assert.equal(a.rows().find(row => row.id === id).payment_status, 'approved');
    await fila.processar();
    assert.equal(envios.length, 2);
    a.db.prepare("UPDATE wa_fila SET proxima=0 WHERE id=?").run(item('pagamento').id);
    cloud.set('pausa', 0);
    enviar = () => { throw new Error('timeout simulado'); };
    await fila.processar();
    assert.equal(item('pagamento').estado, 'indeterminado');
    await fila.processar();
    assert.equal(envios.length, 3);
    await webhookPost({ statuses: [{ id: 'wamid.late', status: 'delivered', biz_opaque_callback_data: item('pagamento').id }] });
    assert.equal(item('pagamento').estado, 'entregue');

    a.config('notificacoes_whatsapp_lembrete_minutos', '180');
    a.db.prepare("UPDATE agendamentos SET horario='14:00' WHERE id=?").run(id);
    assert.ok(item('reagendamento'));
    enviar = () => Response.json({ error: { code: 132000 } }, { status: 400 });
    await fila.processar();
    assert.equal(item('reagendamento').estado, 'falha');
    a.db.prepare("UPDATE agendamentos SET horario='11:00' WHERE id=?").run(id);
    await fila.processar();
    assert.equal(item('lembrete').estado, 'falha');
    a.db.prepare("UPDATE wa_fila SET estado='aguardando' WHERE id=?").run(item('lembrete').id);
    a.db.prepare("UPDATE agendamentos SET status='cancelado' WHERE id=?").run(id);
    assert.equal(item('lembrete').estado, 'cancelado');
    const cancelamento = item('cancelamento');
    assert.equal(cancelamento.estado, 'aguardando');

    const worker = () => promisify(execFile)(process.execPath, ['-e', `
      const path = require('node:path');
      Date.now = () => Number(process.env.FIXTURE_NOW);
      const local = name => require(path.join(process.env.FIXTURE_BASE, name));
      global.fetch = async () => {
        await new Promise(resolve => setTimeout(resolve, 100));
        console.log('mock POST');
        return Response.json({ messages: [{ id: 'wamid.worker' }] });
      };
      local('database/db').init().then(() => local('lib/whatsapp-fila').processar());
    `], { env: { ...process.env, FIXTURE_BASE: a.base, FIXTURE_NOW: String(Date.now()),
      NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') } });
    const resultados = await Promise.all([worker(), worker()]);
    assert.equal(resultados.filter(r => r.stdout.includes('mock POST')).length, 1);
    assert.equal(item('cancelamento').estado, 'aceito');

    await webhookPost({ messages: [{ from: '5511912345678', type: 'text', text: { body: 'SAIR' }, timestamp: String(Date.now() / 1000) }] });
    assert.ok(a.db.prepare('SELECT revogado FROM wa_consentimento WHERE id=?').get(id).revogado);
    const contagem = envios.length;
    a.db.prepare("UPDATE agendamentos SET status='confirmado',horario='11:00' WHERE id=?").run(id);
    await fila.processar();
    assert.equal(envios.length, contagem);
    a.db.prepare("UPDATE wa_fila SET estado='processando', lease=? WHERE id=?").run(Date.now() - 1, cancelamento.id);
    await fila.processar();
    assert.equal(item('cancelamento').estado, 'indeterminado');
    assert.equal(envios.length, contagem);
    assert.equal((await post('/admin/notificacoes/whatsapp/consentimento', admin.cookie,
      { _csrf: admin.token, id, acao: 'autorizar', confirmado: '1' })).status, 302);
    const consulta = a.rows().find(row => row.id === id);
    const assinatura = createHmac('sha256', process.env.ICS_SECRET)
      .update(JSON.stringify(['consulta/status', id, consulta.criado])).digest('hex').slice(0, 32);
    const statusUrl = '/consulta/status/' + id + '.' + assinatura;
    const publico = await a.formSession(statusUrl);
    assert.match(publico.html, /Parar notificações pelo WhatsApp/);
    const revogar = statusUrl + '/whatsapp/revogar';
    assert.equal((await post(revogar, publico.cookie, {})).status, 403);
    assert.equal((await post(revogar, publico.cookie, { _csrf: publico.token })).status, 303);
    assert.ok(a.db.prepare('SELECT revogado FROM wa_consentimento WHERE id=?').get(id).revogado);
    cloud.salvar({ ...semSegredos, remover_access_token: '1' });
    assert.equal(cloud.painel().pronto, false);
    assert.equal(cloud.carregar().access_token, '');
  } finally {
    await a.close();
    if (original === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = original;
  }
});
