'use strict';

const { randomBytes, timingSafeEqual } = require('node:crypto');

const COOKIE_NAME = 'blog_admin_sid';
const SESSION_MAX_AGE = 8 * 60 * 60 * 1000;
const production = process.env.NODE_ENV === 'production';
const cookie = { httpOnly: true, secure: production || process.env.HTTPS === 'true', sameSite: 'lax', path: '/' };

function sessionOptions() {
  const secret = process.env.SESSION_SECRET;
  if (production && (!secret || secret.length < 32 || new Set(secret).size < 12 ||
    /mude|change.?me|placeholder|example|senha|password|secret.?key/i.test(secret))) {
    throw new Error('SESSION_SECRET de produção ausente ou inseguro.');
  }
  return { name: COOKIE_NAME, secret: secret || randomBytes(32).toString('hex'),
    resave: false, saveUninitialized: false, cookie: { ...cookie, maxAge: SESSION_MAX_AGE } };
}

function headers(req, res, next) {
  if (process.env.BLOCK_INDEXING === '1' || /^\/(?:admin|consulta|agenda\/ics|pagamento|webhooks|api)(?:\/|$)/.test(req.path)) {
    res.set('X-Robots-Tag', 'noindex, nofollow');
  }
  const nonce = randomBytes(18).toString('base64');
  res.locals.cspNonce = nonce;
  res.set({
    'Content-Security-Policy': `default-src 'self'; script-src 'self' 'nonce-${nonce}'; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; frame-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (production && req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
}

function adminToken(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (req.method === 'GET') req.session.csrfToken ||= randomBytes(32).toString('hex');
  res.locals.csrfToken = req.session.csrfToken || '';
  next();
}

function sameOrigin(req, res, next) {
  const origin = req.get('Origin');
  const expected = process.env.ADMIN_ORIGIN || `${req.protocol}://${req.get('host')}`;
  if (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && origin !== expected.replace(/\/$/, ''))) {
    return res.status(403).send('Origem da requisição não permitida.');
  }
  next();
}

function csrf(req, res, next) {
  const expected = req.session.csrfToken;
  const token = req.get('X-CSRF-Token') || req.body?._csrf;
  if (!expected || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
    return res.status(403).send('Requisição inválida. Reabra o formulário.');
  }
  next();
}

module.exports = { COOKIE_NAME, SESSION_MAX_AGE, cookie, sessionOptions, headers, adminToken, sameOrigin, csrf };
