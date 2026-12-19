'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./r02a-fixture');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');

function inserir(a, extra = {}) {
  const base = { nome: 'Paciente H04', email: 'h04@example.test', telefone: '19999999999', data: '2030-01-08', hora: '14:00', tipo: '30min', status: 'confirmado', payment: 'approved' };
  const v = { ...base, ...extra };
  return Number(a.db.prepare(`INSERT INTO agendamentos (nome,email,telefone,data_consulta,horario,tipo_atendimento,status,payment_provider,payment_status) VALUES (?,?,?,?,?,?,?,?,?)`).run(v.nome, v.email, v.telefone, v.data, v.hora, v.tipo, v.status, 'mercadopago', v.payment).lastInsertRowid);
}

test('H04: arquivamento preserva consulta e pagamento e permite restaurar visibilidade', async () => {
  const a = await fixture();
  try {
    const id = inserir(a);
    const service = a.load('lib/agendamentos');
    assert.equal(service.arquivarAgendamento(id).ok, true);
    assert.ok(a.db.prepare('SELECT arquivado_em FROM agendamentos WHERE id=?').get(id).arquivado_em);
    assert.equal(a.db.prepare('SELECT status,payment_status FROM agendamentos WHERE id=?').get(id).status, 'confirmado');
    assert.equal(service.arquivarAgendamento(id, false).ok, true);
    assert.equal(a.db.prepare('SELECT arquivado_em FROM agendamentos WHERE id=?').get(id).arquivado_em, null);
  } finally { await a.close(); }
});

test('H04: reagendamento valida disponibilidade, preserva pagamento, registra histórico e atualiza evento uma vez', async () => {
  const a = await fixture();
  try {
    const id = inserir(a, { hora: '14:00' });
    a.db.prepare('UPDATE agendamentos SET calendar_event_id=? WHERE id=?').run('evento-h04', id);
    const chamadas = [];
    a.calendar.atualizarEventoPsicologo = async (ag, _cfg, eventId) => { chamadas.push([ag.data_consulta, ag.horario, eventId]); return { ok: true, eventId }; };
    const service = a.load('lib/agendamentos');
    const r = await service.reagendarAgendamento(id, '2030-01-08', '15:00', {});
    assert.equal(r.ok, true);
    assert.deepEqual(chamadas, [['2030-01-08', '15:00', 'evento-h04']]);
    assert.deepEqual(a.db.prepare('SELECT data_consulta,horario,payment_status FROM agendamentos WHERE id=?').get(id), { data_consulta: '2030-01-08', horario: '15:00', payment_status: 'approved' });
    assert.equal(a.db.prepare("SELECT tipo FROM agendamento_historico WHERE agendamento_id=?").get(id).tipo, 'reagendamento');
    assert.equal(a.db.prepare("SELECT evento FROM whatsapp_efeitos WHERE agendamento_id=?").get(id).evento, 'reagendamento');
    assert.equal((await service.reagendarAgendamento(id, '2030-01-08', '15:00', {})).ok, true);
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM agendamento_historico WHERE agendamento_id=?').get(id).n, 1);
    assert.equal((await service.reagendarAgendamento(id, '2030-01-08', '16:00', {})).ok, false);
  } finally { await a.close(); }
});

test('H04: reagendamento não permitido para cancelado ou pagamento indeterminado', async () => {
  const a = await fixture();
  try {
    const service = a.load('lib/agendamentos');
    for (const payment of ['approved', 'indeterminado']) {
      const id = inserir(a, { status: payment === 'approved' ? 'cancelado' : 'confirmado', payment });
      assert.equal((await service.reagendarAgendamento(id, '2030-01-08', '15:00', {})).ok, false);
    }
  } finally { await a.close(); }
});

test('H04: falha no Calendar preserva a alteração; outro processo confirma revisão mais recente durante a sincronização', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const id = inserir(a);
  a.db.prepare('UPDATE agendamentos SET calendar_event_id=? WHERE id=?').run('evento-h04', id);
  const service = a.load('lib/agendamentos');
  a.calendar.atualizarEventoPsicologo = async () => ({ ok: false });
  assert.equal((await service.reagendarAgendamento(id, '2030-01-08', '15:00', {})).ok, true);
  assert.equal(a.rows()[0].horario, '15:00');
  assert.equal(a.rows()[0].payment_status, 'approved');
  assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM financeiro_efeitos').get().n, 1);
  const concorrente = inserir(a, { hora: '12:00' });
  a.db.close();
  await a.db.init();
  a.db.prepare('UPDATE financeiro_efeitos SET tentativa_apos=0').run();
  const sincronizados = [];
  let erroConcorrente;
  a.calendar.atualizarEventoPsicologo = async ag => {
    sincronizados.push(ag.horario);
    if (ag.horario === '15:00') {
      try {
        await promisify(execFile)(process.execPath, ['-e', `
          const assert = require('node:assert/strict');
          Date.now = () => Date.parse('2030-01-07T13:00:00Z');
          const db = require('./database/db');
          const calendar = require('./lib/calendar');
          calendar.atualizarEventoPsicologo = async () => {
            process.exitCode = 1;
            return { ok: false };
          };
          db.init().then(async () => {
            const service = require('./lib/agendamentos');
            assert.equal((await service.reagendarAgendamento(+process.argv[1], '2030-01-08', '14:30', {})).ok, true);
            db.close();
          }).catch(err => { console.error(err); process.exitCode = 1; });
        `, String(id)], {
          cwd: a.base,
          env: {
            PATH: process.env.PATH, DATABASE_PATH: process.env.DATABASE_PATH, NODE_ENV: 'test',
            ICS_SECRET: 'fixture-h04',
            NODE_PATH: path.join(process.env.R02B_DEPS || path.resolve(__dirname, '..'), 'node_modules'),
          },
          timeout: 10_000,
        });
      } catch (err) { erroConcorrente = err; }
    }
    return { ok: true };
  };
  await service.processarEfeitos(id, {});
  assert.ifError(erroConcorrente);
  assert.equal((await service.reagendarAgendamento(concorrente, '2030-01-08', '14:30', {})).ok, false);
  assert.deepEqual(sincronizados, ['15:00']);
  await service.processarEfeitos(id, {});
  assert.deepEqual(sincronizados, ['15:00', '14:30']);
  assert.equal(a.rows()[0].horario, '14:30');
  assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM agendamento_historico').get().n, 2);
  assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM financeiro_efeitos').get().n, 0);
});

