'use strict';

const db = require('../database/db');
const { createHmac, timingSafeEqual } = require('node:crypto');
const { httpsUrl } = require('./urls');
const { duracaoAgendamento } = require('./horarios');
const { parseValorBRL } = require('./payments');
const { numeroWhatsApp: numero } = require('./telefone');

const eventos = {
  recebido: ['Agendamento recebido', 'Recebemos sua solicitação para {{data}} às {{horario}}. Acompanhe a confirmação do atendimento.'],
  pendente: ['Pagamento pendente', 'Seu pagamento ainda está pendente. Acompanhe a atualização antes de considerar o horário confirmado.'],
  confirmacao: ['Confirmação de agendamento', 'Sua consulta foi confirmada para {{data}} às {{horario}}.'],
  pagamento: ['Pagamento e agendamento confirmados', 'Seu pagamento foi aprovado e sua consulta está confirmada!\n\n*Detalhes do atendimento*\n📅 {{data}} · 🕐 {{horario}}\n⏱️ {{duracao}} min'],
  cancelamento: ['Cancelamento', 'Sua consulta de {{data}} às {{horario}} foi cancelada. Se precisar, entre em contato para combinar um novo horário.'],
  lembrete: ['Lembrete', 'Passando para lembrar da sua consulta em {{data}}, às {{horario}}.'],
  reagendamento: ['Reagendamento', 'Sua consulta foi reagendada para {{data}} às {{horario}}. Se tiver dúvidas, estamos à disposição.'],
};
for (const modelo of Object.values(eventos)) {
  modelo[1] = 'Olá, {{nome}}!\n\n' + modelo[1] + '\n\n{{link}}\n\nAtenciosamente,\n*{{consultorio}}*';
}
const amostra = { nome: 'Ana', nome_completo: 'Ana Exemplo', consultorio: 'Consultório Exemplo',
  profissional: 'Profissional Exemplo', data: '15/01/2030', horario: '14:00', duracao: 50,
  modalidade: 'Online', valor: 'R$ 150,00', pagamento_status: 'Pendente', link: 'https://example.test/consulta' };

function modeloValido(texto) {
  return texto.length <= 500 && !/[{}]/.test(texto.replace(/\{\{(\w+)\}\}/g,
    (tag, chave) => Object.hasOwn(amostra, chave) ? '' : tag));
}

function renderizar(template, valores) {
  return template.replace(/\{\{(\w+)\}\}/g, (_tag, chave) =>
    Object.hasOwn(valores, chave) ? valores[chave] ?? '' : '').replace(/\n{3,}/g, '\n\n').trim();
}

function configuracao() {
  const campos = ['notificacoes_whatsapp_ativado', 'notificacoes_whatsapp_lembrete_minutos',
    ...Object.keys(eventos).map(evento => 'notificacoes_whatsapp_template_' + evento)];
  return Object.fromEntries(db.prepare(`
    SELECT chave, valor FROM configuracoes WHERE chave IN (${campos.map(() => '?').join(',')})
  `).all(campos).map(({ chave, valor }) => [chave, valor]));
}

function origemPublica() {
  return httpsUrl(process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL)?.origin;
}

function assinatura(agendamento) {
  const segredo = process.env.ICS_SECRET || process.env.SESSION_SECRET;
  return segredo && createHmac('sha256', segredo)
    .update(JSON.stringify(['consulta/status', agendamento.id, agendamento.criado]))
    .digest('hex').slice(0, 32);
}

function consultaAutorizada(token) {
  const partes = /^([1-9]\d{0,15})\.([a-f0-9]{32})$/.exec(token);
  if (!partes || !Number.isSafeInteger(Number(partes[1]))) return null;
  const agendamento = db.prepare('SELECT id, criado, status, data_consulta, payment_status FROM agendamentos WHERE id=?').get(Number(partes[1]));
  const referencia = Date.parse(agendamento?.data_consulta + 'T23:59:59-03:00');
  if (!Number.isFinite(referencia) || Date.now() > referencia + 90 * 86400000) return null;
  const esperada = agendamento && assinatura(agendamento);
  return esperada && timingSafeEqual(Buffer.from(esperada), Buffer.from(partes[2])) ? agendamento : null;
}

function compativel(agendamento, evento) {
  const pago = ['paid', 'approved'].includes(agendamento.payment_status);
  const statusValido = evento === 'cancelamento' ? agendamento.status === 'cancelado'
    : evento === 'pagamento' ? agendamento.status === 'confirmado' && pago
    : evento === 'recebido' ? agendamento.status === 'pendente'
    : evento === 'pendente' ? agendamento.status === 'pendente' &&
      ['manual_pending', 'pending', 'checkout_criado', 'criando_checkout'].includes(agendamento.payment_status)
    : evento === 'reagendamento' ? ['pendente', 'confirmado'].includes(agendamento.status)
    : agendamento.status === 'confirmado';
  return statusValido && (evento !== 'lembrete' ||
    Date.parse(agendamento.data_consulta + 'T' + agendamento.horario + ':00-03:00') > Date.now());
}

function gerarLink(agendamento, evento, cfg) {
  if (cfg.notificacoes_whatsapp_ativado !== '1' || !Object.hasOwn(eventos, evento) ||
      !compativel(agendamento, evento)) return null;
  const pago = ['paid', 'approved'].includes(agendamento.payment_status);
  const destino = numero(agendamento.telefone);
  if (!destino) return null;
  const origem = origemPublica();
  const sig = origem && assinatura(agendamento);
  const link = sig ? origem + '/consulta/status/' + agendamento.id + '.' + sig : '';
  const mapa = {
    nome: String(agendamento.nome || '').trim().split(/\s+/)[0],
    nome_completo: agendamento.nome,
    consultorio: cfg.site_nome || 'Consultório',
    profissional: cfg.sobre_nome,
    data: String(agendamento.data_consulta || '').split('-').reverse().join('/'),
    horario: agendamento.horario,
    modalidade: agendamento.tipo_atendimento_nome,
    duracao: duracaoAgendamento(agendamento),
    valor: agendamento.valor ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(parseValorBRL(agendamento.valor)) : '',
    pagamento_status: pago ? 'Aprovado' : evento === 'pendente' ? 'Pendente' : '',
    link,
  };
  const template = cfg['notificacoes_whatsapp_template_' + evento] || eventos[evento][1];
  let mensagem = renderizar(template, mapa);
  if (link && !template.includes('{{link}}')) mensagem += '\n' + link;
  return 'https://wa.me/' + destino + '?text=' + encodeURIComponent(mensagem);
}

function prepararLembretes(cfg) {
  if (cfg.notificacoes_whatsapp_ativado !== '1') return;
  const minutos = Number(cfg.notificacoes_whatsapp_lembrete_minutos || 60);
  if (!Number.isInteger(minutos) || minutos < 1 || minutos > 10080) return;
  const agora = Date.now();
  const limite = agora + minutos * 60_000;
  db.prepare(`
    INSERT OR IGNORE INTO whatsapp_efeitos (agendamento_id, evento)
    SELECT id, 'lembrete' FROM agendamentos WHERE status='confirmado'
      AND COALESCE(notificacao_lembrete_enviada, 0)=0
      AND unixepoch(data_consulta || 'T' || horario || ':00-03:00') * 1000 > ?
      AND unixepoch(data_consulta || 'T' || horario || ':00-03:00') * 1000 <= ?
  `).run(agora, limite);
}

module.exports = { eventos, compativel, configuracao, gerarLink, prepararLembretes, origemPublica, consultaAutorizada, amostra, modeloValido };
