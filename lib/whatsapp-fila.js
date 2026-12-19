'use strict';

const db = require('../database/db');
const cloud = require('./whatsapp-cloud');
const { momentoLocal, hojeLocal, MINUTO } = require('./horarios');
const { numeroWhatsApp: numero } = require('./telefone');

const MAX_TENTATIVAS = 4;
const ESTADOS = { aguardando: 'Aguardando envio', processando: 'Processando', aceito: 'Aceito pela API',
  enviado: 'Enviado', entregue: 'Entregue', lido: 'Lido', falha: 'Falha', indeterminado: 'Resultado indeterminado',
  cancelado: 'Cancelado na fila' };
const STATUS_META = { sent: 'enviado', delivered: 'entregue', read: 'lido', failed: 'falha' };
const ORDEM = { processando: 0, indeterminado: 0, aceito: 1, enviado: 2, falha: 3, entregue: 4, lido: 5 };
const enfileirar = (id, evento, revisao) => db.prepare(
  'INSERT OR IGNORE INTO wa_fila(agendamento_id,evento,revisao,atualizado) VALUES (?,?,?,?)').run(id, evento, revisao, Date.now());

function consentir(id, origem, aceito, recebimento = false) {
  const alterado = db.prepare('INSERT OR IGNORE INTO wa_consentimento(id,aceito,origem) VALUES (?,?,?)')
    .run(id, aceito ? Date.now() : 0, origem).changes;
  if (alterado && aceito && recebimento) {
    db.prepare(`INSERT OR IGNORE INTO wa_fila(agendamento_id,evento,revisao,atualizado)
      SELECT ?, 'recebido', 0, ? FROM wa_regras WHERE evento='recebido' AND ativo=1
      AND (SELECT valor FROM wa_config WHERE chave='automatico')='1'
      AND EXISTS (SELECT 1 FROM wa_config WHERE chave='conexao')
      AND EXISTS (SELECT 1 FROM wa_config WHERE chave='webhook')`).run(id, Date.now());
  }
}

function autorizarManual(id) {
  db.prepare(`INSERT INTO wa_consentimento(id,aceito,origem) VALUES (?,?,'autorizacao_registrada_admin')
    ON CONFLICT(id) DO UPDATE SET aceito=excluded.aceito,revogado=NULL,origem=excluded.origem,revisao=revisao+1
    WHERE wa_consentimento.aceito=0 OR wa_consentimento.revogado IS NOT NULL`).run(id, Date.now());
}

function revogar(id) {
  db.prepare('UPDATE wa_consentimento SET revogado=? WHERE id=? AND aceito>0 AND revogado IS NULL').run(Date.now(), id);
  db.prepare("UPDATE wa_fila SET estado='cancelado', atualizado=? WHERE agendamento_id=? AND estado='aguardando'")
    .run(Date.now(), id);
}

function prepararLembretes(cfg, agora) {
  if (!cfg.regras.lembrete?.ativo) return;
  const minutos = Number(db.prepare("SELECT valor FROM configuracoes WHERE chave='notificacoes_whatsapp_lembrete_minutos'").get()?.valor || 60);
  if (!Number.isInteger(minutos) || minutos < 1 || minutos > 10080) return;
  const limite = agora + minutos * MINUTO;
  const candidatos = db.prepare(`
    SELECT a.id,c.revisao,a.data_consulta,a.horario FROM wa_consentimento c JOIN agendamentos a ON a.id=c.id
    WHERE c.aceito>0 AND c.revogado IS NULL AND a.status='confirmado'
      AND a.data_consulta BETWEEN ? AND ?
  `).all(hojeLocal(agora), hojeLocal(limite));
  for (const a of candidatos) {
    const inicio = momentoLocal(a.data_consulta, a.horario);
    if (inicio > agora && inicio <= limite) enfileirar(a.id, 'lembrete', a.revisao);
  }
}