test('H04: exclusão e limpeza seletiva exigem ausência de evidência financeira ou externa', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const service = a.load('lib/agendamentos');
  const falha = () => inserir(a, { status: 'cancelado', payment: 'falha_checkout' });
  const direto = falha();
  const lote = falha();
  const vinculado = falha();
  const comEvento = falha();
  const comAgenda = falha();
  const indeterminado = inserir(a, { status: 'cancelado', payment: 'indeterminado' });
  const pago = inserir(a, { status: 'cancelado', payment: 'approved' });
  a.db.prepare("UPDATE agendamentos SET payment_checkout_url='https://checkout.example.test' WHERE id=?").run(vinculado);
  a.db.prepare("UPDATE agendamentos SET calendar_event_id='evento' WHERE id=?").run(comAgenda);
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('mercadopago','evento',?,0)").run(comEvento);
  const protegidos = [vinculado, comEvento, comAgenda, indeterminado, pago];
  assert.deepEqual(service.resumoExclusao(), { elegiveis: 2, protegidos: 5 });
  for (const id of protegidos) assert.equal((await service.excluirAgendamento(id)).ok, false);
  assert.equal(service.arquivarAgendamento(vinculado).ok, true);
  assert.equal((await service.excluirAgendamento(direto)).ok, true);
  assert.equal(service.limparAgendamentosElegiveis(), 1);
  assert.deepEqual(a.rows().map(ag => ag.id), protegidos);
  for (const id of [direto, lote]) {
    assert.equal(a.db.prepare('SELECT revisao>sincronizada AS pendente FROM sheets_efeitos WHERE agendamento_id=?').get(id).pendente, 1);
  }
});

test('H04: operações administrativas independentes requerem sessão, CSRF e confirmação', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const id = inserir(a, { status: 'cancelado', payment: 'falha_checkout' });
  a.db.prepare("INSERT INTO estatisticas VALUES ('total_horas',9)").run();
  const { hashSync } = require('bcryptjs');
  a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h04', hashSync('fixture-h04', 4));
  const inicial = await a.formSession('/admin/login');
  const login = await a.request('/admin/login', {
    method: 'POST', headers: { Cookie: inicial.cookie },
    body: new URLSearchParams({ usuario: 'h04', senha: 'fixture-h04', _csrf: inicial.token }),
  });
  const sessao = await a.formSession('/admin/estatisticas', login.headers.get('set-cookie').split(';')[0]);
  assert.match(sessao.html, /1<\/strong> elegíveis .*0<\/strong> protegidos/);
  function postar(rota, dados, cookie = sessao.cookie) {
    return a.request('/admin' + rota, {
      method: 'POST', headers: { Cookie: cookie }, body: new URLSearchParams(dados),
    });
  }
  for (const [rota, confirmar] of [
    ['/estatisticas/reset', 'zerar-manuais'],
    ['/estatisticas/reconstruir-sheets', 'reconstruir-sheets'],
    ['/estatisticas/limpar-agendamentos', 'limpar-agendamentos'],
    [`/agendamentos/excluir/${id}`, 'excluir'],
  ]) {
    assert.notEqual((await postar(rota, { confirmar, _csrf: sessao.token }, '')).status, 200);
    assert.equal((await postar(rota, { confirmar })).status, 403);
    assert.equal((await postar(rota, { _csrf: sessao.token })).status, 400);
  }
  assert.equal(a.rows().length, 1);
  const autorizado = (rota, confirmar) => postar('/estatisticas/' + rota, { confirmar, _csrf: sessao.token });
  assert.equal((await autorizado('reset', 'zerar-manuais')).status, 302);
  assert.equal(a.db.prepare("SELECT valor FROM estatisticas WHERE chave='total_horas'").get().valor, 0);
  assert.equal(a.rows().length, 1);
  assert.equal((await autorizado('reconstruir-sheets', 'reconstruir-sheets')).status, 302);
  assert.equal(a.db.prepare('SELECT revisao FROM sheets_efeitos WHERE agendamento_id=?').get(id).revisao, 2);
  assert.equal((await autorizado('limpar-agendamentos', 'limpar-agendamentos')).status, 302);
  assert.equal(a.rows().length, 0);
});
