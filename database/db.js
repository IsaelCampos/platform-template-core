'use strict';

const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const migrarWhatsApp = require('../lib/whatsapp-schema');
const { databaseFile } = require('../lib/private-storage');

let conn;
const colunasAgendamento = {
  arquivado_em: 'DATETIME DEFAULT NULL',
  calendar_event_id: 'TEXT',
  tipo_atendimento: "TEXT NOT NULL DEFAULT '60min'",
  tipo_atendimento_nome: 'TEXT',
  tipo_atendimento_descricao: 'TEXT',
  duracao_minutos: 'INTEGER',
  payment_provider: "TEXT DEFAULT 'pix_manual'",
  payment_status: "TEXT DEFAULT 'manual_pending'",
  payment_reference: 'TEXT',
  payment_external_id: 'TEXT',
  payment_checkout_url: 'TEXT',
  payment_payload: 'TEXT',
  payment_recebido_em: 'INTEGER',
  payment_mp_ambiente: 'TEXT',
  payment_mp_credencial: 'TEXT',
  payment_mp_conta: 'TEXT',
  notificacao_confirmacao_enviada: 'INTEGER DEFAULT 0',
  notificacao_lembrete_enviada: 'INTEGER DEFAULT 0',
  notificacao_link: 'TEXT',
};

