'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

const rota = '/admin/configuracoes/modalidades';
const nova = { titulo: 'Consulta sintética', descricao: 'Descrição sintética', minutos: '40', ordem: '8', valor: '150,00', ativo: '1' };

async function login(app, usuario) {
  app.db.prepare('INSERT OR IGNORE INTO usuarios(usuario,senha) VALUES (?,?)').run(usuario, hashSync('senha-fixture', 4));
  const entrada = await app.formSession('/admin/login');
  const res = await app.request('/admin/login', { method: 'POST', headers: { Cookie: entrada.cookie },
    body: new URLSearchParams({ _csrf: entrada.token, usuario, senha: 'senha-fixture' }) });
  assert.equal(res.headers.get('location'), '/admin/dashboard');
  return app.formSession('/admin/configuracoes?aba=2', res.headers.get('set-cookie').split(';')[0]);
}

function postar(app, sessao, dados, destino = rota) {
  return app.request(destino, { method: 'POST', headers: sessao ? { Cookie: sessao.cookie } : {},
    body: new URLSearchParams({ _csrf: sessao?.token || '', ...dados }) });
}

const catalogo = app => app.load('lib/modalidades').listar(app.load('lib/agendamentos').getCfg());

test('H07.3: 20 cadastros, edições, escopos independentes, prazo e rascunho em HTTP 429', async t => {
  const app = await fixture({ limitar: true });
  t.after(() => app.close());
  const ana = await login(app, 'ana');
  const bia = await login(app, 'bia');
  const outroLoginAna = await login(app, 'ana');
  const contarPublicas = async () => ((await (await app.request('/')).text()).match(/data-tipo="[^"]+"/g) || []).length;
  // Esgota o escopo antigo com configurações válidas, no mesmo IP.
  for (let i = 0; i < 5; i++) assert.equal((await postar(app, ana, { _aba: '8', google_sheets_ativado: '0' }, '/admin/configuracoes')).status, 302);
  assert.equal((await postar(app, ana, { _aba: '8' }, '/admin/configuracoes')).status, 429);
  for (let i = 1; i <= 20; i++) {
    assert.equal((await postar(app, ana, { ...nova, titulo: 'Consulta ' + i })).status, 302);
    if (i === 10 || i === 20) assert.equal(await contarPublicas(), i + 4);
  }
  const adicionadas = catalogo(app).filter(item => item.titulo.startsWith('Consulta '));
  for (const [i, item] of adicionadas.entries()) {
    assert.equal((await postar(app, ana, { ...nova, id: item.id, titulo: 'Editada ' + i, ordem: String(30 - i) })).status, 302);
  }
  assert.equal(catalogo(app).at(-1).id, adicionadas[0].id);
  const id = adicionadas[0].id;
  for (const [acao, ativo, arquivado] of [
    ['desativar', false, false], ['ativar', true, false], ['arquivar', false, true],
    ['restaurar', false, false], ['ativar', true, false],
  ]) {
    assert.equal((await postar(app, ana, { id, acao })).status, 302);
    const item = catalogo(app).find(item => item.id === id);
    assert.deepEqual([item.ativo, !!item.arquivado], [ativo, arquivado]);
  }
  for (let i = 45; i < 60; i++) assert.equal((await postar(app, ana, { id, acao: 'ativar' })).status, 302);
  const res = await postar(app, outroLoginAna, { ...nova, titulo: 'Rascunho preservado' });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '900');
  assert.match(await res.text(), /role="alert">Muitas alterações no catálogo.*15 min.*value="Rascunho preservado"/s);
  assert.equal((await postar(app, bia, { ...nova, titulo: 'Outro administrador' })).status, 302);
  for (let i = 0; i < app.load('middleware/rateLimiter').agendamentoMax; i++) {
    assert.notEqual((await app.book({ tipo_atendimento: 'inexistente' })).status, 429);
  }
  const publico = await app.book();
  assert.equal(publico.status, 429);
  assert.equal(publico.headers.get('retry-after'), '3600');
  for (let i = 0; i < 60; i++) assert.notEqual((await app.request('/api/slots')).status, 429);
  assert.equal((await app.request('/api/slots')).status, 429);
  app.db.close();
  await app.db.init();
  assert.equal(await contarPublicas(), 25);
  assert.equal((await postar(app, ana, nova)).status, 429);
  app.db.prepare("UPDATE rate_limits SET expira=? WHERE escopo='modalidades_admin'").run(Date.now());
  assert.equal((await postar(app, ana, nova)).status, 302);
});

