// lib/calendar.js — Google Calendar via Service Account
// NOTA: Service Accounts NÃO podem convidar attendees sem Domain-Wide Delegation.
// Solução: criamos o evento SEM attendees. O paciente adiciona à própria agenda
// via link Google Calendar ou arquivo .ics gerados na confirmação do agendamento.
'use strict';

const { google } = require('googleapis');
const path       = require('path');
const fs         = require('fs');
const crypto     = require('crypto');
const { FUSO, duracaoAgendamento, intervalo } = require('./horarios');
const db = require('../database/db');
const { decrypt, encrypt } = require('./secure-credentials');

//const CRED_PATH   = path.join(__dirname, '..', 'credentials', 'google-credentials.json');
//const CALENDAR_ID = process.env.GOOGLE_CALENDAR_ID || '';

const CRED_PATH = process.env.GOOGLE_CALENDAR_CREDENTIALS || process.env.GOOGLE_APPLICATION_CREDENTIALS ||
  path.resolve(__dirname, '..', 'credentials', 'google-credentials.json');

function destino() {
  return db.prepare("SELECT valor FROM configuracoes WHERE chave='google_calendar_id'").get()?.valor ??
    process.env.GOOGLE_CALENDAR_ID ?? '';
}

function credencialSalva() {
  return db.prepare("SELECT valor FROM configuracoes WHERE chave='google_calendar_credencial'").get()?.valor;
}

// Segredo para assinar tokens ICS (evita enumeração de IDs)
// const ICS_SECRET  = process.env.SESSION_SECRET || 'ics_secret_padrao';
const ICS_SECRET = process.env.ICS_SECRET || process.env.SESSION_SECRET;
if (!ICS_SECRET) throw new Error('ICS_SECRET ou SESSION_SECRET não configurado.');


// ── Auth ──────────────────────────────────────────────────────────────────────
// function getAuth() {
//   if (!fs.existsSync(CRED_PATH))
//     throw new Error('Credenciais não encontradas em credentials/google-credentials.json');
//   return new google.auth.GoogleAuth({
//     credentials: JSON.parse(fs.readFileSync(CRED_PATH, 'utf8')),
//     scopes: ['https://www.googleapis.com/auth/calendar']
//   });
// }

function getAuth() {
  const salva = credencialSalva();
  if (salva === '') throw new Error('Credencial da Agenda removida.');
  const credentials = JSON.parse(salva ? decrypt(salva) : fs.readFileSync(CRED_PATH, 'utf8'));

  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/calendar']
  });
}

function periodoConsulta(agend) {
  return intervalo(agend.data_consulta, agend.horario, duracaoAgendamento(agend) || 60);
}

const iso = instante => new Date(instante).toISOString();
const compacto = instante => iso(instante).replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const localCalendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const compactoLocal = instante => localCalendar.format(new Date(instante)).replace(/[-:]/g, '').replace(' ', 'T');
const textoICS = valor => String(valor || '').replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');

async function consultarOcupacao(inicio, fim) {
  const CALENDAR_ID = destino();
  if (!CALENDAR_ID || !configuracao().credencial) return [];
  const agenda = google.calendar({ version: 'v3', auth: getAuth() });
  const resposta = await agenda.freebusy.query({
    requestBody: { timeMin: iso(inicio), timeMax: iso(fim), items: [{ id: CALENDAR_ID }] },
  }, { timeout: 5000 });
  const calendario = resposta.data.calendars?.[CALENDAR_ID];
  if (calendario?.errors?.length || !Array.isArray(calendario?.busy)) {
    throw new Error('Disponibilidade externa indisponível.');
  }
  return calendario.busy.map(({ start, end }) => {
    const periodo = { inicio: Date.parse(start), fim: Date.parse(end) };
    if (!(periodo.inicio < periodo.fim)) throw new Error('Período externo inválido.');
    return periodo;
  });
}

