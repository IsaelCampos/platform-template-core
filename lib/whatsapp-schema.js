'use strict';

module.exports = function migrarWhatsApp(conn, temAgenda) {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS wa_config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS wa_regras (
      evento TEXT PRIMARY KEY, ativo INTEGER NOT NULL, modelo TEXT NOT NULL,
      idioma TEXT NOT NULL, parametros TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wa_consentimento (
      id INTEGER PRIMARY KEY REFERENCES agendamentos(id) ON DELETE CASCADE,
      aceito INTEGER NOT NULL, revogado INTEGER, origem TEXT NOT NULL, revisao INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS wa_fila (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
      evento TEXT NOT NULL, revisao INTEGER NOT NULL, estado TEXT NOT NULL DEFAULT 'aguardando',
      tentativas INTEGER NOT NULL DEFAULT 0, proxima INTEGER NOT NULL DEFAULT 0,
      lease INTEGER, provedor_id TEXT UNIQUE, telefone_id TEXT, conta_id TEXT,
      codigo INTEGER, atualizado INTEGER NOT NULL DEFAULT (unixepoch()*1000),
      UNIQUE(agendamento_id,evento,revisao)
    );
    CREATE INDEX IF NOT EXISTS wa_fila_espera ON wa_fila(estado,proxima);
  `);
  if (!temAgenda) return;
  const habilitado = `(SELECT valor FROM wa_config WHERE chave='automatico')='1'
    AND EXISTS (SELECT 1 FROM wa_config WHERE chave='conexao')
    AND EXISTS (SELECT 1 FROM wa_config WHERE chave='webhook')`;
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS h063_wa_transicao
    AFTER UPDATE OF status,payment_status,data_consulta,horario,telefone ON agendamentos
    WHEN EXISTS (SELECT 1 FROM wa_consentimento WHERE id=NEW.id AND aceito>0 AND revogado IS NULL)
    BEGIN
      UPDATE wa_consentimento SET
        revisao=revisao+CASE WHEN NEW.data_consulta IS NOT OLD.data_consulta OR NEW.horario IS NOT OLD.horario
          OR (OLD.status='cancelado' AND NEW.status IS NOT OLD.status) THEN 1 ELSE 0 END,
        revogado=CASE WHEN NEW.telefone IS NOT OLD.telefone THEN unixepoch()*1000 ELSE revogado END
      WHERE id=NEW.id;
      UPDATE wa_fila SET estado='cancelado', atualizado=unixepoch()*1000
      WHERE agendamento_id=NEW.id AND estado='aguardando' AND (
        NEW.telefone IS NOT OLD.telefone OR
        (NEW.status='cancelado' AND OLD.status IS NOT NEW.status AND evento<>'cancelamento') OR
        (revisao<>(SELECT revisao FROM wa_consentimento WHERE id=NEW.id) AND evento<>'recebido')
      );
      INSERT OR IGNORE INTO wa_fila(agendamento_id, evento, revisao)
      SELECT NEW.id, r.evento, c.revisao FROM wa_consentimento c JOIN wa_regras r ON r.ativo=1
      WHERE c.id=NEW.id AND c.revogado IS NULL AND ${habilitado} AND (
        (r.evento='pagamento' AND NEW.payment_status IN ('paid','approved')
          AND COALESCE(OLD.payment_status,'') NOT IN ('paid','approved','pago_reconciliar')) OR
        (r.evento='confirmacao' AND NEW.status='confirmado' AND NEW.status IS NOT OLD.status
          AND NOT (COALESCE(NEW.payment_status,'') IN ('paid','approved')
            AND COALESCE(OLD.payment_status,'') NOT IN ('paid','approved','pago_reconciliar')
            AND EXISTS (SELECT 1 FROM wa_regras WHERE evento='pagamento' AND ativo=1))) OR
        (r.evento='reagendamento' AND NEW.status IN ('pendente','confirmado') AND
          (NEW.data_consulta IS NOT OLD.data_consulta OR NEW.horario IS NOT OLD.horario)) OR
        (r.evento='cancelamento' AND NEW.status='cancelado' AND NEW.status IS NOT OLD.status
          AND NEW.payment_status IS NOT 'falha_checkout')
      );
    END;
  `);
};
