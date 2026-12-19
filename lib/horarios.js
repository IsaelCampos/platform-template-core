'use strict';

const FUSO = 'America/Sao_Paulo';
const MINUTO = 60_000;
const DURACAO_MIN = Object.freeze({ '60min': 60, '50min': 50, '40min': 40, '30min': 30 });
const formato = new Intl.DateTimeFormat('sv-SE', {
  timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function dataCivil(valor) {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const date = new Date(valor + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === valor ? date : null;
}

function deslocarDia(data, dias) {
  const dia = new Date(+data);
  dia.setUTCDate(dia.getUTCDate() + dias);
  return dia.toISOString().split('T')[0];
}

function momentoLocal(data, hora) {
  if (!dataCivil(data) || typeof hora !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hora)) return NaN;
  const alvo = Date.parse(`${data}T${hora}:00Z`);
  const local = valor => formato.format(valor).replace(' ', 'T');
  const corrigir = valor => valor + alvo - Date.parse(local(valor) + ':00Z');
  const instante = corrigir(corrigir(alvo));
  return local(instante) === `${data}T${hora}` ? instante : NaN;
}

function hojeLocal(agora = Date.now()) {
  return formato.format(agora).slice(0, 10);
}

function duracao(tipo) {
  return typeof tipo === 'string' && Object.hasOwn(DURACAO_MIN, tipo) ? DURACAO_MIN[tipo] : undefined;
}

function duracaoAgendamento(agendamento) {
  return agendamento.duracao_minutos ?? duracao(agendamento.tipo_atendimento);
}

function intervalo(data, hora, minutos) {
  const inicio = momentoLocal(data, hora);
  return { inicio, fim: inicio + minutos * MINUTO };
}

function sobrepoe(a, b) {
  return a.inicio < b.fim && b.inicio < a.fim;
}

const formatoCriacao = new Intl.DateTimeFormat('pt-BR', {
  timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function formatarCriacao(valor) {
  if (typeof valor !== 'string' || !valor) return '';
  // CURRENT_TIMESTAMP do SQLite já representa UTC, mesmo sem o sufixo Z.
  const iso = valor.replace(' ', 'T');
  const data = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(iso) ? iso + 'Z' : iso);
  return Number.isFinite(+data) ? formatoCriacao.format(data) : '';
}

module.exports = { DURACAO_MIN, FUSO, MINUTO, dataCivil, deslocarDia, hojeLocal, duracao, duracaoAgendamento, intervalo, sobrepoe, momentoLocal, formatarCriacao };