// ── Cria evento no calendário do psicólogo ────────────────────────────────────
async function criarEventoPsicologo(agend, cfg, idExterno) {
  const CALENDAR_ID = destino();
  if (!CALENDAR_ID || !configuracao().credencial) {
    console.warn('⚠️  GOOGLE_CALENDAR_ID não configurado.');
    return { ok: false, motivo: 'sem_configuracao' };
  }
  try {
    const auth     = getAuth();
    const calendar = google.calendar({ version: 'v3', auth });
    const periodo = periodoConsulta(agend);

    const evento = {
      id: idExterno,
      summary:     `Consulta – ${agend.nome}`,
      description: `Tipo: ${agend.tipo_atendimento_nome || agend.tipo_atendimento}`,
      start: { dateTime: iso(periodo.inicio), timeZone: FUSO },
      end:   { dateTime: iso(periodo.fim), timeZone: FUSO },
      // SEM attendees — Service Account não tem permissão para convidar
      // sem Domain-Wide Delegation (requer Google Workspace pago)
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'email', minutes: 24 * 60 },
          { method: 'popup', minutes: 30 },
        ]
      },
      colorId: '6',
    };

    const resp = await calendar.events.insert({
      calendarId:  CALENDAR_ID,
      resource:    evento,
      sendUpdates: 'none', // não tenta enviar convites
    }, { timeout: 5000 });

    return { ok: true, eventId: resp.data.id, link: resp.data.htmlLink };

  } catch (err) {
    if (idExterno && Number(err.response?.status) === 409) return { ok: true, eventId: idExterno };
    return { ok: false, motivo: 'falha_google' };
  }
}

async function atualizarEventoPsicologo(agend, cfg, eventId) {
  const CALENDAR_ID = destino();
  if (!CALENDAR_ID || !eventId) return { ok: false, motivo: 'sem_configuracao' };
  try {
    const auth = getAuth();
    const calendar = google.calendar({ version: 'v3', auth });
    const periodo = periodoConsulta(agend);
    const evento = {
      id: eventId,
      summary: `Consulta – ${agend.nome}`,
      description: `Tipo: ${agend.tipo_atendimento_nome || agend.tipo_atendimento}`,
      start: { dateTime: iso(periodo.inicio), timeZone: FUSO },
      end: { dateTime: iso(periodo.fim), timeZone: FUSO },
      reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 24 * 60 }, { method: 'popup', minutes: 30 }] },
      colorId: '6',
    };
    const resp = await calendar.events.update({ calendarId: CALENDAR_ID, eventId, resource: evento, sendUpdates: 'none' }, { timeout: 5000 });
    return { ok: true, eventId: resp.data.id || eventId, link: resp.data.htmlLink };
  } catch (err) {
    if ([404, 410].includes(Number(err.response?.status))) return { ok: false, motivo: 'evento_nao_encontrado' };
    return { ok: false, motivo: 'falha_google' };
  }
}

// ── Cancela evento quando admin cancela agendamento ───────────────────────────
async function cancelarEvento(eventId) {
  const CALENDAR_ID = destino();
  if (!CALENDAR_ID || !eventId) return { ok: false };
  try {
    const auth     = getAuth();
    const calendar = google.calendar({ version: 'v3', auth });
    await calendar.events.delete({
      calendarId: CALENDAR_ID,
      eventId,
      sendUpdates: 'none',
    }, { timeout: 5000 });
    return { ok: true };
  } catch (err) {
    if ([404, 410].includes(Number(err.response?.status))) return { ok: true };
    return { ok: false };
  }
}

