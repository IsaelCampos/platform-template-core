'use strict';

const db = require('../database/db');
const sheetsFila = require('./sheets-fila');
const calendar = require('./calendar');
const { DURACAO_MIN, duracaoAgendamento } = require('./horarios');
const { comDisponibilidade } = require('./disponibilidade');
const { valorEmCentavos } = require('./payments');
const { createHash, randomUUID } = require('node:crypto');
const { decrypt } = require('./secure-credentials');
const { contaMercadoPago } = require('./ambiente-pagamento');

const CREDENCIAIS_PRIVADAS = new Set([
  'stripe_secret_key', 'stripe_webhook_secret',
  'mercadopago_access_token', 'mercadopago_access_token_teste',
  'mercadopago_access_token_producao', 'mercadopago_webhook_secret',
  'mercadopago_webhook_secret_teste', 'mercadopago_webhook_secret_producao',
]);

function getCfg() {
  const cfg = {};
  for (const row of db.prepare("SELECT chave,valor FROM configuracoes WHERE chave <> 'central_visual_v1'").all()) {
    if (row.chave === 'google_calendar_credencial') continue;
    if (row.chave === 'notificacoes_whatsapp_webhook_token') {
      cfg[row.chave] = Boolean(row.valor);
      continue;
    }
    cfg[row.chave] = CREDENCIAIS_PRIVADAS.has(row.chave) ? decrypt(row.valor) : row.valor;
  }
  return cfg;
}

function getManualStats() {
  return Object.fromEntries(
    db.prepare('SELECT chave,valor FROM estatisticas').all().map(r => [r.chave, Number(r.valor)])
  );
}

function getAutoStats() {
  try {
    const brt = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
    const hoje = brt.toISOString().slice(0, 10);
    const ds = brt.getDay() || 7;
    const inicioSemana = new Date(brt);
    inicioSemana.setDate(brt.getDate() - (ds - 1));
    const contar = (where, params) =>
      db.prepare(`SELECT COUNT(*) as n FROM agendamentos WHERE status='confirmado' AND ${where}`).get(...params).n;

    const rows = db.prepare("SELECT tipo_atendimento, duracao_minutos FROM agendamentos WHERE status='confirmado'").all();
    const totalMin = rows.reduce((acc, r) => acc + (duracaoAgendamento(r) || 60), 0);

    return {
      atendimentos_hoje: contar('data_consulta=?', [hoje]),
      atendimentos_semana: contar('data_consulta>=?', [inicioSemana.toISOString().slice(0, 10)]),
      atendimentos_mes: contar('data_consulta LIKE ?', [hoje.slice(0, 7) + '%']),
      atendimentos_ano: contar('data_consulta LIKE ?', [hoje.slice(0, 4) + '%']),
      total_horas: Math.round((totalMin / 60) * 10) / 10,
    };
  } catch (_) {
    return {
      atendimentos_hoje: 0,
      atendimentos_semana: 0,
      atendimentos_mes: 0,
      atendimentos_ano: 0,
      total_horas: 0,
    };
  }
}

function getMergedStats() {
  const manuais = getManualStats();
  const automaticas = getAutoStats();

  return {
    atendimentos_hoje: (manuais.atendimentos_hoje || 0) + (automaticas.atendimentos_hoje || 0),
    atendimentos_semana: (manuais.atendimentos_semana || 0) + (automaticas.atendimentos_semana || 0),
    atendimentos_mes: (manuais.atendimentos_mes || 0) + (automaticas.atendimentos_mes || 0),
    atendimentos_ano: (manuais.atendimentos_ano || 0) + (automaticas.atendimentos_ano || 0),
    total_horas: Math.round((((manuais.total_horas || 0) + (automaticas.total_horas || 0)) * 10)) / 10,
  };
}

async function anexarEventoAgendaSeNecessario(agend, cfg) {
  if (!agend || agend.calendar_event_id) return agend;

  const agendaCfg = cfg || getCfg();
  const idExterno = createHash('sha256').update(`blog:${agend.id}:${agend.payment_reference || agend.criado}`).digest('hex');
  const result = await calendar.criarEventoPsicologo(agend, agendaCfg, idExterno);
  if (!result.ok && result.motivo !== 'sem_configuracao') throw new Error('Calendar não confirmou o efeito.');

  if (result.ok && result.eventId) {
    db.prepare('UPDATE agendamentos SET calendar_event_id=? WHERE id=?').run(result.eventId, agend.id);
    agend.calendar_event_id = result.eventId;
  }

  return agend;
}

