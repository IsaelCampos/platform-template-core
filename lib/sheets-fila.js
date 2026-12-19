'use strict';

const { randomUUID } = require('node:crypto');
const db = require('../database/db');
const sheets = require('./sheets');

const MAX_TENTATIVAS = 5;
const LEASE_MS = 300_000;

function configuracao() {
  const rows = db.prepare("SELECT chave,valor FROM configuracoes WHERE chave GLOB 'google_sheets_*'").all();
  return sheets.configuracao(Object.fromEntries(rows.map(row => [row.chave, row.valor])));
}

// Um escritor por planilha, inclusive entre processos locais. O lease nunca é
// liberado por uma transição; a revisão mais recente fica pendente para o próximo ciclo.
async function processar() {
  for (let n = 0; n < 20; n++) {
    const config = configuracao();
    if (!config.ativo || !config.destino || !config.credencial) return;
    const agora = Date.now();
    const lease = randomUUID();
    const trabalho = db.prepare(`
      UPDATE sheets_efeitos SET lease=?, tentativa_apos=?
      WHERE agendamento_id=(
        SELECT agendamento_id FROM sheets_efeitos
        WHERE revisao<>sincronizada AND tentativas<? AND tentativa_apos<=?
        ORDER BY tentativa_apos, agendamento_id LIMIT 1
      ) AND NOT EXISTS (SELECT 1 FROM sheets_efeitos WHERE lease IS NOT NULL AND tentativa_apos>?)
      RETURNING agendamento_id, revisao, tentativas
    `).get(lease, agora + LEASE_MS, MAX_TENTATIVAS, agora, agora);
    if (!trabalho) return;
    const { agendamento_id: id, revisao, tentativas } = trabalho;
    let resultado;
    try {
      const agendamento = db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
      resultado = await sheets.sincronizar(config, id, agendamento);
    } catch (err) {
      const status = Number(err.response?.status || err.status || err.code);
      const temporaria = !status || status === 408 || status === 429 || status >= 500;
      resultado = { ok: false, temporaria, falha: temporaria ? 'falha_temporaria' : 'acesso_ou_configuracao' };
    }
    const tentativasNovas = resultado.ok ? 0 : resultado.temporaria ? tentativas + 1 : MAX_TENTATIVAS;
    db.prepare(`
      UPDATE sheets_efeitos SET lease=NULL,
        sincronizada=CASE WHEN ? THEN max(sincronizada, ?) ELSE sincronizada END,
        tentativas=CASE WHEN revisao=? THEN ? ELSE 0 END,
        falha=CASE WHEN revisao=? THEN ? ELSE falha END,
        tentativa_apos=CASE WHEN revisao=? THEN ? ELSE 0 END
      WHERE agendamento_id=? AND lease=?
    `).run(+resultado.ok, revisao, revisao, tentativasNovas, revisao, resultado.falha || null,
      revisao, resultado.ok ? 0 : Date.now() + 60_000 * 2 ** tentativas, id, lease);
  }
}

function solicitarNovaTentativa() {
  return db.prepare(`
    UPDATE sheets_efeitos SET tentativas=0, tentativa_apos=0, lease=NULL, falha=NULL
    WHERE revisao<>sincronizada AND falha IS NOT NULL AND (lease IS NULL OR tentativa_apos<=?)
  `).run(Date.now()).changes;
}

function excluir(id) {
  // A revisão de remoção não depende da existência do agendamento.
  db.prepare(`
    INSERT INTO sheets_efeitos(agendamento_id) VALUES (?)
    ON CONFLICT(agendamento_id) DO UPDATE SET revisao=revisao+1,
      tentativas=0, falha=NULL,
      tentativa_apos=CASE WHEN lease IS NULL THEN 0 ELSE tentativa_apos END
  `).run(id);
}

function reconstruir(incluirDescartados = false) {
  return db.prepare(`
    INSERT INTO sheets_efeitos(agendamento_id)
      SELECT id FROM agendamentos UNION ALL
      SELECT agendamento_id FROM agendamentos_teste_descartados WHERE ?
    ON CONFLICT(agendamento_id) DO UPDATE SET revisao=revisao+1, tentativas=0, falha=NULL,
      tentativa_apos=CASE WHEN lease IS NULL THEN 0 ELSE tentativa_apos END
  `).run(+incluirDescartados).changes;
}

module.exports = { configuracao, processar, solicitarNovaTentativa, excluir, reconstruir, MAX_TENTATIVAS };
