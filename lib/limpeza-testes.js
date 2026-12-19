'use strict';

const { createHash } = require('node:crypto');
const db = require('../database/db');
const sheets = require('./sheets-fila');
const { ambienteComprovado } = require('./ambiente-pagamento');

function previa(id = null) {
  const registros = db.prepare(`
    SELECT a.* FROM agendamentos a
    WHERE (? IS NULL OR a.id=?)
      AND a.payment_provider='mercadopago'
      AND a.calendar_event_id IS NULL AND COALESCE(a.comprovante,'')=''
      AND a.payment_status NOT IN ('criando_checkout', 'indeterminado')
      AND NOT EXISTS (SELECT 1 FROM financeiro_efeitos e WHERE e.agendamento_id=a.id)
      AND NOT EXISTS (SELECT 1 FROM wa_fila w WHERE w.agendamento_id=a.id AND w.estado IN ('processando','indeterminado'))
    ORDER BY a.id
  `).all(id, id).filter(a => ambienteComprovado(a) === 'teste');
  const versao = createHash('sha256').update(JSON.stringify(registros)).digest('hex');
  return {
    versao,
    registros: registros.map(a => ({
      id: a.id, order: a.payment_external_id, status: a.status, pagamento: a.payment_status,
    })),
  };
}

function descartar(adminId, versao, id = null) {
  return db.transacao(() => {
    const atual = previa(id);
    if (!atual.registros.length) return { removidos: 0 };
    if (atual.versao !== versao) return { removidos: 0, atualizada: true };
    for (const item of atual.registros) {
      db.prepare('INSERT INTO agendamentos_teste_descartados VALUES (?,?,?,?)')
        .run(item.id, item.order, adminId, Date.now());
      for (const tabela of ['financeiro_eventos', 'agendamento_historico']) {
        db.prepare(`DELETE FROM ${tabela} WHERE agendamento_id=?`).run(item.id);
      }
      db.prepare('DELETE FROM agendamentos WHERE id=?').run(item.id);
      sheets.excluir(item.id);
    }
    return { removidos: atual.registros.length };
  });
}

module.exports = { previa, descartar };