// ── Link Google Agenda para o PACIENTE (sem autenticação) ─────────────────────
function gerarLinkGoogleAgenda(agend, cfg) {
  const periodo = periodoConsulta(agend);
  const titulo  = encodeURIComponent(`Consulta – ${cfg?.sobre_nome || 'Psicólogo'}`);
  const detalhe = encodeURIComponent(`Tipo: ${agend.tipo_atendimento_nome || agend.tipo_atendimento}`);
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${titulo}&dates=${compacto(periodo.inicio)}/${compacto(periodo.fim)}&details=${detalhe}&ctz=${FUSO}`;
}

// ── Gera token ICS assinado com HMAC (evita enumeração de IDs) ────────────────
function gerarTokenICS(agendId) {
  const payload = String(agendId);
  const sig     = crypto.createHmac('sha256', ICS_SECRET).update(payload).digest('hex').slice(0, 16);
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

function verificarTokenICS(token) {
  try {
    const decoded   = Buffer.from(token, 'base64url').toString('utf8');
    const [id, sig] = decoded.split(':');
    const sigEsperado = crypto.createHmac('sha256', ICS_SECRET).update(id).digest('hex').slice(0, 16);
    if (!sig || sig.length !== sigEsperado.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sigEsperado))) return null;
    const n = parseInt(id, 10);
    return Number.isFinite(n) ? n : null;
  } catch (_) { return null; }
}


// ── Gera arquivo .ics ─────────────────────────────────────────────────────────
function gerarICS(agend, cfg) {
  const periodo = periodoConsulta(agend);
  const nomePsi = cfg?.sobre_nome || 'Psicólogo';
  const agora   = new Date().toISOString().replace(/[-:.]/g,'').slice(0,15) + 'Z';
  const uid     = `${crypto.createHash('sha256').update(`consulta:${agend.id}`).digest('hex').slice(0, 32)}@site`;

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Psicologia//Agendamento//PT',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${agora}`,
    `X-WR-TIMEZONE:${FUSO}`,
    `DTSTART;TZID=${FUSO}:${compactoLocal(periodo.inicio)}`,
    `DTEND;TZID=${FUSO}:${compactoLocal(periodo.fim)}`,
    `SUMMARY:${textoICS(`Consulta de psicologia - ${nomePsi}`)}`,
    `DESCRIPTION:${textoICS(`Tipo: ${agend.tipo_atendimento_nome || agend.tipo_atendimento}`)}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT30M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Lembrete: Consulta em 30 minutos',
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-PT1440M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Lembrete: Consulta amanhã',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function configuracao() {
  const salva = credencialSalva();
  const id = destino();
  return { destino: Boolean(id), id, propria: Boolean(salva),
    credencial: salva === '' ? false : Boolean(salva) || fs.existsSync(CRED_PATH) };
}

function salvarConfiguracao(id, texto, remover) {
  if (typeof id !== 'string' || id.length > 320 || /[\s\x00-\x1f]/.test(id)) throw new Error('ID de calendário inválido.');
  let cifra;
  if (remover) cifra = '';
  else if (texto) {
    if (texto.length > 16000) throw new Error('Credencial grande demais.');
    let dados;
    try { dados = JSON.parse(texto); } catch { throw new Error('Informe um JSON de conta de serviço válido.'); }
    const { type, client_email, private_key } = dados || {};
    if (type !== 'service_account' || typeof client_email !== 'string' || !/^[\w.+-]+@[\w.-]+\.gserviceaccount\.com$/.test(client_email)) {
      throw new Error('Informe uma conta de serviço do Google.');
    }
    try {
      if (crypto.createPrivateKey(private_key).asymmetricKeyType !== 'rsa') throw new Error();
    } catch { throw new Error('Chave privada de serviço inválida.'); }
    cifra = encrypt(JSON.stringify({ type, client_email, private_key, token_uri: 'https://oauth2.googleapis.com/token' }));
  }
  db.transacao(() => {
    if ((id !== destino() || remover) && db.prepare(`SELECT 1 FROM agendamentos WHERE calendar_event_id IS NOT NULL
      UNION ALL SELECT 1 FROM financeiro_efeitos WHERE lease IS NOT NULL LIMIT 1`).get()) {
      throw new Error('Preserve o calendário atual enquanto houver eventos vinculados ou sincronização em andamento.');
    }
    const guardar = db.prepare('INSERT OR REPLACE INTO configuracoes(chave,valor) VALUES (?,?)');
    guardar.run('google_calendar_id', id);
    if (cifra !== undefined) guardar.run('google_calendar_credencial', cifra);
  });
}

async function testarConexao() {
  const config = configuracao();
  if (!config.destino || !config.credencial) return false;
  try {
    const api = google.calendar({ version: 'v3', auth: getAuth() });
    await api.calendars.get({ calendarId: config.id, fields: 'id' }, { timeout: 5000 });
    return true;
  } catch { return false; }
}

module.exports = { configuracao, salvarConfiguracao, testarConexao, consultarOcupacao, criarEventoPsicologo, atualizarEventoPsicologo, cancelarEvento, gerarLinkGoogleAgenda, gerarICS, gerarTokenICS, verificarTokenICS };
