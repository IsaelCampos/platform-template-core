// server.js — Ponto de entrada da aplicação
'use strict';

const express  = require('express');
const session  = require('express-session');
const flash    = require('connect-flash');
const path     = require('path');
const fs       = require('fs');

// ─── Carrega variáveis de .env (sem depender de dotenv) ───────────────────
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8')
    .split('\n')
    .filter(l => l && !l.startsWith('#') && l.includes('='))
    .forEach(l => {
      const i = l.indexOf('=');
      const k = l.slice(0, i).trim();
      const v = l.slice(i + 1).trim();
      if (k && !(k in process.env)) process.env[k] = v;
    });
} catch (_) { /* .env não encontrado — usa process.env */ }

const PORT           = process.env.PORT           || 3000;
const NODE_ENV       = process.env.NODE_ENV       || 'development';
const security = require('./middleware/security');
const { autenticado } = require('./middleware/auth');
let sessionConfig;
try {
  sessionConfig = security.sessionOptions();
  require('./lib/installation-secrets').validateProductionSecrets();
  process.env.SESSION_SECRET ||= sessionConfig.secret;
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// ─── Garante pastas de upload ──────────────────────────────────────────────
const { privateDirectory, validatePublicTree } = require('./lib/private-storage');

// ─── Inicializa o banco ANTES de tudo, depois sobe o Express ──────────────
const db = require('./database/db');
const notificacoes = require('./lib/notificacoes');

db.init().then(() => {
  validatePublicTree(path.join(__dirname, 'public'));
  for (const pasta of Object.values(require('./lib/storage-paths'))) privateDirectory(pasta);
  if (!db.prepare('SELECT id FROM usuarios LIMIT 1').get()) throw new Error('Administrador inicial ausente.');

  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) {
    const proxies = process.env.TRUST_PROXY.split(',').map(value => value.trim());
    // Only explicitly trusted addresses/subnets, not a trust-all switch or hop count.
    const valido = value => {
      const [ip, bits, extra] = value.split('/');
      const version = require('node:net').isIP(ip);
      return version && extra === undefined && (bits === undefined ||
        (/^[1-9]\d*$/.test(bits) && Number(bits) <= (version === 4 ? 32 : 128)));
    };
    if (!proxies.every(valido)) {
      throw new Error('TRUST_PROXY deve listar IPs ou subredes confiáveis.');
    }
    app.set('trust proxy', proxies);
  }
  app.use(security.headers);
  app.use('/webhooks/whatsapp', require('./routes/whatsapp-webhook'));

  const stripeWebhookParser = express.raw({ type: 'application/json', limit: '1mb' });
  const urlencodedParser = express.urlencoded({ extended: true, limit: '1mb' });
  const jsonParser = express.json({ limit: '1mb' });

  app.use('/webhooks/stripe', stripeWebhookParser);

  // View engine
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));

  // Body parsers
  app.use((req, res, next) => req.path.startsWith('/webhooks/stripe') ? next() : urlencodedParser(req, res, next));
  app.use((req, res, next) => req.path.startsWith('/webhooks/stripe') ? next() : jsonParser(req, res, next));

  // Sessão
  // ATENÇÃO: secure:true só funciona com HTTPS.
  // Coloque HTTPS=true no .env apenas se tiver certificado SSL ativo.
  const { SQLiteSessions } = require('./middleware/sqlite-stores');
  app.use(session({ ...sessionConfig, store: new SQLiteSessions(security.SESSION_MAX_AGE) }));

  // Flash messages
  app.use(flash());

  // Variáveis globais para as views
  app.use((req, res, next) => {
    res.locals.adminLogado   = autenticado(req);
    res.locals.adminUsuario  = req.session.adminUsuario || '';
    next();
  });

  // Arquivos estáticos públicos (CSS, JS, imagens do site)
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/css/tema.css', require('./lib/tema'));

    // Rotas
  app.use('/',      require('./routes/public'));
  app.use('/admin', require('./routes/admin'));

  // 404
  app.use((req, res) => {
    res.status(404).render('erro', { mensagem: 'Página não encontrada (404).' });
  });

  // Erros do Multer e gerais
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.status === 404) return res.status(404).render('erro', { mensagem: 'Página ou arquivo não encontrado.' });
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).render('erro', { mensagem: 'Arquivo muito grande. Limite: 5 MB.' });
    if (err.name === 'MulterError' || err.status === 400 || err.status === 413) {
      return res.status(err.status || 400).render('erro', { mensagem: 'Dados da requisição inválidos.' });
    }
    console.error('Erro interno da aplicação.');
    res.status(500).render('erro', { mensagem: 'Erro interno do servidor.' });
  });

  // Sobe o servidor
  app.listen(PORT, () => {
    const { processarEfeitos } = require('./lib/agendamentos');
    const sheetsFila = require('./lib/sheets-fila');
    const whatsappFila = require('./lib/whatsapp-fila');
    const recuperar = () => processarEfeitos().catch(() => console.error('Falha na fila de agendamentos.'));
    recuperar();
    setInterval(recuperar, 30_000).unref();
    const recuperarComunicacao = () => {
      sheetsFila.processar().catch(() => console.error('Falha na fila do Google Sheets.'));
      whatsappFila.processar().catch(() => console.error('Falha na fila do WhatsApp.'));
      try {
        notificacoes.prepararLembretes(notificacoes.configuracao());
      } catch (_) { console.error('Falha ao preparar a fila de comunicação.'); }
    };
    recuperarComunicacao();
    setInterval(recuperarComunicacao, 30_000).unref();
    console.log(`\n🚀 Blog rodando em http://localhost:${PORT}`);
    console.log(`📝 Admin:          http://localhost:${PORT}/admin/login`);
    console.log(`🌍 Ambiente:       ${NODE_ENV}\n`);
  });

}).catch(err => {
  console.error('Falha na inicialização. Verifique configuração, permissões e instalação do banco.');
  process.exit(1);
});