function migrar() {
  const colunas = tabela => new Set(conn.prepare(`PRAGMA table_info(${tabela})`).all().map(linha => linha.name));
  const agenda = colunas('agendamentos');
  if (agenda.size) {
    if (agenda.has('dia') && !agenda.has('data_consulta')) {
      conn.exec('ALTER TABLE agendamentos RENAME COLUMN dia TO data_consulta');
    } else if (agenda.has('dia') && agenda.has('data_consulta')) {
      conn.exec("UPDATE agendamentos SET data_consulta=dia WHERE data_consulta IS NULL OR data_consulta=''");
    }
    for (const [nome, tipo] of Object.entries(colunasAgendamento)) {
      if (!agenda.has(nome)) conn.exec(`ALTER TABLE agendamentos ADD COLUMN ${nome} ${tipo}`);
    }
    conn.exec('CREATE INDEX IF NOT EXISTS agendamentos_data_idx ON agendamentos(data_consulta)');
  }
  const artigos = colunas('artigos');
  conn.exec(`CREATE TABLE IF NOT EXISTS agendamento_envios (
    operacao TEXT PRIMARY KEY, assinatura TEXT NOT NULL,
    agendamento_id INTEGER REFERENCES agendamentos(id) ON DELETE SET NULL
  )`);
  if (artigos.size && !artigos.has('conteudo_html')) conn.exec('ALTER TABLE artigos ADD COLUMN conteudo_html TEXT');
  conn.exec(`
    CREATE TABLE IF NOT EXISTS sessoes (
      sid TEXT PRIMARY KEY, dados TEXT NOT NULL, expira INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessoes_expira_idx ON sessoes(expira);
    CREATE TABLE IF NOT EXISTS sessoes_revogadas (sid TEXT PRIMARY KEY, expira INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessoes_revogadas_expira_idx ON sessoes_revogadas(expira);
    CREATE TABLE IF NOT EXISTS rate_limits (
      escopo TEXT NOT NULL, chave TEXT NOT NULL, total INTEGER NOT NULL, expira INTEGER NOT NULL,
      PRIMARY KEY (escopo, chave)
    );
    CREATE INDEX IF NOT EXISTS rate_limits_expira_idx ON rate_limits(escopo, expira);
    CREATE TABLE IF NOT EXISTS financeiro_eventos (
      provedor TEXT NOT NULL, evento TEXT NOT NULL,
      agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE RESTRICT,
      registrado_em INTEGER NOT NULL, PRIMARY KEY (provedor, evento)
    );
    CREATE TABLE IF NOT EXISTS financeiro_consultas_admin (
      id INTEGER PRIMARY KEY,
      admin_id INTEGER NOT NULL,
      agendamento_id INTEGER NOT NULL,
      iniciado_em INTEGER NOT NULL,
      concluido_em INTEGER,
      resultado TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agendamentos_teste_descartados (
      agendamento_id INTEGER PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
      admin_id INTEGER NOT NULL,
      descartado_em INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS financeiro_efeitos (
      agendamento_id INTEGER PRIMARY KEY REFERENCES agendamentos(id) ON DELETE RESTRICT,
      status TEXT NOT NULL CHECK(status IN ('confirmado','cancelado','pendente')),
      tentativa_apos INTEGER NOT NULL DEFAULT 0,
      lease TEXT,
      agenda_pronta INTEGER NOT NULL DEFAULT 0 CHECK(agenda_pronta IN (0,1))
    );
  `);
  conn.exec(`
    CREATE TABLE IF NOT EXISTS sheets_efeitos (
      agendamento_id INTEGER PRIMARY KEY,
      revisao INTEGER NOT NULL DEFAULT 1,
      sincronizada INTEGER NOT NULL DEFAULT 0,
      tentativas INTEGER NOT NULL DEFAULT 0,
      tentativa_apos INTEGER NOT NULL DEFAULT 0,
      lease TEXT,
      falha TEXT
    );
    CREATE TABLE IF NOT EXISTS whatsapp_efeitos (
      agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE CASCADE,
      evento TEXT NOT NULL,
      registrado INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (agendamento_id, evento)
    );
    CREATE TABLE IF NOT EXISTS agendamento_historico (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agendamento_id INTEGER NOT NULL REFERENCES agendamentos(id) ON DELETE RESTRICT,
      tipo TEXT NOT NULL,
      data_anterior TEXT,
      horario_anterior TEXT,
      data_nova TEXT,
      horario_novo TEXT,
      criado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  const efeitos = colunas('financeiro_efeitos');
  if (!efeitos.has('revisao')) conn.exec('ALTER TABLE financeiro_efeitos ADD COLUMN revisao INTEGER NOT NULL DEFAULT 1');
  if (!efeitos.has('atualizar_agenda')) conn.exec('ALTER TABLE financeiro_efeitos ADD COLUMN atualizar_agenda INTEGER NOT NULL DEFAULT 0');
  if (agenda.size) conn.exec(`
    CREATE INDEX IF NOT EXISTS agendamentos_modalidade_idx ON agendamentos(tipo_atendimento);
    CREATE TABLE IF NOT EXISTS modalidades_historico (id TEXT PRIMARY KEY NOT NULL);
    CREATE TRIGGER IF NOT EXISTS modalidades_preservar_historico
    BEFORE DELETE ON agendamentos BEGIN
      INSERT OR IGNORE INTO modalidades_historico(id) VALUES (OLD.tipo_atendimento);
    END;
    CREATE TRIGGER IF NOT EXISTS h07_nao_reusar_agendamento_descartado
    AFTER INSERT ON agendamentos
    WHEN EXISTS (SELECT 1 FROM agendamentos_teste_descartados WHERE agendamento_id=NEW.id)
    BEGIN
      SELECT RAISE(ABORT, 'Identificador de agendamento descartado');
    END;
    CREATE TRIGGER IF NOT EXISTS h03_agendamento_novo AFTER INSERT ON agendamentos BEGIN
      INSERT INTO sheets_efeitos(agendamento_id) VALUES (NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS h07_whatsapp_manual_pendente AFTER UPDATE OF payment_status ON agendamentos
    WHEN NEW.status='pendente' AND NEW.payment_status IN ('pending','checkout_criado')
      AND EXISTS (SELECT 1 FROM wa_consentimento WHERE id=NEW.id AND aceito>0 AND revogado IS NULL)
    BEGIN
      INSERT OR IGNORE INTO whatsapp_efeitos(agendamento_id,evento) VALUES (NEW.id,'pendente');
    END;
    CREATE TRIGGER IF NOT EXISTS h03_agendamento_estado
    AFTER UPDATE OF status, payment_status, data_consulta, horario ON agendamentos
    WHEN NEW.status IS NOT OLD.status OR NEW.payment_status IS NOT OLD.payment_status
      OR NEW.data_consulta IS NOT OLD.data_consulta OR NEW.horario IS NOT OLD.horario BEGIN
      INSERT INTO sheets_efeitos(agendamento_id) VALUES (NEW.id)
      ON CONFLICT(agendamento_id) DO UPDATE SET revisao=revisao+1, tentativas=0, falha=NULL,
        tentativa_apos=CASE WHEN lease IS NULL THEN 0 ELSE tentativa_apos END;
      INSERT OR IGNORE INTO whatsapp_efeitos(agendamento_id, evento)
        SELECT NEW.id, 'confirmacao' WHERE NEW.status='confirmado' AND OLD.status IS NOT NEW.status
          AND COALESCE(NEW.payment_status, '') NOT IN ('paid','approved');
      INSERT OR IGNORE INTO whatsapp_efeitos(agendamento_id, evento)
        SELECT NEW.id, 'pagamento' WHERE NEW.status='confirmado' AND NEW.payment_status IN ('paid','approved')
          AND COALESCE(OLD.payment_status, '') NOT IN ('paid','approved','pago_reconciliar');
      INSERT OR IGNORE INTO whatsapp_efeitos(agendamento_id, evento)
        SELECT NEW.id, 'cancelamento' WHERE NEW.status='cancelado' AND OLD.status IS NOT NEW.status
          AND NEW.payment_status IS NOT 'falha_checkout';
    END;
    INSERT OR IGNORE INTO sheets_efeitos(agendamento_id) SELECT id FROM agendamentos;
  `);
  migrarWhatsApp(conn, agenda.size > 0);
}

function transacao(fn) {
  conn.exec('BEGIN IMMEDIATE');
  try {
    const resultado = fn();
    if (resultado?.then) throw new TypeError('Transação SQLite exige callback síncrono.');
    conn.exec('COMMIT');
    return resultado;
  } catch (err) {
    conn.exec('ROLLBACK');
    throw err;
  }
}

const db = {
  async init() {
    if (!conn) {
      const arquivo = process.env.DATABASE_PATH;
      if (process.env.NODE_ENV === 'production' && (!arquivo || !path.isAbsolute(arquivo))) {
        throw new Error('DATABASE_PATH deve ser absoluto em produção.');
      }
      const target = path.resolve(arquivo || path.join(__dirname, 'blog.db'));
      databaseFile(target);
      conn = new DatabaseSync(target, { enableDoubleQuotedStringLiterals: false });
      try {
        conn.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
        transacao(migrar);
      } catch (err) {
        db.close();
        throw err;
      }
    } else {
      transacao(migrar);
    }
    return db;
  },
  prepare(sql) {
    const stmt = conn.prepare(sql);
    return {
      get: (...args) => {
        const linha = stmt.get(...args.flat());
        return linha ? { ...linha } : undefined;
      },
      all: (...args) => stmt.all(...args.flat()).map(linha => ({ ...linha })),
      run: (...args) => stmt.run(...args.flat()),
    };
  },
  exec(sql) { conn.exec(sql); },
  transacao,
  snapshot(destino) { conn.prepare('VACUUM INTO ?').run(destino); },
  close() { if (conn) conn.close(); conn = undefined; },
};

module.exports = db;
