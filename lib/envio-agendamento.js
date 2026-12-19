'use strict';

const { createHash, createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const db = require('../database/db');

const assinar = valor => createHmac('sha256', process.env.ICS_SECRET || process.env.SESSION_SECRET)
  .update('agendamento-v1:' + valor).digest('hex');

function emitir() {
  const id = randomUUID();
  return id + '.' + assinar(id);
}

function validar(token) {
  if (typeof token !== 'string') return null;
  const partes = /^([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(token);
  return partes && timingSafeEqual(Buffer.from(partes[2]), Buffer.from(assinar(partes[1]))) ? partes[1] : null;
}

function assinaturaDados(campos, arquivo) {
  const comprovante = arquivo ? [arquivo.originalname, createHash('sha256').update(arquivo.buffer).digest('hex')] : null;
  return assinar(JSON.stringify([campos, comprovante]));
}

function buscar(id) {
  return db.prepare(`SELECT e.assinatura, a.id, a.status, a.payment_provider, a.payment_status, a.payment_checkout_url
    FROM agendamento_envios e LEFT JOIN agendamentos a ON a.id=e.agendamento_id WHERE e.operacao=?`).get(id);
}

function registrar(id, assinatura, agendamento) {
  db.prepare('INSERT INTO agendamento_envios VALUES (?,?,?)').run(id, assinatura, agendamento);
}

module.exports = { emitir, validar, assinaturaDados, buscar, registrar };
