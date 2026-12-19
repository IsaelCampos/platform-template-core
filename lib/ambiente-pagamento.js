'use strict';

const { createHash } = require('node:crypto');
const { mercadoPagoExternalReference } = require('./payments');

function identificadorCredencial(token) {
  return token ? createHash('sha256').update('mercadopago:checkout:').update(token).digest('hex') : null;
}

function contaMercadoPago(order) {
  const id = order?.collector_id ?? order?.user_id;
  return /^(?:\d{1,24})$/.test(String(id)) ? String(id) : null;
}

function consultavel(a) {
  return a?.payment_provider === 'mercadopago' && !!a.payment_reference &&
    /^ORD[A-Z0-9_-]{1,125}$/i.test(a.payment_external_id || '');
}

function declarado(payload) {
  return typeof payload?.live_mode === 'boolean' ? payload.live_mode ? 'producao' : 'teste' : null;
}

function dadosSalvos(a) {
  try { return JSON.parse(a.payment_payload || 'null'); } catch { return null; }
}

function ambienteSalvo(a) {
  const payload = dadosSalvos(a);
  const modoPayload = payload?.id === a.payment_external_id ? declarado(payload) : null;
  const modoOrder = /^ORDTST/i.test(a.payment_external_id) ? 'teste' : null;
  const evidencias = [a.payment_mp_ambiente, modoOrder, modoPayload].filter(Boolean);
  const modo = evidencias[0];
  return ['teste', 'producao'].includes(modo) && evidencias.every(valor => valor === modo) ? modo : null;
}

function ambienteComprovado(a) {
  if (a?.payment_provider === 'stripe') {
    const payload = dadosSalvos(a);
    if (a.payment_external_id && payload?.id === a.payment_external_id &&
        String(payload.metadata?.agendamento_id || payload.client_reference_id) === String(a.id)) {
      return declarado({ live_mode: payload.livemode });
    }
  }
  if (!consultavel(a)) return null;
  const ambiente = ambienteSalvo(a);
  if (ambiente === 'teste' && /^ORDTST/i.test(a.payment_external_id)) return ambiente;
  const payload = dadosSalvos(a);
  if (payload?.id === a.payment_external_id &&
      payload.external_reference === mercadoPagoExternalReference(a) &&
      declarado(payload) === ambiente) return ambiente;
  return null;
}

module.exports = { consultavel, declarado, dadosSalvos, ambienteSalvo, ambienteComprovado, identificadorCredencial, contaMercadoPago };
