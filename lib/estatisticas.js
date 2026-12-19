'use strict';

const db = require('../database/db');
const { valorEmCentavos } = require('./payments');
const { ambienteComprovado } = require('./ambiente-pagamento');

const ZONE = 'America/Sao_Paulo';
const RECEIVED = new Set(['paid', 'approved']);
const REFUNDED = new Set(['refunded', 'reembolsado', 'reembolsado_parcial']);
const FAILED = new Set(['falha_checkout', 'expirado', 'indeterminado', 'pagamento_falhou']);

const dateParts = value => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}).formatToParts(value).map(part => [part.type, part.value]));

function civilFromMs(value) {
  const parts = dateParts(new Date(value));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function civilNow() { return civilFromMs(Date.now()); }

function shiftCivil(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function monthStart(date) { return `${date.slice(0, 7)}-01`; }
function previousMonth(date) {
  const value = new Date(`${date.slice(0, 7)}-01T12:00:00Z`);
  value.setUTCMonth(value.getUTCMonth() - 1);
  return value.toISOString().slice(0, 7);
}
function monthEnd(month) {
  const [year, value] = month.split('-').map(Number);
  const day = new Date(Date.UTC(year, value, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, '0')}`;
}

function zonedMidnight(date) {
  const guess = Date.parse(`${date}T00:00:00Z`);
  const parts = dateParts(guess);
  const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return guess - (localAsUtc - guess);
}

function storedTimestampMs(value) {
  if (typeof value !== 'string') return NaN;
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  return Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
}

function periodo(query = {}, hoje = civilNow()) {
  const tipo = String(query.periodo || '30d');
  if (tipo === 'hoje') return { tipo, inicio: hoje, fim: hoje };
  if (tipo === '7d') return { tipo, inicio: shiftCivil(hoje, -6), fim: hoje };
  if (tipo === '30d') return { tipo, inicio: shiftCivil(hoje, -29), fim: hoje };
  if (tipo === 'mes') return { tipo, inicio: monthStart(hoje), fim: hoje };
  if (tipo === 'mes-anterior') {
    const mes = previousMonth(hoje);
    return { tipo, inicio: `${mes}-01`, fim: monthEnd(mes) };
  }
  if (tipo === 'ano') return { tipo, inicio: `${hoje.slice(0, 4)}-01-01`, fim: hoje };
  const inicio = /^\d{4}-\d{2}-\d{2}$/.test(query.inicio || '') ? query.inicio : shiftCivil(hoje, -29);
  const fim = /^\d{4}-\d{2}-\d{2}$/.test(query.fim || '') ? query.fim : hoje;
  return { tipo: 'personalizado', inicio: inicio <= fim ? inicio : fim, fim: inicio <= fim ? fim : inicio };
}

function labelProvider(provider) {
  return ({ pix_manual: 'PIX manual', stripe: 'Stripe', mercadopago: 'Mercado Pago' })[provider] || provider || 'Não informado';
}

function analytics(query = {}) {
  const range = periodo(query);
  const environments = ['producao', 'teste', 'desconhecido'];
  const ambiente = [...environments, 'todos'].includes(query.ambiente)
    ? query.ambiente : process.env.NODE_ENV === 'production' ? 'producao' : 'todos';
  const groups = { producao: [], teste: [], desconhecido: [] };
  const appointments = db.prepare('SELECT * FROM agendamentos').all();
  for (const row of appointments) groups[ambienteComprovado(row) || 'desconhecido'].push(row);
  const events = db.prepare('SELECT agendamento_id, MAX(registrado_em) AS registrado_em FROM financeiro_eventos GROUP BY agendamento_id').all();
  const eventDate = new Map(events.map(row => [row.agendamento_id, row.registrado_em]));
  const selected = ambiente === 'todos' ? appointments : groups[ambiente];
  return {
    ...calculate(range, selected, eventDate),
    ambiente,
    porAmbiente: ambiente === 'todos'
      ? environments.map(key => ({ ambiente: key, ...calculate(range, groups[key], eventDate, false) }))
      : [],
  };
}

function calculate(range, appointments, eventDate, series = true) {
  const inAppointmentPeriod = row => row.data_consulta >= range.inicio && row.data_consulta <= range.fim;
  const paymentStart = zonedMidnight(range.inicio);
  const paymentEnd = zonedMidnight(shiftCivil(range.fim, 1));
  const receivedAt = row => row.payment_recebido_em ?? eventDate.get(row.id) ?? storedTimestampMs(row.criado);
  const inPaymentPeriod = row => {
    const at = RECEIVED.has(row.payment_status) ? receivedAt(row) : eventDate.get(row.id) ?? storedTimestampMs(row.criado);
    return Number.isFinite(at) && at >= paymentStart && at < paymentEnd;
  };
  const appointmentRows = appointments.filter(inAppointmentPeriod);
  const receivedRows = appointments.filter(row => RECEIVED.has(row.payment_status) && inPaymentPeriod(row));
  const refundedRows = appointments.filter(row => REFUNDED.has(row.payment_status) && inPaymentPeriod(row));
  const received = receivedRows.reduce((sum, row) => sum + valorEmCentavos(row.valor), 0);
  const refunded = refundedRows.reduce((sum, row) => sum + valorEmCentavos(row.valor), 0);
  const forecast = appointmentRows.filter(row => ['pendente', 'confirmado'].includes(row.status) && !RECEIVED.has(row.payment_status) && !REFUNDED.has(row.payment_status) && !FAILED.has(row.payment_status))
    .reduce((sum, row) => sum + valorEmCentavos(row.valor), 0);
  const pendingCents = appointmentRows.filter(row => ['manual_pending', 'pending', 'checkout_criado', 'criando_checkout'].includes(row.payment_status))
    .reduce((sum, row) => sum + valorEmCentavos(row.valor), 0);
  const countByStatus = status => appointmentRows.filter(row => row.status === status).length;
  const pendingPayments = appointmentRows.filter(row => ['manual_pending', 'pending', 'checkout_criado', 'criando_checkout'].includes(row.payment_status)).length;
  const confirmed = countByStatus('confirmado');
  const cancelled = countByStatus('cancelado');
  const ticket = receivedRows.length ? Math.round(received / receivedRows.length) : 0;
  const totais = { receivedCents: received, forecastCents: forecast, pendingCents, refundedCents: refunded, ticketCents: ticket };
  if (!series) return totais;
  const periodDays = Math.max(1, Math.round((zonedMidnight(shiftCivil(range.fim, 1)) - zonedMidnight(range.inicio)) / 86400000));
  const granularity = periodDays > 62 ? 'month' : 'day';
  const keyFor = (date, unit) => unit === 'month' ? date.slice(0, 7) : date;
  const labels = [];
  for (let date = range.inicio; date <= range.fim; date = shiftCivil(date, 1)) {
    const key = keyFor(date, granularity);
    if (!labels.includes(key)) labels.push(key);
  }
  const revenue = labels.map(key => receivedRows.filter(row => keyFor(civilFromMs(receivedAt(row)), granularity) === key)
    .reduce((sum, row) => sum + valorEmCentavos(row.valor), 0));
  const volume = labels.map(key => appointmentRows.filter(row => keyFor(row.data_consulta, granularity) === key).length);
  const byPayment = {};
  receivedRows.forEach(row => { const key = labelProvider(row.payment_provider); byPayment[key] = (byPayment[key] || 0) + valorEmCentavos(row.valor); });
  const byType = {};
  const typeLabels = Object.create(null);
  for (const row of appointmentRows) {
    const key = row.tipo_atendimento;
    byType[key] = (byType[key] || 0) + 1;
    if (row.tipo_atendimento_nome) typeLabels[key] = row.tipo_atendimento_nome;
  }
  const byHour = {};
  appointmentRows.forEach(row => { byHour[row.horario] = (byHour[row.horario] || 0) + 1; });
  return {
    range, timezone: ZONE,
    ...totais,
    confirmed, pending: countByStatus('pendente'), cancelled, pendingPayments,
    cancellationRate: appointmentRows.length ? Math.round(cancelled * 10000 / appointmentRows.length) / 100 : 0,
    labels, revenueCents: revenue, volume, byPayment, byType, typeLabels, byHour,
    receivedCount: receivedRows.length, empty: !appointmentRows.length && !receivedRows.length,
  };
}

module.exports = { analytics, periodo, civilNow };