function reivindicar() {
  return db.transacao(() => {
    const cfg = cloud.carregar();
    const agora = Date.now();
    db.prepare("UPDATE wa_fila SET estado='indeterminado',lease=NULL,atualizado=? WHERE estado='processando' AND lease<=?")
      .run(agora, agora);
    if (!cfg.pronto || Number(cfg.pausa || 0) > agora) return null;
    prepararLembretes(cfg, agora);
    const item = db.prepare(`
      SELECT f.*, a.telefone,a.data_consulta,a.horario,a.status,c.aceito,c.revogado,c.revisao AS atual,
        (SELECT max(w.registrado) FROM whatsapp_efeitos w WHERE w.agendamento_id=a.id
          AND (w.evento=f.evento OR (f.evento IN ('pagamento','confirmacao') AND w.evento IN ('pagamento','confirmacao')))) AS manual
      FROM wa_fila f JOIN agendamentos a ON a.id=f.agendamento_id JOIN wa_consentimento c ON c.id=a.id
      WHERE f.estado='aguardando' AND f.proxima<=? AND NOT EXISTS (
        SELECT 1 FROM wa_fila WHERE estado='processando' AND lease>?
      ) ORDER BY f.atualizado,f.rowid LIMIT 1
    `).get(agora, agora);
    if (!item) return null;
    const regra = cfg.regras[item.evento];
    const destino = numero(item.telefone);
    const obsoleto = !regra?.ativo || !item.aceito || item.revogado || !destino ||
      (item.manual && (item.manual === 1 || item.manual >= item.atualizado)) ||
      (item.evento !== 'recebido' && item.revisao !== item.atual) ||
      (item.evento === 'cancelamento' ? item.status !== 'cancelado' : item.status === 'cancelado') ||
      (item.evento === 'lembrete' && (item.status !== 'confirmado' || !(momentoLocal(item.data_consulta, item.horario) > agora)));
    if (obsoleto) {
      db.prepare("UPDATE wa_fila SET estado='cancelado', atualizado=? WHERE id=?").run(agora, item.id);
      return { ignorado: true };
    }
    const lease = agora + 60_000;
    db.prepare("UPDATE wa_fila SET estado='processando',lease=?,tentativas=tentativas+1,telefone_id=?,conta_id=?,atualizado=? WHERE id=?")
      .run(lease, cfg.phone_id, cfg.waba_id, agora, item.id);
    return { cfg, item, regra, destino, lease };
  });
}

function idValido(id) { return typeof id === 'string' && /^[A-Za-z0-9._=+/-]{1,512}$/.test(id); }
function codigoValido(codigo) { return Number.isSafeInteger(codigo) && codigo >= 0 ? codigo : null; }

async function enviar({ cfg, item, regra, destino, lease }) {
  const valores = { data: item.data_consulta.split('-').reverse().join('/'), horario: item.horario };
  const template = { name: regra.modelo, language: { code: regra.idioma } };
  if (regra.parametros.length) {
    template.components = [{ type: 'body', parameters: regra.parametros.map(campo => ({ type: 'text', text: valores[campo] })) }];
  }
  let estado = 'indeterminado', provedor = null, codigo = null, proxima = 0;
  try {
    const { status, dados, espera } = await cloud.graph(cfg, cfg.phone_id + '/messages', {
      messaging_product: 'whatsapp', to: destino, type: 'template', template, biz_opaque_callback_data: item.id,
    });
    codigo = codigoValido(dados?.error?.code);
    if (status >= 200 && status < 300 && idValido(dados?.messages?.[0]?.id)) {
      estado = 'aceito';
      provedor = dados.messages[0].id;
    } else if ((status === 429 || [4, 130429, 131056, 80007].includes(codigo)) && status < 500 && dados?.error) {
      estado = item.tentativas + 1 < MAX_TENTATIVAS ? 'aguardando' : 'falha';
      proxima = Date.now() + Math.max(espera, MINUTO * 2 ** item.tentativas);
    } else if (status >= 400 && status < 500 && status !== 408 && dados?.error) {
      estado = 'falha';
    }
  } catch {
    // Timeout, erro de rede e resposta ambígua não provam que a Meta recusou o envio.
  }
  db.transacao(() => {
    const atual = proxima ? cloud.carregar() : null;
    if (atual && atual.phone_id === cfg.phone_id && atual.waba_id === cfg.waba_id) {
      cloud.set('pausa', Math.max(proxima, Number(atual.pausa || 0)));
    }
    if (estado === 'aguardando' && (!atual.pronto || atual.phone_id !== cfg.phone_id || atual.waba_id !== cfg.waba_id ||
        atual.access_token !== cfg.access_token || JSON.stringify(atual.regras[item.evento]) !== JSON.stringify(regra))) {
      estado = 'cancelado';
    }
    db.prepare(`UPDATE OR IGNORE wa_fila SET estado=?, provedor_id=?, codigo=?, proxima=?, lease=NULL, atualizado=?
      WHERE id=? AND estado='processando' AND lease=?`)
      .run(estado, provedor, codigo, proxima, Date.now(), item.id, lease);
  });
}

