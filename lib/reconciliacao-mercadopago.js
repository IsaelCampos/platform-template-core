'use strict';

const db = require('../database/db');
const payments = require('./payments');
const { getCfg, registrarPagamento } = require('./agendamentos');
const { consultavel, declarado: ambienteDeclarado, ambienteSalvo, ambienteComprovado, identificadorCredencial, contaMercadoPago } = require('./ambiente-pagamento');

const buscar = id => db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);

const centavos = payments.centavosOrder;

async function consultar(a, cfg) {
  if (!consultavel(a)) return 'nao_consultavel';
  const ambiente = ambienteSalvo(a);
  if (!ambiente) return 'ambiente_desconhecido';
  // O fallback legado só é utilizável dentro do ambiente já selecionado no painel.
  if (payments.mercadoPagoCredentials(cfg).ambiente !== ambiente && !cfg['mercadopago_access_token_' + ambiente]) {
    return 'ambiente_sem_credencial';
  }
  const cfgOrder = { ...cfg, mercadopago_ambiente: ambiente };
  if (a.payment_mp_credencial && a.payment_mp_credencial !== identificadorCredencial(payments.mercadoPagoCredentials(cfgOrder).token)) {
    return 'ambiente_sem_credencial';
  }
  let order;
  try {
    order = await payments.fetchMercadoPagoOrder(a.payment_external_id, cfgOrder);
  } catch {
    return 'api_indisponivel';
  }
  const referencia = payments.mercadoPagoExternalReference(a);
  const valorEsperado = payments.valorEmCentavos(a.valor);
  const pix = a.payment_reference?.startsWith('pix_');
  if (order?.id !== a.payment_external_id || order.external_reference !== referencia ||
      (a.payment_mp_conta && a.payment_mp_conta !== contaMercadoPago(order)) ||
      (Object.hasOwn(order, 'live_mode') && typeof order.live_mode !== 'boolean') ||
      (ambienteDeclarado(order) && ambienteDeclarado(order) !== ambiente) ||
      payments.moedaOrder(order) !== 'brl' ||
      !(valorEsperado > 0) || centavos(order.total_amount) !== valorEsperado) return 'divergente';

  const corresponde = atual => atual.payment_external_id === a.payment_external_id &&
    payments.mercadoPagoExternalReference(atual) === referencia && ambienteSalvo(atual) === ambiente &&
    payments.valorEmCentavos(atual.valor) === valorEsperado;
  const evento = payments.eventoMercadoPagoOrder(order, corresponde, pix);
  if (!evento.pago) {
    const status = String(order.status || '').toLowerCase();
    if (pix && evento.expirado) await registrarPagamento(a.id, evento);
    if (evento.expirado || evento.status === 'falha_checkout' || ['rejected', 'cancelled'].includes(status)) return 'rejeitado';
    return ['created', 'pending', 'processing', 'in_process', 'action_required'].includes(status) ? 'pendente' : 'nao_aprovado';
  }
  if ((pix ? evento.centavos : centavos(order.total_paid_amount)) !== valorEsperado) return 'divergente';

  // Use o mesmo evento financeiro; a assinatura do webhook continua independente.
  await registrarPagamento(a.id, { ...evento, centavos: valorEsperado, moeda: 'brl' });
  const atual = buscar(a.id);
  if (!atual || !corresponde(atual)) return 'divergente';
  return atual.status === 'confirmado' && atual.payment_status === 'approved' ? 'confirmado' : 'requer_reconciliacao';
}

async function reconciliar(id, adminId) {
  const auditoria = db.prepare(`INSERT INTO financeiro_consultas_admin
    (admin_id,agendamento_id,iniciado_em,resultado) VALUES (?,?,?,?)`)
    .run(adminId, id, Date.now(), 'iniciada').lastInsertRowid;
  let resultado = 'falha_local';
  try {
    resultado = await consultar(buscar(id), getCfg());
    return resultado;
  } finally {
    db.prepare('UPDATE financeiro_consultas_admin SET concluido_em=?,resultado=? WHERE id=?')
      .run(Date.now(), resultado, auditoria);
  }
}

module.exports = { consultavel, reconciliar, ambienteComprovado };
