'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./r02a-fixture');

function inserir(db, extra = {}) {
  const base = {
    nome: 'Pessoa Fixture', email: 'pessoa@example.test', telefone: '00000000000',
    data: '2030-01-08', hora: '14:00', tipo: '30min', valor: '90,00',
    status: 'confirmado', eventId: null,
  };
  const a = { ...base, ...extra };
  return Number(db.prepare(`INSERT INTO agendamentos (nome,email,telefone,data_consulta,horario,tipo_atendimento,valor,status,payment_provider,payment_status,payment_reference,calendar_event_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(a.nome, a.email, a.telefone, a.data, a.hora, a.tipo, a.valor, a.status, 'pix_manual', 'manual_pending', null, a.eventId).lastInsertRowid);
}

test('H02: sincronização confirmada cria uma vez e retry atualiza o evento existente', async () => {
  const a = await fixture();
  try {
    const calendar = a.load('lib/calendar');
    const agendamentos = a.load('lib/agendamentos');
    const chamadas = [];
    calendar.criarEventoPsicologo = async (_agend, _cfg, idExterno) => { chamadas.push(['create', idExterno]); return { ok: true, eventId: 'evento-fixture' }; };
    calendar.atualizarEventoPsicologo = async (_agend, _cfg, eventId) => { chamadas.push(['update', eventId]); return { ok: true, eventId }; };
    const id = inserir(a.db);
    const primeiro = await agendamentos.sincronizarEventoAgenda(id, {});
    assert.equal(primeiro.ok, true);
    assert.deepEqual(chamadas.map(item => item[0]), ['create']);
    const segundo = await agendamentos.sincronizarEventoAgenda(id, {});
    assert.equal(segundo.ok, true);
    assert.deepEqual(chamadas.map(item => item[0]), ['create', 'update']);
    assert.equal(a.db.prepare('SELECT calendar_event_id FROM agendamentos WHERE id=?').get(id).calendar_event_id, 'evento-fixture');
  } finally { await a.close(); }
});

test('H02: sincronização não cria evento para agendamento pendente ou cancelado', async () => {
  const a = await fixture();
  try {
    const calendar = a.load('lib/calendar');
    const agendamentos = a.load('lib/agendamentos');
    let chamadas = 0;
    calendar.criarEventoPsicologo = async () => { chamadas += 1; return { ok: true, eventId: 'nao-deve-criar' }; };
    const pendente = inserir(a.db, { status: 'pendente' });
    const cancelado = inserir(a.db, { status: 'cancelado' });
    assert.equal((await agendamentos.sincronizarEventoAgenda(pendente, {})).ok, false);
    assert.equal((await agendamentos.sincronizarEventoAgenda(cancelado, {})).ok, false);
    assert.equal(chamadas, 0);
  } finally { await a.close(); }
});

test('H02: token de ICS só libera consulta confirmada e mantém identificador estável', async () => {
  const a = await fixture();
  try {
    const id = inserir(a.db);
    const calendar = a.load('lib/calendar');
    const token = calendar.gerarTokenICS(id);
    const confirmado = await a.request(`/agenda/ics/${token}`);
    assert.equal(confirmado.status, 200);
    assert.match(await confirmado.text(), new RegExp(`UID:[a-f0-9]{32}@site`));
    a.db.prepare("UPDATE agendamentos SET status='pendente' WHERE id=?").run(id);
    const pendente = await a.request(`/agenda/ics/${token}`);
    assert.equal(pendente.status, 403);
  } finally { await a.close(); }
});
