'use strict';

const db = require('../database/db');
const calendar = require('./calendar');
const { MINUTO, dataCivil, deslocarDia, hojeLocal, duracao, duracaoAgendamento, intervalo, sobrepoe } = require('./horarios');

function diasDisponiveis() {
  return db.prepare('SELECT DISTINCT dia_semana FROM disponibilidade WHERE ativo=1').all().map(r => r.dia_semana);
}

function limiteFuturo(hoje) {
  const dias = Number(process.env.AGENDAMENTO_MAX_DIAS);
  return Number.isInteger(dias) && dias > 0 && dias <= 365000
    ? deslocarDia(dataCivil(hoje), dias) : null;
}

function consultarLocal(data, minutos, externos = [], ignorarId = null) {
  const dia = dataCivil(data);
  if (!dia || !minutos) return { ok: false, slots: [], erro: !dia ? 'Data inválida.' : 'Tipo inválido.' };

  const agora = Date.now();
  const hoje = hojeLocal(agora);
  const limite = limiteFuturo(hoje);
  if (data < hoje) return { ok: true, slots: [], aviso: 'Data no passado.' };
  if (limite && data > limite) return { ok: true, slots: [], aviso: 'Data fora do período de agendamento.' };

  const diaSemana = dia.getUTCDay();
  const candidatos = db.prepare(
    'SELECT hora FROM disponibilidade WHERE dia_semana=? GROUP BY hora HAVING MIN(COALESCE(ativo,0))=1 ORDER BY hora'
  ).all(diaSemana);
  if (!candidatos.length) return { ok: true, slots: [], diaSemana, aviso: 'Sem atendimento neste dia.' };
  const ocupados = db.prepare(`
    SELECT id, data_consulta, horario, tipo_atendimento, duracao_minutos FROM agendamentos
    WHERE data_consulta BETWEEN ? AND ?
      AND (status IN ('pendente','confirmado') OR calendar_event_id IS NOT NULL)
  `).all(deslocarDia(dia, -1), deslocarDia(dia, 1))
    .filter(r => r.id !== ignorarId)
    .map(r => intervalo(r.data_consulta, r.horario, duracaoAgendamento(r) || 60));

  const indisponiveis = ocupados.concat(externos);
  const slots = candidatos.filter(({ hora }) => {
    const consulta = intervalo(data, hora, minutos);
    return consulta.inicio >= agora + 120 * MINUTO && !indisponiveis.some(b => sobrepoe(consulta, b));
  }).map(r => r.hora);
  return { ok: true, slots, diaSemana };
}

async function comDisponibilidade(data, tipo, operar, { hora, ignorarId = null, consultarModalidade } = {}) {
  const obter = consultarModalidade || (() => {
    const reserva = ignorarId && db.prepare('SELECT tipo_atendimento, duracao_minutos FROM agendamentos WHERE id=?').get(ignorarId);
    return { minutos: reserva ? duracaoAgendamento(reserva) || 60 : duracao(tipo) };
  });
  const modalidade = obter();
  const inicial = consultarLocal(data, modalidade?.minutos, [], ignorarId);
  if (!inicial.slots.length || (hora !== undefined && !inicial.slots.includes(hora))) return operar(inicial, false);

  const periodos = (hora === undefined ? inicial.slots : [hora]).map(slot => intervalo(data, slot, modalidade.minutos));
  const externos = await calendar.consultarOcupacao(
    Math.min(...periodos.map(r => r.inicio)), Math.max(...periodos.map(r => r.fim))
  );
  const revalidar = () => {
    const atual = obter();
    if (!atual || atual.minutos !== modalidade.minutos || atual.revisao !== modalidade.revisao) {
      return operar({ ok: false, slots: [], erro: 'A modalidade mudou. Atualize a página para consultar novamente.' }, false);
    }
    const final = consultarLocal(data, atual.minutos, externos, ignorarId);
    // A grade pode mudar durante a consulta externa; não use a resposta para horários novos.
    final.slots = final.slots.filter(slot => hora === undefined ? inicial.slots.includes(slot) : slot === hora);
    return operar(final, hora === undefined || final.slots.includes(hora), atual);
  };
  // BEGIN IMMEDIATE garante um escritor entre a leitura final e a inserção.
  return hora === undefined ? revalidar() : db.transacao(revalidar);
}

module.exports = { diasDisponiveis, limiteFuturo, comDisponibilidade };
