'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');

async function fixture({ limitar = false, relogioFixo = true, temaReal = false } = {}) {
  const root = path.resolve(__dirname, '..');
  const base = fs.mkdtempSync(path.join(process.env.R02A_TMP || os.tmpdir(), 'blog-r02a-'));
  const dependency = createRequire(path.join(process.env.R02B_DEPS || root, 'package.json'));
  const resolveDependency = dependency.resolve;
  // Keep the real application modules and schema, without copying runtime data or running the seed.
  const Module = require('node:module');
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (name, parent, ...rest) {
    if (parent?.filename?.startsWith(base + path.sep) && !name.startsWith('.') && !path.isAbsolute(name)) {
      return resolveDependency(name);
    }
    return resolve.call(this, name, parent, ...rest);
  };
  for (const dir of ['database', 'routes', 'lib', 'middleware', 'views', 'public', 'uploads', 'artigos']) {
    fs.mkdirSync(path.join(base, dir));
    if (['database', 'uploads', 'artigos'].includes(dir)) continue;
    fs.cpSync(path.join(root, dir), path.join(base, dir), { recursive: true, force: false });
  }
  fs.copyFileSync(path.join(root, 'database/db.js'), path.join(base, 'database/db.js'));
  const schema = fs.readFileSync(path.join(root, 'database/init.js'), 'utf8').match(/db\.exec\(`([\s\S]*?)`\);/)[1];
  process.env.SESSION_SECRET = 'r02a-fixture-only';
  process.env.ICS_SECRET = 'r02a-fixture-only';
  const backupKeyBefore = process.env.BACKUP_ENCRYPTION_KEY;
  process.env.BACKUP_ENCRYPTION_KEY = require('node:crypto').randomBytes(32).toString('hex');
  process.env.PUBLIC_BASE_URL = 'https://blog.example.test';
  process.env.MERCADOPAGO_WEBHOOK_SECRET = 'synthetic-mp-secret';
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_PATH = path.join(base, 'database', 'blog.db');
  delete process.env.BLOG_DATA_DIR;
  delete process.env.ADMIN_ORIGIN;
  delete process.env.HTTPS;
  delete process.env.GOOGLE_CALENDAR_ID;
  delete process.env.GOOGLE_CALENDAR_CREDENTIALS;
  delete process.env.GOOGLE_SHEET_ID;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const DateReal = Date;
  const now = DateReal.parse('2030-01-07T13:00:00Z'); // segunda, 10:00 em São Paulo
  if (relogioFixo) {
    global.Date = class extends DateReal {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    };
  }
  const localFetch = global.fetch;
  let gateway;
  global.fetch = async (url, options) => {
    if (!gateway) throw new Error('Integração não simulada');
    return gateway(url, options);
  };
  const load = name => require(path.join(base, name));
  const db = load('database/db');
  await db.init();
  db.exec(schema);
  await db.init();
  const calendar = load('lib/calendar');
  const noop = async () => ({ ok: true });
  Object.assign(calendar, { criarEventoPsicologo: noop, cancelarEvento: noop });
  load('lib/sheets').sincronizar = async () => { throw new Error('Sheets não simulado'); };
  const limiter = load('middleware/rateLimiter');
  if (!limitar) limiter.agendamentoLimiter = (_req, _res, next) => next();
  const express = dependency('express');
  const security = load('middleware/security');
  const app = express();
  app.set('views', path.join(base, 'views'));
  app.set('view engine', 'ejs');
  app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));
  app.use('/webhooks/whatsapp', load('routes/whatsapp-webhook'));
  app.use(express.json(), express.urlencoded({ extended: false }));
  app.use(security.headers);
  const { SQLiteSessions } = load('middleware/sqlite-stores');
  app.use(dependency('express-session')({ ...security.sessionOptions(), store: new SQLiteSessions(security.SESSION_MAX_AGE) }));
  app.use(dependency('connect-flash')());
  app.use(express.static(path.join(base, 'public')));
  app.get('/css/tema.css', temaReal ? load('lib/tema') : (_req, res) => res.type('css').send(''));
  app.use('/', load('routes/public'));
  app.use('/admin', load('routes/admin'));
  app.use((err, _req, res, _next) => res.sendStatus(err.code === 'LIMIT_FILE_SIZE' ? 413 : err.status || 400));
  const server = await new Promise(resolve => {
    const running = app.listen(0, '127.0.0.1', () => resolve(running));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const config = (key, value) => db.prepare('INSERT OR REPLACE INTO configuracoes VALUES (?,?)').run(key, value);
  function reset(provider = 'pix_manual') {
    gateway = undefined;
    db.transacao(() => db.exec(`
      DELETE FROM financeiro_efeitos; DELETE FROM financeiro_eventos;
      DELETE FROM agendamento_historico; DELETE FROM agendamentos;
      DELETE FROM sheets_efeitos; DELETE FROM estatisticas;
      DELETE FROM disponibilidade; DELETE FROM configuracoes;
    `));
    for (const [key, value] of Object.entries({
      pagamento_provedor: provider, pix_chave: 'pix@example.test', pix_beneficiario: 'Pessoa Ficticia',
      pix_valor_60min: '150,00', pix_valor_30min: '80,00', pix_valor_40min: '90,00',
      stripe_secret_key: 'synthetic', stripe_webhook_secret: 'synthetic', mercadopago_access_token: 'synthetic',
    })) config(key, value);
    for (const day of [1, 2, 3]) {
      const insert = db.prepare('INSERT INTO disponibilidade(dia_semana,hora,ativo) VALUES (?,?,?)');
      for (const hour of ['11:00','12:00','14:00','14:30','15:00']) insert.run(day, hour, 1);
      insert.run(day, '16:00', 0);
    }
  }
  const rows = () => db.prepare('SELECT * FROM agendamentos ORDER BY id').all();
  const request = (route, options) => localFetch(url + route, { redirect: 'manual', ...options });
  const formSession = async (route, cookie) => {
    const res = await request(route, { headers: cookie ? { Cookie: cookie } : {} });
    const html = await res.text();
    return { cookie: res.headers.get('set-cookie')?.split(';')[0] || cookie,
      token: html.match(/name="_csrf" value="([a-f0-9]+)"/)?.[1], html };
  };
  const book = (overrides = {}) => request('/agendar', {
    method: 'POST',
    body: new URLSearchParams({
      nome: 'Pessoa Teste', email: 'pessoa@example.test', telefone: '00000000000',
      data_consulta: '2030-01-08', horario: '14:00', tipo_atendimento: '60min', ...overrides,
    }),
  });
  reset();
  return {
    db, base, load, url, calendar, config, reset, rows, request, book, formSession,
    comprovante: nome => fs.readFileSync(path.join(base, 'uploads', nome), 'utf8'),
    gateway: fn => { gateway = fn; },
    close: async () => {
      await new Promise(resolve => server.close(resolve));
      db.close();
      Module._resolveFilename = resolve;
      global.Date = DateReal;
      global.fetch = localFetch;
      if (backupKeyBefore === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
      else process.env.BACKUP_ENCRYPTION_KEY = backupKeyBefore;
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

module.exports = { fixture };
