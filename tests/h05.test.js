'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./r02a-fixture');

function inserir(a, values = {}) {
  const row = {
    nome: 'Paciente H05', email: 'h05@example.test', telefone: '11999999999', data: '2030-01-07', hora: '14:00', tipo: '60min', status: 'confirmado', payment: 'approved', provider: 'stripe', valor: '100,005', ...values,
  };
  return Number(a.db.prepare(`INSERT INTO agendamentos (nome,email,telefone,data_consulta,horario,tipo_atendimento,status,payment_provider,payment_status,valor) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(row.nome, row.email, row.telefone, row.data, row.hora, row.tipo, row.status, row.provider, row.payment, row.valor).lastInsertRowid);
}

test('H05: indicadores financeiros usam centavos, não duplicam eventos e excluem checkout malsucedido', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const recebido = inserir(a, { valor: '100,005', payment: 'approved', data: '2030-01-07', provider: 'stripe' });
  const recebido2 = inserir(a, { valor: '80,00', payment: 'paid', data: '2030-01-08', provider: 'mercadopago', hora: '15:00' });
  inserir(a, { valor: '150,00', payment: 'pending', status: 'pendente', data: '2030-01-08', hora: '11:00' });
  inserir(a, { valor: '200,00', payment: 'falha_checkout', status: 'cancelado', data: '2030-01-08', hora: '12:00' });
  const reembolsado = inserir(a, { valor: '90,00', payment: 'reembolsado', status: 'cancelado', data: '2030-01-08', hora: '14:30' });
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('stripe','evento-1',?,?)").run(recebido, Date.parse('2030-01-07T15:00:00Z'));
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('stripe','evento-duplicado',?,?)").run(recebido, Date.parse('2030-01-07T15:01:00Z'));
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('mercadopago','evento-2',?,?)").run(recebido2, Date.parse('2030-01-08T15:00:00Z'));
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('stripe','evento-refund',?,?)").run(reembolsado, Date.parse('2030-01-08T15:01:00Z'));
  const { analytics, periodo } = a.load('lib/estatisticas');
  const result = analytics({ periodo: 'personalizado', inicio: '2030-01-07', fim: '2030-01-08' });
  assert.equal(result.receivedCents, 18001);
  assert.equal(result.ticketCents, 9001);
  assert.equal(result.forecastCents, 15000);
  assert.equal(result.refundedCents, 9000);
  assert.equal(result.pending, 1);
  assert.equal(result.cancelled, 2);
  assert.equal(result.byPayment.Stripe, 10001);
  assert.equal(result.byPayment['Mercado Pago'], 8000);
  assert.deepEqual(periodo({ periodo: 'mes-anterior' }, '2030-03-15'), { tipo: 'mes-anterior', inicio: '2030-02-01', fim: '2030-02-28' });
});

test('H05: período sem dados e reset manual não alteram indicadores derivados', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const id = inserir(a, { valor: '50,00' });
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('stripe','evento',?,?)").run(id, Date.parse('2030-01-07T15:00:00Z'));
  const { analytics } = a.load('lib/estatisticas');
  assert.equal(analytics({ periodo: 'hoje' }).receivedCents, 5000);
  assert.equal(analytics({ periodo: 'personalizado', inicio: '2040-01-01', fim: '2040-01-07' }).empty, true);
  a.db.prepare("INSERT OR REPLACE INTO estatisticas VALUES ('total_horas', 999)").run();
  a.db.prepare("UPDATE estatisticas SET valor=0").run();
  assert.equal(analytics({ periodo: 'hoje' }).receivedCents, 5000);
});

test('H05: evento próximo da meia-noite é agrupado pelo horário de Brasília, sem depender do timezone do servidor', async t => {
  const a = await fixture();
  t.after(() => a.close());
  const id = inserir(a, { data: '2030-01-07', valor: '70,00' });
  a.db.prepare("INSERT INTO financeiro_eventos VALUES ('stripe','meia-noite',?,?)").run(id, Date.parse('2030-01-08T02:30:00Z'));
  const { analytics } = a.load('lib/estatisticas');
  assert.equal(analytics({ periodo: 'personalizado', inicio: '2030-01-07', fim: '2030-01-07' }).receivedCents, 7000);
  assert.equal(analytics({ periodo: 'personalizado', inicio: '2030-01-08', fim: '2030-01-08' }).receivedCents, 0);
});