async function sincronizarEventoAgenda(id, cfg) {
  return serializar(id, async () => {
    const agend = buscarAgendamento(id);
    if (!agend) return { ok: false, motivo: 'Agendamento não encontrado.' };
    if (agend.status !== 'confirmado') return { ok: false, motivo: 'A agenda só é sincronizada após confirmação.' };
    db.transacao(() => {
      if (buscarAgendamento(id)?.status === 'confirmado') enfileirar(id, 'confirmado', true);
    });
    await processarEfeitos(id, cfg);
    const atual = buscarAgendamento(id);
    if (!atual?.calendar_event_id || efeitoPendente(id)) return { ok: false, motivo: 'Sincronização pendente.' };
    return { ok: true, agendamento: atual };
  });
}

function arquivarAgendamento(id, arquivado = true) {
  const agend = buscarAgendamento(id);
  if (!agend) return { ok: false, motivo: 'Agendamento não encontrado.' };
  db.prepare('UPDATE agendamentos SET arquivado_em=? WHERE id=?').run(arquivado ? new Date().toISOString() : null, id);
  return { ok: true, agendamento: buscarAgendamento(id) };
}

async function reagendarAgendamento(id, data, horario, cfg) {
  return serializar(id, async () => {
    const atual = buscarAgendamento(id);
    if (!atual) return { ok: false, motivo: 'Agendamento não encontrado.' };
    if (atual.data_consulta === data && atual.horario === horario) return { ok: true, agendamento: atual };
    if (atual.status === 'cancelado' || atual.payment_status === 'indeterminado' || atual.payment_status === 'pago_reconciliar') {
      return { ok: false, motivo: 'Este agendamento não pode ser reagendado.' };
    }
    const aplicado = await comDisponibilidade(data, atual.tipo_atendimento, (_r, livre) => {
      if (!livre) return false;
      const linha = buscarAgendamento(id);
      if (!linha || linha.data_consulta !== atual.data_consulta || linha.horario !== atual.horario ||
          linha.status !== atual.status || linha.payment_status !== atual.payment_status) return false;
      const alterado = db.prepare(`UPDATE agendamentos SET data_consulta=?, horario=? WHERE id=? AND data_consulta=? AND horario=?`).run(
        data, horario, id, atual.data_consulta, atual.horario
      ).changes;
      if (!alterado) return false;
      db.prepare(`INSERT INTO agendamento_historico (agendamento_id,tipo,data_anterior,horario_anterior,data_nova,horario_novo) VALUES (?,?,?,?,?,?)`)
        .run(id, 'reagendamento', atual.data_consulta, atual.horario, data, horario);
      db.prepare(`INSERT OR IGNORE INTO whatsapp_efeitos (agendamento_id,evento) VALUES (?, 'reagendamento')`).run(id);
      if (linha.calendar_event_id || linha.status === 'confirmado') enfileirar(id, linha.status, true);
      return true;
    }, { hora: horario, ignorarId: id });
    if (!aplicado) return { ok: false, motivo: 'O horário não está disponível ou o agendamento foi alterado.' };
    await processarEfeitos(id, cfg);
    return { ok: true, agendamento: buscarAgendamento(id) };
  });
}

const operacoes = new Map();
function serializar(id, operar) {
  const anterior = operacoes.get(id) || Promise.resolve();
  const atual = anterior.catch(() => {}).then(operar);
  operacoes.set(id, atual);
  return atual.finally(() => {
    if (operacoes.get(id) === atual) operacoes.delete(id);
  });
}

const buscarAgendamento = id => db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
const pixManual = a => !a.payment_provider || a.payment_provider === 'pix_manual';
const pago = status => ['paid', 'approved', 'pago_reconciliar'].includes(status);
const semCobranca = status => ['falha_checkout', 'expirado'].includes(status);

function enfileirar(id, status, atualizarAgenda = false) {
  db.prepare(`
    INSERT INTO financeiro_efeitos(agendamento_id,status,atualizar_agenda) VALUES (?,?,?)
    ON CONFLICT(agendamento_id) DO UPDATE SET status=excluded.status, revisao=revisao+1,
      atualizar_agenda=excluded.atualizar_agenda, agenda_pronta=0,
      tentativa_apos=CASE WHEN lease IS NULL THEN 0 ELSE tentativa_apos END
  `).run(id, status, +atualizarAgenda);
}