test('H07.3: exclusão confirmada, autorização, dependências e concorrência entre processos', async t => {
  const app = await fixture();
  t.after(() => app.close());
  const sessao = await login(app, 'admin-h073');
  const criar = async titulo => {
    assert.equal((await postar(app, sessao, { ...nova, titulo })).status, 302);
    return catalogo(app).find(item => item.titulo === titulo).id;
  };
  const remover = (id, auth = sessao) => postar(app, auth, { id, acao: 'excluir', confirmar: '1' });
  const descartavel = await criar('Sem histórico');
  assert.equal((await remover(descartavel, null)).status, 302);
  const semCsrf = await remover(descartavel, { ...sessao, token: '' });
  assert.equal(semCsrf.status, 403);
  assert.equal((await app.request(rota + '?acao=excluir&id=' + descartavel, { headers: { Cookie: sessao.cookie } })).status, 302);
  assert.equal((await postar(app, sessao, { id: descartavel, acao: 'excluir' })).status, 400);
  assert(catalogo(app).some(item => item.id === descartavel));
  assert.equal((await remover(descartavel)).status, 302);
  assert.equal((await remover('30min')).status, 302);

  const aguardando = await criar('Exclusão vence');
  const original = app.calendar.consultarOcupacao;
  const outroProcesso = (id, acao) => execFileSync(process.execPath, ['-e', `
    const load = name => require(require('node:path').join(process.env.FIXTURE_BASE, name));
    const db = load('database/db');
    db.init().then(() => {
      if (process.env.ACAO_H073 === 'excluir') {
        const erro = db.transacao(() => load('lib/modalidades').salvar(load('lib/agendamentos').getCfg(),
          process.env.ID_H073, { acao: 'excluir', confirmar: '1' }));
        process.stdout.write(erro || 'excluída');
      } else {
        db.prepare(\`INSERT INTO agendamentos(nome,email,telefone,data_consulta,horario,tipo_atendimento,status)
          VALUES ('Teste','teste@example.test','123','2030-01-08','14:00',?,'pendente')\`).run(process.env.ID_H073);
      }
      db.close();
    }).catch(err => { console.error(err); process.exitCode = 1; });
  `], { env: { ...process.env, FIXTURE_BASE: app.base, ID_H073: id, ACAO_H073: acao,
    NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') }, encoding: 'utf8', timeout: 10000 });
  app.calendar.consultarOcupacao = async () => {
    assert.equal(outroProcesso(aguardando, 'excluir'), 'excluída');
    return [];
  };
  await app.book({ tipo_atendimento: aguardando });
  app.calendar.consultarOcupacao = original;
  assert.equal(app.rows().length, 0);
  assert(!catalogo(app).some(item => item.id === aguardando));

  const vinculado = await criar('Reserva vence');
  assert.equal((await app.book({ tipo_atendimento: vinculado })).status, 302);
  const [reserva] = app.rows();
  assert.equal(reserva.tipo_atendimento, vinculado);
  assert.match(outroProcesso(vinculado, 'excluir'), /possui vínculos/);
  const outroVinculado = await criar('Reserva do segundo processo');
  outroProcesso(outroVinculado, 'reservar');
  const bloquear = async id => {
    const res = await remover(id);
    assert.equal(res.status, 400);
    assert.match(await res.text(), /role="alert">Esta modalidade possui vínculos/);
  };
  await bloquear(outroVinculado);
  for (const status of ['pendente', 'confirmado', 'cancelado']) {
    app.db.prepare(`UPDATE agendamentos SET status=?, payment_external_id='ORDER-TESTE',
      calendar_event_id='CAL-TESTE', payment_status='checkout_criado' WHERE id=?`).run(status, reserva.id);
    await bloquear(vinculado);
  }
  assert.equal((await postar(app, sessao, { id: vinculado, acao: 'arquivar' })).status, 302);
  assert.equal(app.rows()[0].payment_external_id, 'ORDER-TESTE');
  assert.equal(app.rows()[0].calendar_event_id, 'CAL-TESTE');
  app.db.prepare('DELETE FROM agendamentos WHERE id=?').run(reserva.id);
  app.db.close();
  await app.db.init();
  await bloquear(vinculado);
  assert.equal(catalogo(app).find(item => item.id === vinculado).arquivado, true);
  assert(!catalogo(app).some(item => [descartavel, '30min'].includes(item.id)));
});