async function processar() {
  for (let i = 0; i < 10; i++) {
    const job = reivindicar();
    if (!job) return;
    if (!job.ignorado) await enviar(job);
  }
}

function atualizarStatus(cfg, mensagem) {
  const estado = Object.hasOwn(STATUS_META, mensagem?.status) && STATUS_META[mensagem.status];
  if (!estado || !idValido(mensagem.id)) return;
  const chave = typeof mensagem.biz_opaque_callback_data === 'string' && /^[a-f0-9]{32}$/.test(mensagem.biz_opaque_callback_data)
    ? mensagem.biz_opaque_callback_data : '';
  const item = db.prepare(`SELECT id,estado,provedor_id FROM wa_fila WHERE telefone_id=? AND conta_id=?
    AND (provedor_id=? OR (id=? AND provedor_id IS NULL AND estado IN ('processando','indeterminado')))
    ORDER BY provedor_id IS NULL LIMIT 1`).get(cfg.phone_id, cfg.waba_id, mensagem.id, chave);
  if (!item || !Object.hasOwn(ORDEM, item.estado) || ORDEM[estado] <= ORDEM[item.estado]) return;
  db.prepare('UPDATE OR IGNORE wa_fila SET estado=?,provedor_id=?,codigo=?,lease=NULL,atualizado=? WHERE id=?')
    .run(estado, mensagem.id, codigoValido(mensagem.errors?.[0]?.code), Date.now(), item.id);
}

function receber(cfg, payload) {
  if (!cfg.phone_id || !cfg.waba_id || payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return;
  db.transacao(() => {
    const atual = cloud.carregar();
    if (atual.phone_id !== cfg.phone_id || atual.waba_id !== cfg.waba_id || !cloud.igual(atual.app_secret, cfg.app_secret)) return;
    for (const entrada of payload.entry) {
      if (entrada?.id !== cfg.waba_id || !Array.isArray(entrada.changes)) continue;
      for (const { field, value } of entrada.changes.filter(Boolean)) {
        if (field !== 'messages' || value?.metadata?.phone_number_id !== cfg.phone_id) continue;
        cloud.set('retorno', Date.now());
        for (const status of Array.isArray(value.statuses) ? value.statuses : []) atualizarStatus(cfg, status);
        for (const mensagem of Array.isArray(value.messages) ? value.messages : []) {
          if (mensagem?.type !== 'text' || !/^(sair|parar|stop)$/i.test(String(mensagem.text?.body || '').trim())) continue;
          const telefone = numero(mensagem.from);
          const recebido = Number(mensagem.timestamp) * 1000;
          if (!telefone || !Number.isSafeInteger(recebido) || recebido <= 0 || recebido > Date.now() + MINUTO) continue;
          const candidatos = db.prepare(`SELECT a.id,a.telefone FROM wa_consentimento c JOIN agendamentos a ON a.id=c.id
            WHERE c.revogado IS NULL AND c.aceito>0 AND c.aceito/1000<=?`).all(recebido / 1000);
          for (const a of candidatos) if (numero(a.telefone) === telefone) revogar(a.id);
        }
      }
    }
  });
}

module.exports = { consentir, autorizarManual, revogar, processar, receber, ESTADOS };
