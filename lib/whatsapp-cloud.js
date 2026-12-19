'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const db = require('../database/db');
const { encrypt, decrypt, encryptionAvailable } = require('./secure-credentials');
const { origemPublica } = require('./notificacoes');

const VERSION = 'v27.0';
const EVENTOS = {
  recebido: 'Agendamento recebido', pagamento: 'Pagamento confirmado', confirmacao: 'Consulta confirmada',
  reagendamento: 'Reagendamento', cancelamento: 'Cancelamento', lembrete: 'Lembrete de consulta',
};
const PARAMETROS = { data: 'Data', horario: 'Horário' };
const SEGREDOS = ['access_token', 'app_secret', 'verify_token'];
const get = chave => db.prepare('SELECT valor FROM wa_config WHERE chave=?').get(chave)?.valor || '';
const set = (chave, valor) => db.prepare('INSERT OR REPLACE INTO wa_config VALUES (?,?)').run(chave, String(valor));
const automatico = modo => modo === 'automatico' || modo === 'hibrido';
const invalida = () => Object.assign(new Error('Configuração inválida do WhatsApp.'), { status: 400 });

function carregar() {
  const cfg = Object.fromEntries(db.prepare('SELECT chave,valor FROM wa_config').all().map(row => [row.chave, row.valor]));
  for (const campo of SEGREDOS) {
    try { cfg[campo] = cfg[campo]?.startsWith('enc:v1:') ? decrypt(cfg[campo]) : ''; }
    catch { cfg[campo] = ''; }
  }
  const manual = db.prepare("SELECT valor FROM configuracoes WHERE chave='notificacoes_whatsapp_ativado'").get()?.valor === '1';
  cfg.modo = cfg.automatico === '1' ? manual ? 'hibrido' : 'automatico' : manual ? 'manual' : 'desativado';
  cfg.regras = Object.fromEntries(db.prepare('SELECT * FROM wa_regras').all().map(row => [
    row.evento, { ...row, parametros: JSON.parse(row.parametros) },
  ]));
  cfg.configurado = !!(cfg.phone_id && cfg.waba_id && SEGREDOS.every(campo => cfg[campo]));
  cfg.pronto = cfg.configurado && !!cfg.conexao && !!cfg.webhook && !!origemPublica() && automatico(cfg.modo);
  return cfg;
}

function painel() {
  const cfg = carregar();
  const { modo, regras, phone_id, waba_id, configurado, pronto, conexao, webhook, retorno, teste } = cfg;
  const origem = origemPublica();
  return { modo, regras, phone_id, waba_id, configurado, pronto, conexao, webhook, retorno, teste,
    url: origem ? origem + '/webhooks/whatsapp' : '', segredos: SEGREDOS.map(campo => ({ campo, presente: !!get(campo), legivel: !!cfg[campo] })) };
}

function salvar(body) {
  return db.transacao(() => salvarConfig(body));
}

function salvarConfig(body) {
  if (!['desativado', 'manual', 'automatico', 'hibrido'].includes(body.modo)) throw invalida();
  const anterior = carregar();
  const valores = { automatico: automatico(body.modo) ? '1' : '0' };
  for (const campo of ['phone_id', 'waba_id']) {
    if (typeof body[campo] !== 'string' || !/^(?:[0-9]{5,30})?$/.test(body[campo].trim())) throw invalida();
    valores[campo] = body[campo].trim();
  }
  for (const campo of SEGREDOS) {
    const valor = body[campo] ?? '';
    const remover = body['remover_' + campo] === '1';
    if (typeof valor !== 'string' || valor.length > 4096 || /\s/.test(valor.trim()) || (remover && valor.trim())) throw invalida();
    if (remover) valores[campo] = '';
    else if (valor.trim() && valor.trim() !== anterior[campo]) {
      if (!encryptionAvailable()) throw Object.assign(new Error('Configure CREDENTIALS_ENCRYPTION_KEY antes de gravar segredos.'), { status: 400 });
      valores[campo] = encrypt(valor.trim());
    }
  }
  const regras = Object.keys(EVENTOS).map(evento => {
    const ativo = body['ativo_' + evento] === '1' ? 1 : 0;
    const modelo = body['modelo_' + evento] ?? '';
    const idioma = body['idioma_' + evento] ?? 'pt_BR';
    const campos = body['parametros_' + evento] ?? '';
    if (typeof modelo !== 'string' || !/^[a-z0-9_]{0,128}$/.test(modelo) || (ativo && !modelo) ||
        typeof idioma !== 'string' || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(idioma) ||
        typeof campos !== 'string' || !/^(?:(?:data|horario)(?:,(?:data|horario))?)?$/.test(campos)) throw invalida();
    return { evento, ativo, modelo, idioma, parametros: campos ? campos.split(',') : [] };
  });
  const mudouConta = Object.keys(valores).some(chave => chave !== 'automatico' && valores[chave] !== get(chave));
  const mudouRegras = regras.some(regra => JSON.stringify(regra) !== JSON.stringify(anterior.regras[regra.evento]));
  for (const [chave, valor] of Object.entries(valores)) set(chave, valor);
  const manual = body.modo === 'manual' || body.modo === 'hibrido';
  db.prepare("INSERT OR REPLACE INTO configuracoes VALUES ('notificacoes_whatsapp_ativado',?)").run(manual ? '1' : '0');
  const regra = db.prepare('INSERT OR REPLACE INTO wa_regras VALUES (?,?,?,?,?)');
  for (const row of regras) regra.run(row.evento, row.ativo, row.modelo, row.idioma, JSON.stringify(row.parametros));
  if (mudouConta || mudouRegras) db.exec("DELETE FROM wa_config WHERE chave IN ('conexao','teste')");
  if (mudouConta) db.exec("DELETE FROM wa_config WHERE chave IN ('webhook','retorno','pausa')");
  if (mudouConta || mudouRegras || !automatico(body.modo)) {
    db.prepare("UPDATE wa_fila SET estado='cancelado', atualizado=? WHERE estado='aguardando'").run(Date.now());
  }
}

