// middleware/auth.js
// Middlewares de autenticação e proteção de rotas
const { COOKIE_NAME, SESSION_MAX_AGE, cookie } = require('./security');

function autenticado(req) {
  const idade = Date.now() - req.session?.adminAuthenticatedAt;
  return !!req.session?.adminId && idade >= 0 && idade < SESSION_MAX_AGE;
}

/**
 * Protege rotas do painel admin.
 * Redireciona para /admin/login se não houver sessão ativa.
 */
function requireAuth(req, res, next) {
  if (autenticado(req)) {
    return next();
  }
  if (req.session?.adminId) {
    return req.session.destroy(err => {
      if (err) return next(err);
      res.clearCookie(COOKIE_NAME, cookie);
      res.redirect('/admin/login');
    });
  }
  req.flash('erro', 'Você precisa fazer login para acessar esta página.');
  res.redirect('/admin/login');
}

/**
 * Redireciona usuário já logado para o dashboard.
 * Evita que admin logado acesse a tela de login novamente.
 */
function redirectIfAuth(req, res, next) {
  if (autenticado(req)) {
    return res.redirect('/admin/dashboard');
  }
  next();
}

module.exports = { autenticado, requireAuth, redirectIfAuth };