function efeitoPendente(id) {
  return !!db.prepare("SELECT 1 FROM financeiro_efeitos WHERE agendamento_id=? AND (status='confirmado' OR atualizar_agenda=1) AND agenda_pronta=0").get(id);
}

async function processarEfeitos(id = null, cfg) {
  const agora = Date.now();
  const ids = id === null
    ? db.prepare('SELECT agendamento_id AS id FROM financeiro_efeitos WHERE tentativa_apos<=? ORDER BY tentativa_apos LIMIT 20').all(agora)
    : [{ id }];
  for (const item of ids) {
    const lease = randomUUID();
    const inicio = Date.now();
    const efeito = db.prepare(`
      UPDATE financeiro_efeitos SET tentativa_apos=?, lease=?
      WHERE agendamento_id=? AND tentativa_apos<=? RETURNING status,agenda_pronta,revisao,atualizar_agenda
    `).get(inicio + 300_000, lease, item.id, inicio);
    if (!efeito) continue;
    try {
      const agend = buscarAgendamento(item.id);
      if (efeito.atualizar_agenda && agend.calendar_event_id) {
        const resultado = await calendar.atualizarEventoPsicologo(agend, cfg || getCfg(), agend.calendar_event_id);
        if (!resultado.ok) throw new Error('Calendar não confirmou a atualização.');
      } else if (efeito.status === 'confirmado' && !efeito.agenda_pronta) {
        await anexarEventoAgendaSeNecessario(agend, cfg || getCfg());
      }
      db.transacao(() => {
        db.prepare('DELETE FROM financeiro_efeitos WHERE agendamento_id=? AND lease=? AND revisao=?')
          .run(item.id, lease, efeito.revisao);
        db.prepare('UPDATE financeiro_efeitos SET tentativa_apos=0, lease=NULL WHERE agendamento_id=? AND lease=?')
          .run(item.id, lease);
      });
    } catch (_) {
      db.prepare('UPDATE financeiro_efeitos SET tentativa_apos=CASE WHEN revisao=? THEN ? ELSE 0 END,lease=NULL WHERE agendamento_id=? AND lease=?')
        .run(efeito.revisao, Date.now() + 60_000, item.id, lease);
    }
  }
}

function atualizarStatusAgendamento(id, status) {
  return serializar(id, async () => {
    const agend = buscarAgendamento(id);
    if (!agend) return { ok: false, motivo: 'Agendamento não encontrado.' };
    if (agend.status !== status) {
      if (efeitoPendente(id)) return { ok: false, motivo: 'Aguarde a sincronização do agendamento.' };
      if (!pixManual(agend) && !(status === 'cancelado' && agend.status === 'confirmado' && pago(agend.payment_status))) {
        return { ok: false, motivo: 'A confirmação ou liberação deste checkout depende da reconciliação com o provedor.' };
      }
      // Não libera o horário enquanto um evento de agenda existente não puder ser removido.
      if (status !== 'confirmado' && agend.calendar_event_id) {
        const removido = await calendar.cancelarEvento(agend.calendar_event_id);
        if (!removido.ok) return { ok: false, motivo: 'Não foi possível remover o evento da agenda. Tente novamente.' };
        agend.calendar_event_id = null;
      }
      const atualizar = () => {
        const alterado = db.prepare(`
          UPDATE agendamentos SET status=?, calendar_event_id=?
          WHERE id=? AND status=? AND NOT EXISTS (
            SELECT 1 FROM financeiro_efeitos WHERE agendamento_id=? AND (status='confirmado' OR atualizar_agenda=1) AND agenda_pronta=0
          )
        `).run(status, agend.calendar_event_id, id, agend.status, id).changes;
        if (alterado) enfileirar(id, status);
        return !!alterado;
      };
      const aplicado = agend.status === 'cancelado'
        ? await comDisponibilidade(agend.data_consulta, agend.tipo_atendimento, (_r, livre) => livre && atualizar(), {
          hora: agend.horario, ignorarId: id,
        })
        : db.transacao(atualizar);
      if (!aplicado) return { ok: false, motivo: 'O horário não está mais disponível.' };
      agend.status = status;
      await processarEfeitos(id);
    }
    return { ok: true, agendamento: agend };
  });
}

