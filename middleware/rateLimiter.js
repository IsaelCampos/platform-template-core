// middleware/rateLimiter.js
'use strict';
const rateLimit = require('express-rate-limit');
const { SQLiteRateLimit } = require('./sqlite-stores');

const HORA_MS = 60 * 60 * 1000;
function inteiroPositivo(valor, padrao, maximo = 1000) {
  const numero = Number(valor);
  return Number.isSafeInteger(numero) && numero > 0 && numero <= maximo ? numero : padrao;
}
const agendamentoWindowMs = inteiroPositivo(process.env.RATE_LIMIT_AGENDAMENTO_WINDOW_MS, HORA_MS, 24 * HORA_MS);
const agendamentoMax = inteiroPositivo(process.env.RATE_LIMIT_AGENDAMENTO_MAX,
  process.env.NODE_ENV === 'production' ? 5 : 30, 1000);

function normalizarIp(valor) {
  const ip = String(valor || '').trim().toLowerCase();
  if (ip === '::1') return '127.0.0.1';
  if (ip.startsWith('::ffff:') && /^::ffff:\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return ip.slice(7);
  return ip || 'unknown';
}

function chaveCliente(req) {
  // req.ip já é calculado pelo Express conforme trust proxy; nunca lemos X-Forwarded-For diretamente.
  return normalizarIp(req.ip);
}

function bloqueioAgendamento(req, res) {
  const reset = req.rateLimit?.resetTime instanceof Date ? req.rateLimit.resetTime.getTime() : Date.now() + HORA_MS;
  const segundos = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  res.set('Retry-After', String(segundos));
  res.status(429).send(`Muitas tentativas de agendamento. Aguarde aproximadamente ${Math.ceil(segundos / 60)} minuto(s).`);
}

const contatoLimiter = rateLimit({
  store: new SQLiteRateLimit('contato'),
  windowMs: 15 * 60 * 1000, max: 5,
  standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => {
    req.flash('contatoErro', 'Muitas mensagens enviadas. Aguarde 15 minutos.');
    res.redirect('/#contato');
  }
});

const loginLimiter = rateLimit({
  store: new SQLiteRateLimit('login'),
  windowMs: 15 * 60 * 1000, max: 10,
  standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => {
    req.flash('erro', 'Muitas tentativas de login. Aguarde 15 minutos.');
    res.redirect('/admin/login');
  }
});

// Usado nas APIs públicas (/api/slots, /api/pix-qrcode)
const apiLimiter = rateLimit({
  store: new SQLiteRateLimit('api'),
  windowMs: 60 * 1000, max: 60,
  standardHeaders: true, legacyHeaders: false,
  message: { ok: false, erro: 'Muitas requisições. Aguarde um momento.' }
});

// Rate limit para o formulário de agendamento
const agendamentoLimiter = rateLimit({
  store: new SQLiteRateLimit('agendamento'),
  windowMs: agendamentoWindowMs, max: agendamentoMax,
  keyGenerator: chaveCliente,
  standardHeaders: true, legacyHeaders: false,
  handler: bloqueioAgendamento,
});

const integracaoLimiter = rateLimit({
  store: new SQLiteRateLimit('integracao_admin'),
  windowMs: 15 * 60 * 1000, max: 5,
  standardHeaders: true, legacyHeaders: false,
});

const backupLimiter = rateLimit({
  store: new SQLiteRateLimit('backup_admin'),
  windowMs: 15 * 60 * 1000, max: 8,
  standardHeaders: true, legacyHeaders: false,
  message: 'Muitas operações de backup. Aguarde antes de tentar novamente.',
});

const configuracaoLimiter = rateLimit({
  store: new SQLiteRateLimit('configuracao_admin'),
  windowMs: 15 * 60 * 1000, max: 5,
  standardHeaders: true, legacyHeaders: false,
});

// Montado somente depois da autenticação e da validação CSRF do painel.
const modalidadesLimiter = handler => rateLimit({
  store: new SQLiteRateLimit('modalidades_admin'),
  windowMs: 15 * 60 * 1000, max: 60,
  keyGenerator: req => String(req.session.adminId),
  standardHeaders: true, legacyHeaders: false,
  handler,
});

const aparenciaLimiter = handler => rateLimit({
  store: new SQLiteRateLimit('aparencia_admin'),
  windowMs: 15 * 60 * 1000, max: 60,
  keyGenerator: req => String(req.session.adminId),
  standardHeaders: true, legacyHeaders: false,
  handler,
});

module.exports = { contatoLimiter, loginLimiter, apiLimiter, agendamentoLimiter, integracaoLimiter, configuracaoLimiter, aparenciaLimiter, modalidadesLimiter, backupLimiter, normalizarIp, chaveCliente, agendamentoMax, agendamentoWindowMs };