async function graph(cfg, caminho, body) {
  const resposta = await fetch('https://graph.facebook.com/' + VERSION + '/' + caminho, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: 'Bearer ' + cfg.access_token, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const retry = resposta.headers.get('retry-after');
  const espera = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
  return { status: resposta.status, dados: await resposta.json().catch(() => null),
    espera: Number.isFinite(espera) ? Math.min(86_400_000, Math.max(0, espera)) : 0 };
}

function assinaturaConfig() {
  return JSON.stringify([db.prepare("SELECT chave,valor FROM wa_config WHERE chave IN ('phone_id','waba_id','access_token','app_secret','verify_token') ORDER BY chave").all(),
    db.prepare('SELECT * FROM wa_regras ORDER BY evento').all()]);
}

async function testar() {
  const [antes, cfg] = db.transacao(() => [assinaturaConfig(), carregar()]);
  let resultado = 'incompleto';
  try {
    if (cfg.configurado) {
      const conta = await graph(cfg, cfg.phone_id + '?fields=id');
      const vinculo = await graph(cfg, cfg.waba_id + '/phone_numbers?fields=id&limit=100');
      resultado = 'acesso';
      if (conta.status === 200 && conta.dados?.id === cfg.phone_id && vinculo.status === 200 &&
          vinculo.dados?.data?.some(item => item.id === cfg.phone_id)) {
        resultado = 'ok';
        for (const regra of Object.values(cfg.regras).filter(r => r.ativo)) {
          const q = new URLSearchParams({ name: regra.modelo, language: regra.idioma, status: 'APPROVED',
            fields: 'name,language,status,category,components,parameter_format', limit: '100' });
          const { status, dados } = await graph(cfg, cfg.waba_id + '/message_templates?' + q);
          if (status !== 200 || !dados?.data?.some(item => modeloCompativel(item, regra))) { resultado = 'modelo'; break; }
        }
      }
    }
  } catch { resultado = 'indisponivel'; }
  return db.transacao(() => {
    if (antes !== assinaturaConfig()) return 'alterado';
    set('teste', resultado);
    if (resultado === 'ok') set('conexao', Date.now());
    else db.exec("DELETE FROM wa_config WHERE chave='conexao'");
    return resultado;
  });
}

function modeloCompativel(item, regra) {
  if (item.name !== regra.modelo || item.language !== regra.idioma || item.status !== 'APPROVED' ||
      item.category !== 'UTILITY' || item.parameter_format === 'NAMED' || !Array.isArray(item.components)) return false;
  const corpo = item.components.find(campo => campo.type === 'BODY');
  if (typeof corpo?.text !== 'string' || item.components.some(campo =>
    !['BODY', 'FOOTER', 'HEADER'].includes(campo.type) ||
    (campo.type === 'HEADER' && (campo.format !== 'TEXT' || String(campo.text).includes('{{'))))) return false;
  const posicoes = new Set(Array.from(corpo.text.matchAll(/\{\{\s*(\d+)\s*\}\}/g), match => Number(match[1])));
  return posicoes.size === regra.parametros.length && regra.parametros.every((_, index) => posicoes.has(index + 1));
}

function igual(a, b) {
  return typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function assinaturaValida(raw, assinatura, segredo) {
  return Buffer.isBuffer(raw) && !!segredo && igual(assinatura, 'sha256=' + createHmac('sha256', segredo).update(raw).digest('hex'));
}

module.exports = { EVENTOS, PARAMETROS, carregar, painel, salvar, testar, graph, set, igual, assinaturaValida };