const candidatoExclusao = `
  a.calendar_event_id IS NULL AND COALESCE(a.comprovante,'')=''
  AND COALESCE(a.payment_external_id,'')='' AND COALESCE(a.payment_checkout_url,'')=''
  AND COALESCE(a.payment_payload,'')=''
  AND ((COALESCE(a.payment_provider,'pix_manual')='pix_manual' AND a.status IN ('pendente','cancelado')
        AND COALESCE(a.payment_status,'manual_pending')='manual_pending')
    OR (a.status='cancelado' AND a.payment_status='falha_checkout'))
  AND NOT EXISTS (SELECT 1 FROM financeiro_eventos WHERE agendamento_id=a.id)
  AND NOT EXISTS (SELECT 1 FROM financeiro_efeitos WHERE agendamento_id=a.id)
  AND NOT EXISTS (SELECT 1 FROM agendamento_historico WHERE agendamento_id=a.id)
`;

function resumoExclusao() {
  return db.prepare(`SELECT COUNT(CASE WHEN ${candidatoExclusao} THEN 1 END) AS elegiveis,
    COUNT(*) - COUNT(CASE WHEN ${candidatoExclusao} THEN 1 END) AS protegidos FROM agendamentos a`).get();
}

function removerElegivel(id) {
  const resultado = db.prepare(`DELETE FROM agendamentos AS a WHERE id=? AND (${candidatoExclusao})`).run(id);
  if (resultado.changes) sheetsFila.excluir(id);
  return resultado.changes;
}

function limparAgendamentosElegiveis() {
  return db.transacao(() => {
    const candidatos = db.prepare(`SELECT id FROM agendamentos a WHERE ${candidatoExclusao}`).all();
    for (const { id } of candidatos) removerElegivel(id);
    return candidatos.length;
  });
}

function excluirAgendamento(id) {
  return serializar(id, () => db.transacao(() => {
    const agend = buscarAgendamento(id);
    if (!agend) return { ok: false, motivo: 'Agendamento não encontrado.' };
    if (removerElegivel(id)) return { ok: true };
    return { ok: false, motivo: 'Agendamento protegido. Use Arquivar para preservar o histórico e os vínculos existentes.' };
  }));
}

async function registrarPagamento(id, evento) {
  db.transacao(() => {
    const agend = buscarAgendamento(id);
    if (!agend || agend.payment_provider !== evento.provider) return;
    if (!evento.corresponde(agend)) return;
    const chave = evento.chave || createHash('sha256').update(JSON.stringify([
      id, evento.externalId, evento.payload.id, evento.status,
      !!evento.expirado, evento.centavos, evento.moeda,
    ])).digest('hex');
    const registradoEm = Date.now();
    const novo = db.prepare('INSERT OR IGNORE INTO financeiro_eventos VALUES (?,?,?,?)')
      .run(evento.provider, chave, id, registradoEm).changes;
    if (!novo || pago(agend.payment_status)) return;
    const valorValido = evento.centavos === valorEmCentavos(agend.valor) && evento.centavos > 0 &&
      evento.moeda === 'brl';
    const tardio = agend.status !== 'pendente' || semCobranca(agend.payment_status);
    const confirmar = evento.pago && valorValido && !tardio;
    const expirar = evento.expirado && agend.status === 'pendente';
    // Um evento parcial não ressuscita estado terminal nem libera uma preferência ainda utilizável.
    if (!evento.pago && (tardio || !evento.status)) return;
    const status = confirmar ? 'confirmado' : expirar ? 'cancelado' : agend.status;
    const financeiro = evento.pago
      ? (confirmar ? evento.status : 'pago_reconciliar')
      : expirar && evento.status !== 'falha_checkout' ? 'expirado' : evento.status;
    db.prepare(`
      UPDATE agendamentos SET status=?, payment_status=?,
        payment_external_id=COALESCE(?, payment_external_id), payment_payload=?,
        payment_mp_conta=COALESCE(payment_mp_conta, ?),
        payment_recebido_em=COALESCE(payment_recebido_em, ?) WHERE id=?
    `).run(status, financeiro, evento.externalId, JSON.stringify(evento.payload),
      evento.provider === 'mercadopago' ? contaMercadoPago(evento.payload) : null,
      confirmar ? registradoEm : null, id);
    if (confirmar || expirar) enfileirar(id, status);
  });
  await processarEfeitos(id);
}

module.exports = {
  DURACAO_MIN,
  getCfg,
  getManualStats,
  getAutoStats,
  getMergedStats,
  anexarEventoAgendaSeNecessario,
  sincronizarEventoAgenda,
  arquivarAgendamento,
  reagendarAgendamento,
  atualizarStatusAgendamento,
  excluirAgendamento,
  resumoExclusao,
  limparAgendamentosElegiveis,
  registrarPagamento,
  processarEfeitos,
};

