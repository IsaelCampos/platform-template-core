'use strict';
const express  = require('express');
const path     = require('path');
const fs       = require('fs');
const bcrypt   = require('bcryptjs');
const arquivos = require('../lib/uploads');
const pastas = require('../lib/storage-paths');
const { httpsUrl } = require('../lib/urls');
const slugify  = require('slugify');
const sanitize = require('sanitize-html');
const { body, validationResult } = require('express-validator');
const db       = require('../database/db');
const { formatarCriacao } = require('../lib/horarios');
const reconciliacaoMP = require('../lib/reconciliacao-mercadopago');
const { requireAuth, redirectIfAuth } = require('../middleware/auth');
const { COOKIE_NAME, cookie, adminToken, sameOrigin, csrf } = require('../middleware/security');
const { loginLimiter, integracaoLimiter, configuracaoLimiter, aparenciaLimiter, modalidadesLimiter, backupLimiter } = require('../middleware/rateLimiter');
const { getCfg, getManualStats, getAutoStats, atualizarStatusAgendamento, excluirAgendamento, sincronizarEventoAgenda, arquivarAgendamento, reagendarAgendamento, resumoExclusao, limparAgendamentosElegiveis } = require('../lib/agendamentos');
const { encrypt, encryptionAvailable } = require('../lib/secure-credentials');
const sheets   = require('../lib/sheets');
const sheetsFila = require('../lib/sheets-fila');
const calendar = require('../lib/calendar');
const { analytics } = require('../lib/estatisticas');
const limpezaTestes = require('../lib/limpeza-testes');
const { numeroWhatsApp } = require('../lib/telefone');
const notificacoes = require('../lib/notificacoes');
const whatsappCloud = require('../lib/whatsapp-cloud');
const whatsappFila = require('../lib/whatsapp-fila');
const presentation = require('../lib/presentation');
const tipografia = require('../lib/tipografia');
const aparencia = require('../lib/aparencia');
const central = require('../lib/central-aparencia');
const previaVisual = require('../lib/previa-visual');
const { renderTema } = require('../lib/tema');
const backups  = require('../lib/backups');
const router   = express.Router();
const CREDENCIAIS_PRIVADAS = ['stripe_secret_key', 'stripe_webhook_secret', 'mercadopago_access_token', 'mercadopago_access_token_teste', 'mercadopago_access_token_producao', 'mercadopago_webhook_secret', 'mercadopago_webhook_secret_teste', 'mercadopago_webhook_secret_producao', 'notificacoes_whatsapp_webhook_token'];

// ── Multer ────────────────────────────────────────────────────────────────────
const uploadArtigo = arquivos.upload();
const uploadFoto1 = arquivos.upload(2);
const multer = require('multer');
const uploadBackup = multer({ storage: multer.memoryStorage(), limits: { fileSize: backups.IMPORT_LIMIT, files: 1, fields: 1, parts: 3, fieldSize: 256 } }).single('backup');

// ── Helpers ───────────────────────────────────────────────────────────────────
const setCfg = (k, v) => {
  const valor = v ?? '';
  if (CREDENCIAIS_PRIVADAS.includes(k) && valor && encryptionAvailable()) return db.prepare('INSERT OR REPLACE INTO configuracoes (chave,valor) VALUES (?,?)').run(k, encrypt(valor));
  if (CREDENCIAIS_PRIVADAS.includes(k) && valor && process.env.NODE_ENV === 'production') throw new Error('Proteção de credenciais não configurada.');
  return db.prepare('INSERT OR REPLACE INTO configuracoes (chave,valor) VALUES (?,?)').run(k, valor);
};
const fmtDt  = d => !d?'':new Date(d).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
const extrairSrc = c => httpsUrl(typeof c === 'string' && c.match(/\bsrc=["']([^"']+)["']/i)?.[1])?.href;
const retornoAgendamentos = valor => typeof valor === 'string' && /^\/admin\/agendamentos(?:\?[^\r\n]*)?$/.test(valor) ? valor : '/admin/agendamentos';
const gerarSlug   = t => { let s = slugify(t,{lower:true,strict:true,locale:'pt'}); return db.prepare('SELECT slug FROM artigos WHERE slug=?').get(s) ? s+'-'+Date.now() : s; };

const SANITIZE_OPTS = {
  allowedTags: ['h1','h2','h3','h4','p','br','strong','em','u','s','blockquote','pre','code','ul','ol','li','a','img','hr','table','thead','tbody','tr','th','td','div','span'],
  allowedAttributes: { 'a':['href','target','rel'], 'img':['src','alt','style'], '*':['style'] },
  allowedStyles: { '*': { 'text-align':[/.*/], 'max-width':[/.*/] } }
};

const DIAS = ['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];

router.use((req, res, next) => req.path.toLowerCase().replace(/\/$/, '') === '/login' ? next() : requireAuth(req, res, next));
router.use(adminToken);
router.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  sameOrigin(req, res, () => {
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (req.method === 'POST' && req.is('multipart/form-data') && ['/artigos/novo', '/configuracoes', '/backups/importar'].includes(path)) return next();
    return csrf(req, res, next);
  });
});

const dummyHash = bcrypt.hashSync('not-an-account', 12);
router.get('/login', redirectIfAuth, (req,res) => res.render('admin/login',{titulo:'Login',erro:req.flash('erro'),sucesso:req.flash('sucesso')}));
router.post('/login', redirectIfAuth, loginLimiter, async (req,res,next) => {
  try {
    const { usuario, senha } = req.body;
    const valida = typeof usuario === 'string' && usuario.trim().length <= 128 &&
      typeof senha === 'string' && Buffer.byteLength(senha) <= 72;
    const u = valida && db.prepare('SELECT * FROM usuarios WHERE usuario=?').get(usuario.trim());
    const passa = await bcrypt.compare(valida ? senha : '', u?.senha || dummyHash);
    if (!u || !passa || (process.env.NODE_ENV === 'production' && senha === 'admin123')) {
      req.flash('erro','Dados inválidos.');
      return res.redirect('/admin/login');
    }
    req.session.regenerate(err => {
      if (err) return next(err);
      req.session.adminId = u.id;
      req.session.adminUsuario = u.usuario;
      req.session.adminAuthenticatedAt = Date.now();
      req.session.save(err => err ? next(err) : res.redirect('/admin/dashboard'));
    });
  } catch (err) { next(err); }
});
router.post('/logout', requireAuth, (req,res,next) => req.session.destroy(err => {
  if (err) return next(err);
  res.clearCookie(COOKIE_NAME, cookie);
  res.redirect('/admin/login');
}));

// ── DASHBOARD ─────────────────────────────────────────────────────────────────
router.get('/dashboard', requireAuth, (req,res) => {
  try {
    const totalArtigos   = db.prepare('SELECT COUNT(*) as n FROM artigos WHERE publicado=1').get().n;
    const msgNaoLidas    = db.prepare('SELECT COUNT(*) as n FROM mensagens WHERE lida=0').get().n;
    const agendPendentes = db.prepare("SELECT COUNT(*) as n FROM agendamentos WHERE status='pendente'").get().n;
    const totalViews     = db.prepare('SELECT SUM(views) as n FROM artigos').get().n||0;
    const ultArt   = db.prepare('SELECT titulo,views,criado FROM artigos ORDER BY criado DESC LIMIT 5').all();
    const ultAgend = db.prepare('SELECT nome,data_consulta,horario,tipo_atendimento,status FROM agendamentos ORDER BY criado DESC LIMIT 5').all();
    ultArt.forEach(a => { a.dataFormatada=fmtDt(a.criado); });
    ultAgend.forEach(a => { if(a.data_consulta){const p=a.data_consulta.split('-'); a.dataFmt=p.length===3?`${p[2]}/${p[1]}/${p[0]}`:a.data_consulta;} });
    res.render('admin/dashboard',{titulo:'Dashboard',adminUsuario:req.session.adminUsuario,totalArtigos,msgNaoLidas,agendPendentes,totalViews,ultArt,ultAgend,ultimosBackups:backups.listBackups().slice(0,3),sucesso:req.flash('sucesso'),erro:req.flash('erro')});
  } catch {console.error('Falha no dashboard.');res.status(500).render('erro',{mensagem:'Erro no dashboard.'});}
});

// ── ARTIGOS ───────────────────────────────────────────────────────────────────
router.get('/artigos', requireAuth, (req,res) => {
  const artigos=db.prepare('SELECT * FROM artigos ORDER BY criado DESC').all();
  artigos.forEach(a=>{a.dataFormatada=fmtDt(a.criado);});
  res.render('admin/artigos',{titulo:'Artigos',adminUsuario:req.session.adminUsuario,artigos,sucesso:req.flash('sucesso'),erro:req.flash('erro')});
});
router.get('/artigos/novo', requireAuth, (req,res) => res.render('admin/novo-artigo',{titulo:'Novo Artigo',adminUsuario:req.session.adminUsuario,erro:req.flash('erro'),sucesso:req.flash('sucesso')}));
router.post('/artigos/novo', requireAuth, uploadArtigo.single('arquivo'), csrf,
  body('titulo').trim().notEmpty().isLength({max:300}),
  body('tipo').isIn(['html','iframe','editor']),
  (req,res,next) => {
    if(!validationResult(req).isEmpty()){req.flash('erro','Dados inválidos.');return res.redirect('/admin/artigos/novo');}
    const {titulo,descricao,tags,tipo,iframe_code,conteudo_html}=req.body;
    if(tipo==='html'&&!req.file){req.flash('erro','Selecione um arquivo HTML.');return res.redirect('/admin/artigos/novo');}
    if(tipo==='iframe'&&!iframe_code){req.flash('erro','Cole o código iframe.');return res.redirect('/admin/artigos/novo');}
    if(tipo==='editor'&&!conteudo_html){req.flash('erro','O conteúdo está vazio.');return res.redirect('/admin/artigos/novo');}
    let url_embed=null;
    if(tipo==='iframe'){url_embed=extrairSrc(iframe_code);if(!url_embed){req.flash('erro','Iframe inválido.');return res.redirect('/admin/artigos/novo');}}
    // Sanitiza HTML do editor antes de salvar
    let gravado;
    try {
      const file = tipo === 'html' ? arquivos.preparar(req.file, 'artigo') : null;
      if (file) gravado = arquivos.gravar(file, 'artigos');
      const htmlSalvo = tipo === 'editor' ? sanitize(conteudo_html, SANITIZE_OPTS) : null;
      db.prepare('INSERT INTO artigos (titulo,slug,descricao,tags,tipo,arquivo,url_embed,conteudo_html) VALUES (?,?,?,?,?,?,?,?)')
        .run(titulo,gerarSlug(titulo),descricao||'',tags||'',tipo,file?.filename || null,url_embed,htmlSalvo);
    } catch (err) {
      if (gravado) fs.unlink(gravado, () => {});
      return next(err);
    }
    req.flash('sucesso',`"${titulo}" publicado!`); res.redirect('/admin/artigos');
  }
);
router.post('/artigos/excluir/:id', requireAuth, (req,res) => {
  const a=db.prepare('SELECT arquivo FROM artigos WHERE id=?').get(+req.params.id);
  if(arquivos.artigoLocal(a?.arquivo)) fs.unlink(path.join(pastas.artigos,a.arquivo),()=>{});
  db.prepare('DELETE FROM artigos WHERE id=?').run(+req.params.id);
  req.flash('sucesso','Artigo excluído.'); res.redirect('/admin/artigos');
});

// ── MENSAGENS ─────────────────────────────────────────────────────────────────
router.get('/mensagens', requireAuth, (req,res) => {
  const msgs=db.prepare('SELECT * FROM mensagens ORDER BY criado DESC').all();
  msgs.forEach(m=>{m.dataFormatada=fmtDt(m.criado);});
  res.render('admin/mensagens',{titulo:'Mensagens',adminUsuario:req.session.adminUsuario,mensagens:msgs,sucesso:req.flash('sucesso'),erro:req.flash('erro')});
});
router.post('/mensagens/lida/:id',    requireAuth, (req,res) => {db.prepare('UPDATE mensagens SET lida=1 WHERE id=?').run(+req.params.id);res.redirect('/admin/mensagens');});
router.post('/mensagens/excluir/:id', requireAuth, (req,res) => {db.prepare('DELETE FROM mensagens WHERE id=?').run(+req.params.id);req.flash('sucesso','Excluída.');res.redirect('/admin/mensagens');});

// ── AGENDAMENTOS ──────────────────────────────────────────────────────────────
const modalidades = require('../lib/modalidades');
const pagamentosFiltro = {
  pendente: ['Pendente', 'manual_pending', 'pending', 'pagamento_pendente', 'criando_checkout', 'checkout_criado'],
  paid: ['Pago', 'paid', 'approved'],
  pago_reconciliar: ['A reconciliar', 'pago_reconciliar'],
  indeterminado: ['Indeterminado', 'indeterminado'],
  falha_checkout: ['Falha no checkout', 'falha_checkout'],
  pagamento_falhou: ['Não aprovado', 'pagamento_falhou', 'rejected'],
  expirado: ['Expirado', 'expirado'],
  cancelled: ['Cancelado', 'cancelled'],
  refunded: ['Reembolsado', 'refunded', 'reembolsado'],
  reembolsado_parcial: ['Reembolso parcial', 'reembolsado_parcial'],
};

const requisitosMensagem = {
  pagamento: 'Exige pagamento e consulta confirmados',
  confirmacao: 'Exige consulta confirmada',
  lembrete: 'Exige consulta futura confirmada',
  reagendamento: 'Exige consulta ativa reagendada',
  pendente: 'Exige pagamento e consulta pendentes',
  recebido: 'Exige solicitação pendente',
  cancelamento: 'Exige consulta cancelada',
};

function mensagensManuais(a, cfg) {
  const contato = db.prepare(`SELECT
    EXISTS(SELECT 1 FROM wa_consentimento WHERE id=? AND aceito>0 AND revogado IS NULL) AS autorizado,
    EXISTS(SELECT 1 FROM agendamento_historico WHERE agendamento_id=? AND tipo='reagendamento'
      AND data_nova=? AND horario_novo=?) AS reagendado`).get(a.id, a.id, a.data_consulta, a.horario);
  const bloqueio = cfg.notificacoes_whatsapp_ativado !== '1' ? 'WhatsApp desativado'
    : !contato.autorizado ? 'Sem consentimento para WhatsApp' : '';
  const registrados = db.prepare('SELECT evento FROM whatsapp_efeitos WHERE agendamento_id=? AND registrado>0').all(a.id);
  const fila = db.prepare(`SELECT evento FROM wa_fila WHERE agendamento_id=?
    AND estado IN ('aguardando','processando','aceito','enviado','entregue','lido','indeterminado')`).all(a.id);
  const grupo = evento => evento === 'pagamento' ? 'confirmacao' : evento;
  const opcoes = Object.entries(requisitosMensagem).map(([evento, requisito]) => {
    const motivo = !notificacoes.compativel(a, evento) || (evento === 'reagendamento' && !contato.reagendado)
      ? requisito : registrados.some(r => r.evento === evento) ? 'Envio já registrado'
      : fila.some(r => grupo(r.evento) === grupo(evento)) ? 'Confira o automático em Notificações' : '';
    return { evento, titulo: notificacoes.eventos[evento][0], motivo };
  });
  return { bloqueio, opcoes: opcoes.sort((x,y) => Boolean(x.motivo) - Boolean(y.motivo)) };
}

router.post('/agendamentos/:id/whatsapp/:evento', requireAuth, (req,res) => {
  const id = Number(req.params.id);
  const { evento } = req.params;
  if (!Number.isSafeInteger(id) || id < 1 || !Object.hasOwn(requisitosMensagem, evento)) return res.sendStatus(400);
  const link = db.transacao(() => {
    const a = db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
    if (!a || !numeroWhatsApp(a.telefone)) return null;
    const cfg = getCfg();
    const menu = mensagensManuais(a, cfg);
    if (menu.bloqueio || !menu.opcoes.some(o => o.evento === evento && !o.motivo)) return null;
    const destino = notificacoes.gerarLink(a, evento, cfg);
    if (destino) db.prepare('INSERT OR IGNORE INTO whatsapp_efeitos(agendamento_id,evento) VALUES (?,?)').run(id, evento);
    return destino;
  });
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  if (!link) return res.status(409).send('Mensagem indisponível. Atualize Agendamentos e confira as Notificações.');
  res.send(`<!doctype html><meta charset="utf-8"><title>WhatsApp</title>Abrindo WhatsApp…
    <script nonce="${res.locals.cspNonce}">location.replace(${JSON.stringify(link)})</script>`);
});

router.get('/agendamentos', requireAuth, (req,res) => {
  const filtros = {
    nome: String(req.query.nome || '').trim(),
    valor: String(req.query.valor || '').trim(),
    status: String(req.query.status || '').trim(),
    pagamento: String(req.query.pagamento || '').trim(),
    de: String(req.query.de || '').trim(),
    ate: String(req.query.ate || '').trim(),
    arquivado: req.query.arquivado === '1' ? '1' : '0',
    pagina: Math.max(1, Number.parseInt(req.query.pagina || '1', 10) || 1),
  };
  const where = ['COALESCE(arquivado_em IS NOT NULL, 0)=?']; const params = [filtros.arquivado === '1' ? 1 : 0];
  if (filtros.nome) { where.push('(nome LIKE ? OR email LIKE ? OR telefone LIKE ?)'); const termo = `%${filtros.nome}%`; params.push(termo, termo, termo); }
  if (filtros.status) { where.push('status=?'); params.push(filtros.status); }
  if (filtros.pagamento === 'approved') filtros.pagamento = 'paid';
  if (filtros.pagamento) {
    const grupo = Object.hasOwn(pagamentosFiltro, filtros.pagamento) && pagamentosFiltro[filtros.pagamento];
    const estados = grupo ? grupo.slice(1) : [filtros.pagamento];
    where.push(`COALESCE(payment_status,'manual_pending') IN (${estados.map(() => '?').join(',')})`);
    params.push(...estados);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(filtros.de)) { where.push('data_consulta>=?'); params.push(filtros.de); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(filtros.ate)) { where.push('data_consulta<=?'); params.push(filtros.ate); }
  const total = db.prepare(`SELECT COUNT(*) AS n FROM agendamentos WHERE ${where.join(' AND ')}`).get(...params).n;
  const porPagina = 25; const paginas = Math.max(1, Math.ceil(total / porPagina)); filtros.pagina = Math.min(filtros.pagina, paginas);
  const lista = db.prepare(`SELECT * FROM agendamentos WHERE ${where.join(' AND ')} ORDER BY criado DESC LIMIT ? OFFSET ?`).all(...params, porPagina, (filtros.pagina - 1) * porPagina);
  const cfgManual = notificacoes.configuracao();
  for (const a of lista) a.menuWa = numeroWhatsApp(a.telefone) && mensagensManuais(a, cfgManual);
  const efeitosPendentes = new Set(db.prepare("SELECT agendamento_id FROM financeiro_efeitos WHERE (status='confirmado' OR atualizar_agenda=1) AND agenda_pronta=0").all().map(item => item.agendamento_id));
  const estadoAgenda = calendar.configuracao();
  const agendaConfigurada = estadoAgenda.destino && estadoAgenda.credencial;
  const indicadores = db.prepare(`SELECT COUNT(*) AS total, SUM(status='pendente') AS pendentes, SUM(status='confirmado') AS confirmados, SUM(status='cancelado') AS cancelados FROM agendamentos WHERE arquivado_em IS NULL`).get();
  lista.forEach(a=>{a.consultaPagamento=reconciliacaoMP.consultavel(a);a.dataFormatada=formatarCriacao(a.criado);a.agendaPendente=efeitosPendentes.has(a.id);a.agendaConfigurada=agendaConfigurada;if(a.data_consulta){const p=a.data_consulta.split('-');a.dataFmt=p.length===3?`${p[2]}/${p[1]}/${p[0]}`:a.data_consulta;}});
  for (const a of lista) a.ambientePagamento = reconciliacaoMP.ambienteComprovado(a);
  res.render('admin/agendamentos',{titulo:'Agendamentos',adminUsuario:req.session.adminUsuario,agendamentos:lista,filtros,pagamentosFiltro,indicadores,total,paginas,sucesso:req.flash('sucesso'),erro:req.flash('erro')});
});
router.post('/agendamentos/consultar-pagamento/:id', requireAuth, integracaoLimiter, async (req, res) => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) return res.sendStatus(400);
  try {
    const mensagens = {
      confirmado: ['sucesso', 'Pagamento aprovado pelo Mercado Pago. Consulta confirmada.'],
      pendente: ['sucesso', 'Pagamento pendente no Mercado Pago. Nenhuma alteração foi feita.'],
      rejeitado: ['erro', 'A cobrança foi rejeitada, cancelada ou expirou no Mercado Pago. Nenhuma alteração foi feita.'],
      nao_aprovado: ['erro', 'O estado retornado pelo Mercado Pago não confirma aprovação. Nenhuma alteração foi feita.'],
      divergente: ['erro', 'Dados da Order divergentes ou incompletos. Nenhuma confirmação foi aplicada.'],
      api_indisponivel: ['erro', 'Não foi possível consultar a API do Mercado Pago agora. Tente novamente mais tarde.'],
      ambiente_desconhecido: ['erro', 'Não foi possível identificar com segurança o ambiente desta Order.'],
      ambiente_sem_credencial: ['erro', 'O ambiente desta Order não tem uma credencial própria configurada.'],
      nao_consultavel: ['erro', 'Este agendamento não tem uma Order do Mercado Pago consultável.'],
      requer_reconciliacao: ['erro', 'O Mercado Pago confirmou o pagamento, mas a consulta não é elegível para confirmação automática. Revise a reconciliação.'],
    };
    const [tipo, mensagem] = mensagens[await reconciliacaoMP.reconciliar(id, req.session.adminId)];
    req.flash(tipo, mensagem);
  } catch {
    req.flash('erro', 'Falha local ao concluir a consulta. Confira o estado atual antes de tentar novamente.');
  }
  res.redirect(retornoAgendamentos(req.body.returnTo));
});
router.post('/agendamentos/arquivar/:id', requireAuth, (req,res) => {
  const voltarPara = retornoAgendamentos(req.body.returnTo); const r = arquivarAgendamento(+req.params.id, true);
  req.flash(r.ok ? 'sucesso' : 'erro', r.ok ? 'Agendamento arquivado.' : r.motivo); res.redirect(voltarPara);
});
router.post('/agendamentos/restaurar/:id', requireAuth, (req,res) => {
  const voltarPara = retornoAgendamentos(req.body.returnTo); const r = arquivarAgendamento(+req.params.id, false);
  req.flash(r.ok ? 'sucesso' : 'erro', r.ok ? 'Agendamento restaurado.' : r.motivo); res.redirect(voltarPara);
});
router.post('/agendamentos/reagendar/:id', requireAuth, async (req,res) => {
  const voltarPara = retornoAgendamentos(req.body.returnTo);
  const data = String(req.body.data_consulta || ''); const horario = String(req.body.horario || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(horario)) {
    req.flash('erro', 'Data ou horário inválido.'); return res.redirect(voltarPara);
  }
  try { const r = await reagendarAgendamento(+req.params.id, data, horario, getCfg()); req.flash(r.ok ? 'sucesso' : 'erro', r.ok ? 'Agendamento reagendado.' : r.motivo); }
  catch { console.error('Erro ao reagendar.'); req.flash('erro', 'Não foi possível reagendar o agendamento.'); }
  res.redirect(voltarPara);
});
router.post('/agendamentos/status/:id', requireAuth, (req,res) => {
  const {status}=req.body;
  const voltarPara = retornoAgendamentos(req.body.returnTo);
  if(!['confirmado','cancelado','pendente'].includes(status)){req.flash('erro','Status inválido.');return res.redirect('/admin/agendamentos');}
  atualizarStatusAgendamento(+req.params.id, status)
    .then(resultado => {
      req.flash(resultado.ok ? 'sucesso' : 'erro', resultado.ok ? 'Status atualizado.' : resultado.motivo);
      res.redirect(voltarPara);
    })
    .catch(err => {
      console.error('Erro ao atualizar status.');
      req.flash('erro', 'Não foi possível atualizar o status.');
      res.redirect(voltarPara);
    });
});
router.post('/agendamentos/sincronizar/:id', requireAuth, (req,res) => {
  const voltarPara = retornoAgendamentos(req.body.returnTo);
  sincronizarEventoAgenda(+req.params.id, getCfg())
    .then(resultado => {
      req.flash(resultado.ok ? 'sucesso' : 'erro', resultado.ok ? 'Agenda sincronizada.' : resultado.motivo);
      res.redirect(voltarPara);
    })
    .catch(err => {
      console.error('Erro ao sincronizar agenda.');
      req.flash('erro', 'Não foi possível sincronizar a agenda.');
      res.redirect(voltarPara);
    });
});
router.post('/agendamentos/excluir/:id', requireAuth, async (req,res) => {
  const voltarPara = retornoAgendamentos(req.body.returnTo);
  if (req.body.confirmar !== 'excluir') return res.status(400).send('Confirme a exclusão.');
  try {
    const resultado = await excluirAgendamento(+req.params.id);
    req.flash(resultado.ok ? 'sucesso' : 'erro', resultado.ok ? 'Excluído.' : resultado.motivo);
  } catch (err) {
    console.error('Erro ao excluir agendamento.');
    req.flash('erro', 'Não foi possível excluir o agendamento.');
  }
  res.redirect(voltarPara);
});

// ── COMPROVANTE (rota protegida — apenas admin) ───────────────────────────────
router.get('/comprovante/:arquivo', requireAuth, (req,res) => {
  const arquivo = req.params.arquivo;
  if (!arquivos.comprovante(arquivo)) return res.status(404).send('Arquivo não encontrado.');
  if (!db.prepare('SELECT id FROM agendamentos WHERE comprovante=? LIMIT 1').get(arquivo)) return res.status(404).send('Arquivo não encontrado.');
  const caminho = path.join(pastas.uploads, arquivo);
  if (!require('../lib/private-storage').regularFile(caminho)) return res.status(404).send('Arquivo não encontrado.');
  res.set('Cache-Control', 'no-store');
  res.download(caminho, arquivo, { dotfiles: 'deny' });
});

// ── CONFIGURAÇÕES ─────────────────────────────────────────────────────────────
function renderConfiguracoes(req, res, aba, erros = req.flash('erro'), edicaoModalidade = null) {
  const cfg = getCfg();
  const visual = central.ler();
  const cfgVisual = { ...cfg, ...(visual.rascunho?.configuracoes || visual.publicada), ...res.locals.tentativaVisual };
  const { ativo, credencial, destino } = sheets.configuracao(cfg);
  res.set('Cache-Control', 'no-store');
  res.render('admin/configuracoes', {
    titulo: 'Configurações', adminUsuario: req.session.adminUsuario, cfg,
    modalidades: modalidades.listar(cfg), bloqueiosModalidades: modalidades.bloqueiosExclusao(), edicaoModalidade,
    presentation, aparencia, tipografia, tipografiaAtual: tipografia.ler(cfgVisual), cfgVisual, visual, central,
    cssGrupoVisual: renderTema(visual.rascunho?.configuracoes || visual.publicada),
    googleSheets: { ativo, credencial, destino }, whatsappAcompanhamento: !!notificacoes.origemPublica(),
    modelosWhatsApp: notificacoes.eventos, amostraWhatsApp: notificacoes.amostra, cloud: whatsappCloud.painel(),
    googleCalendar: calendar.configuracao(),
    cloudEventos: whatsappCloud.EVENTOS, sucesso: req.flash('sucesso'), erro: erros,
    aba: typeof aba === 'string' && /^(?:[0-9]|10)$/.test(aba) ? aba : '0',
  });
}
router.get('/configuracoes', requireAuth, (req, res) => renderConfiguracoes(req, res, req.query.aba));
function rascunhoModalidade(body) {
  if (body.acao !== undefined || typeof (body.id ?? '') !== 'string') return null;
  const campos = ['titulo', 'descricao', 'minutos', 'valor', 'ordem'];
  const dados = Object.fromEntries(campos.map(campo =>
    [campo, typeof body[campo] === 'string' ? body[campo].slice(0, 500) : '']));
  dados.ativo = body.ativo === '1';
  dados.exibirPreco = body.exibirPreco === '1';
  return { id: body.id ?? '', dados };
}
const limitarModalidades = modalidadesLimiter((req, res) => {
  const segundos = Math.max(1, Math.ceil((req.rateLimit.resetTime.getTime() - Date.now()) / 1000));
  res.set('Retry-After', String(segundos));
  return renderConfiguracoes(req, res.status(429), '2',
    [`Muitas alterações no catálogo. Tente novamente em aproximadamente ${Math.ceil(segundos / 60)} min.`],
    rascunhoModalidade(req.body));
});
router.get('/configuracoes/modalidades', (_req, res) => res.redirect('/admin/configuracoes?aba=2#modalidades'));
router.post('/configuracoes/modalidades', requireAuth, limitarModalidades, (req, res) => {
  const id = req.body.id ?? '';
  if (typeof id !== 'string') return renderConfiguracoes(req, res.status(400), '2', ['Modalidade inválida.']);
  const erro = db.transacao(() => modalidades.salvar(getCfg(), id, req.body));
  if (erro) {
    return renderConfiguracoes(req, res.status(400), '2', [erro], rascunhoModalidade(req.body));
  }
  const mensagens = { ativar: 'Modalidade ativada.', desativar: 'Modalidade desativada.',
    arquivar: 'Modalidade arquivada.', restaurar: 'Modalidade restaurada como inativa.',
    excluir: 'Modalidade excluída definitivamente.' };
  req.flash('sucesso', mensagens[req.body.acao] || 'Modalidade salva.');
  res.redirect('/admin/configuracoes?aba=2#modalidades');
});
function falhaVisual(req, res, erro, grupo, next) {
  if (!(erro instanceof central.ErroVisual)) return next(erro);
  const campos = central.grupos[grupo]?.chaves || central.chaves;
  res.locals.tentativaVisual = Object.fromEntries(campos.filter(key =>
    typeof req.body[key] === 'string' && req.body[key].length <= 80).map(key => [key, req.body[key]]));
  res.locals.grupoAparenciaInvalido = grupo || erro.grupo;
  res.locals.importacaoVisual = typeof req.body.json === 'string' ? req.body.json.slice(0, central.limiteArquivo) : '';
  return renderConfiguracoes(req, res.status(erro.status), '7', [erro.message]);
}
const limitarAparencia = aparenciaLimiter((req, res, next) =>
  falhaVisual(req, res, new central.ErroVisual('Muitas alterações de aparência. Tente novamente mais tarde.', 429),
    req.params.grupo || (req.path.endsWith('/tipografia') ? 'tipografia' : undefined), next));

function salvarGrupo(grupo, req, res, next) {
  if (!Object.hasOwn(central.grupos, grupo)) return res.sendStatus(404);
  const definicao = central.grupos[grupo];
  try {
    const restaurar = req.body.acao === 'restaurar';
    const permitidos = ['_csrf', 'revisao', ...(restaurar ? ['acao', 'confirmar'] : definicao.chaves)];
    if (Object.keys(req.body).some(chave => !permitidos.includes(chave))) {
      throw new central.ErroVisual('Envie apenas os campos de ' + definicao.titulo + '.');
    }
    if (restaurar && req.body.confirmar !== '1') throw new central.ErroVisual('Confirme a restauração dos padrões.');
    const campos = Object.fromEntries(definicao.chaves.map(chave => [chave, restaurar ? central.original[chave] : req.body[chave]]));
    central.editar(req.body.revisao, campos);
    req.flash('sucesso', definicao.titulo + ': rascunho atualizado.');
    return res.redirect('/admin/configuracoes?aba=7#' + grupo);
  } catch (err) {
    return falhaVisual(req, res, err, grupo, next);
  }
}
router.post('/configuracoes/aparencia/:grupo', limitarAparencia, (req, res, next) => salvarGrupo(req.params.grupo, req, res, next));
router.post('/configuracoes/tipografia', limitarAparencia, (req, res, next) => salvarGrupo('tipografia', req, res, next));

router.post('/configuracoes/visual', limitarAparencia, (req, res, next) => {
  try {
    if (req.body.acao === 'revisar-importacao') {
      res.locals.temaImportado = central.importar(req.body.json);
      return renderConfiguracoes(req, res, '7');
    }
    if (req.body.acao === 'salvar-edicao') {
      central.editar(req.body.revisao, central.lerEdicao(req.body.campos));
      req.flash('sucesso', 'Ajustes salvos no rascunho.');
      return res.redirect('/admin/configuracoes?aba=7#visual-inicio');
    }
    central.executar(req.body, req.session.adminId);
    req.flash('sucesso', req.body.acao === 'publicar' ? 'Aparência publicada.' : 'Central de aparência atualizada.');
    const ancora = req.body.acao === 'publicar' ? 'visual-historico'
      : ['criar', 'descartar'].includes(req.body.acao) ? 'visual-inicio' : 'visual-temas';
    return res.redirect('/admin/configuracoes?aba=7#' + ancora);
  } catch (err) { return falhaVisual(req, res, err, undefined, next); }
});

router.get('/configuracoes/visual/exportar/:origem/:id', (req, res, next) => {
  try {
    const estado = central.ler();
    const { origem, id } = req.params;
    const item = origem === 'atual' ? { nome: 'Aparência atual', descricao: '',
      configuracoes: estado.rascunho?.configuracoes || estado.publicada } : central.selecionar(estado, origem, id);
    const { nome, descricao, configuracoes } = item;
    res.attachment('tema-visual.json').type('application/json').send(JSON.stringify({
      formato: central.formato, nome, descricao, configuracoes: central.validar(configuracoes),
    }, null, 2));
  } catch (err) { if (err instanceof central.ErroVisual) return res.status(err.status).send(err.message); return next(err); }
});
router.get('/configuracoes/visual/previa', previaVisual);
router.post('/configuracoes/visual/previa', previaVisual);

router.post('/configuracoes/calendar', requireAuth, configuracaoLimiter, async (req, res) => {
  try {
    if (req.body.acao === 'testar') {
      const ok = await calendar.testarConexao();
      req.flash(ok ? 'sucesso' : 'erro', ok ? 'Acesso ao calendário verificado, sem criar eventos.' : 'Não foi possível ler o calendário configurado.');
    } else if (req.body.acao === 'salvar' || (req.body.acao === 'remover' && req.body.confirmar === '1')) {
      calendar.salvarConfiguracao(req.body.calendar_id, req.body.credencial, req.body.acao === 'remover');
      req.flash('sucesso', 'Configuração do Google Agenda atualizada.');
    } else req.flash('erro', 'Google Agenda — confirme a operação selecionada.');
  } catch (err) {
    req.flash('erro', err.message);
  }
  res.redirect('/admin/configuracoes#google-calendar');
});

router.post('/configuracoes', requireAuth, configuracaoLimiter,
  uploadFoto1.fields([{name:'hero_foto',maxCount:1},{name:'sobre_foto',maxCount:1}]), csrf, (req,res,next) => {
    const aba = typeof req.body._aba === 'string' && /^[0-9]$/.test(req.body._aba) ? req.body._aba : '';
    const destino = '/admin/configuracoes' + (aba ? '?aba=' + aba : '');
    function rejeitar(campo, orientacao) {
      return renderConfiguracoes(req, res.status(400), aba, [`Campo ${campo}: ${orientacao}`]);
    }
    const campos=['site_nome','site_subtitulo','site_descricao','site_aba_texto','sobre_nome','sobre_bio','sobre_abordagem','sobre_especialidades','sobre_publico','sobre_modalidades','agendamento_titulo','agendamento_desc','pagamento_provedor','pix_chave','pix_valor_60min','pix_valor_50min','pix_valor_40min','pix_valor_30min','pix_banco','pix_beneficiario','pix_cidade','stripe_publishable_key','stripe_secret_key','stripe_webhook_secret','mercadopago_access_token','mercadopago_access_token_teste','mercadopago_access_token_producao','mercadopago_webhook_secret','mercadopago_webhook_secret_teste','mercadopago_webhook_secret_producao','mercadopago_ambiente','mercadopago_api','mercadopago_ativo','mercadopago_pix_teste','mercadopago_pix_producao','mercadopago_checkout_tipo','mercadopago_binary_mode','tipo_60min_nome','tipo_50min_nome','tipo_40min_nome','tipo_30min_nome','contato_telefone','contato_email','contato_horario','rs_instagram','rs_facebook','rs_linkedin','rs_whatsapp','footer_descricao','cor_primaria','cor_fundo','cor_texto','cor_navy','notificacoes_whatsapp_ativado','notificacoes_whatsapp_template_confirmacao','notificacoes_whatsapp_template_lembrete','notificacoes_whatsapp_lembrete_minutos','notificacoes_whatsapp_webhook_url','notificacoes_whatsapp_webhook_token'];
    const camposSheets = ['google_sheets_ativado', ...sheets.CAMPOS_PESSOAIS.map(campo => 'google_sheets_exportar_' + campo)];
    campos.push(...camposSheets, ...Object.keys(notificacoes.eventos).map(evento => 'notificacoes_whatsapp_template_' + evento));
    if (aba === '8' && (Object.keys(req.files || {}).length ||
        Object.keys(req.body).some(campo => !['_csrf', '_aba', ...camposSheets].includes(campo)))) {
      return rejeitar('Google Sheets', 'envie apenas os campos desta aba.');
    }
    for (const key of Object.keys(presentation.models)) {
      if (Object.hasOwn(req.body, key) && !presentation.valid(key, req.body[key])) {
        return rejeitar(key, 'selecione um modelo de apresentação válido.');
      }
      campos.push(key);
    }
    const gravados = [];
    try {
      const atuais = getCfg();
      const valores = [];
      for (const campo of new Set(campos)) {
        if (!Object.hasOwn(req.body, campo)) continue;
        const valor = req.body[campo];
        if (typeof valor !== 'string') return rejeitar(campo, 'envie um único valor.');
        // Valores legados reapresentados pelo formulário não são alterações.
        const legado = ['rs_instagram', 'rs_facebook', 'rs_linkedin', 'notificacoes_whatsapp_webhook_url'].includes(campo) ||
          campo.startsWith('notificacoes_whatsapp_template_');
        if (legado && valor.replace(/\r\n/g, '\n') === atuais[campo]) continue;
        valores.push([campo, valor]);
      }
      for (const [campo, valor] of valores) {
        if ((['rs_instagram', 'rs_facebook', 'rs_linkedin', 'notificacoes_whatsapp_webhook_url'].includes(campo) && valor && !httpsUrl(valor)) ||
            (campo.startsWith('cor_') && !/^#[0-9a-f]{6}$/i.test(valor)) ||
            (campo === 'mercadopago_ambiente' && !['teste', 'producao'].includes(valor)) ||
            (campo === 'mercadopago_api' && !['orders', 'preferences'].includes(valor)) ||
            ((['mercadopago_ativo', 'mercadopago_pix_teste', 'mercadopago_pix_producao', 'notificacoes_whatsapp_ativado'].includes(campo) || campo.startsWith('google_sheets_')) && !['0', '1'].includes(valor)) ||
            (campo.startsWith('notificacoes_whatsapp_template_') && !notificacoes.modeloValido(valor)) ||
            (campo === 'notificacoes_whatsapp_lembrete_minutos' && (!/^\d{1,5}$/.test(valor) || +valor < 1 || +valor > 10080))) {
          const rotulos = {
            google_sheets_ativado: 'Sincronização dos agendamentos',
            google_sheets_exportar_nome: 'Exportar Nome',
            google_sheets_exportar_email: 'Exportar E-mail',
            google_sheets_exportar_telefone: 'Exportar Telefone',
          };
          const modelo = notificacoes.eventos[campo.slice('notificacoes_whatsapp_template_'.length)];
          return rejeitar(rotulos[campo] || (modelo ? `WhatsApp — ${modelo[0]}` : campo), campo.startsWith('notificacoes_whatsapp_template_')
            ? 'use até 500 caracteres e apenas as variáveis listadas no painel.'
            : 'informe um valor válido para esta configuração.');
        }
      }
      const camposVisuais = valores.filter(([campo]) => central.chaves.includes(campo));
      if (camposVisuais.length) {
        if (camposVisuais.length !== valores.length || Object.keys(req.files || {}).length) {
          return rejeitar('Aparência', 'edite os controles visuais separadamente na Central de aparência.');
        }
        try {
          central.editar(req.body.revisao, Object.fromEntries(camposVisuais));
          req.flash('sucesso', 'Rascunho visual atualizado.');
          return res.redirect('/admin/configuracoes?aba=7');
        } catch (err) { return falhaVisual(req, res, err, undefined, next); }
      }
      const fotos = [];
      for (const campo of ['hero_foto', 'sobre_foto']) {
        try {
          fotos.push([campo, arquivos.preparar(req.files?.[campo]?.[0], 'foto')]);
        } catch (err) {
          if (err.status !== 400) throw err;
          return rejeitar(campo, 'selecione uma imagem em formato permitido.');
        }
      }
      for (const [, foto] of fotos) if (foto) gravados.push(arquivos.gravar(foto, 'uploads'));
      const privados = CREDENCIAIS_PRIVADAS;
      db.transacao(() => {
        for (const [campo, valor] of valores) if (valor || !privados.includes(campo)) setCfg(campo, valor);
        for (const [campo, foto] of fotos) if (foto) setCfg(campo, foto.filename);
        setCfg('config_version', String(Date.now()));
      });
    } catch (err) {
      for (const caminho of gravados) fs.unlink(caminho, () => {});
      return next(err);
    }
    req.flash('sucesso','Configurações salvas!'); res.redirect(destino);
});

// ── ESTATÍSTICAS ──────────────────────────────────────────────────────────────
router.post('/configuracoes/whatsapp', requireAuth, configuracaoLimiter, (req, res, next) => {
  try {
    whatsappCloud.salvar(req.body);
    req.flash('sucesso', 'Configurações do WhatsApp salvas.');
  } catch (err) {
    if (err.status !== 400) return next(err);
    req.flash('erro', err.message);
  }
  res.redirect('/admin/configuracoes#whatsapp');
});

router.post('/configuracoes/whatsapp/testar', requireAuth, integracaoLimiter, async (req, res, next) => {
  try {
    const resultado = await whatsappCloud.testar();
    const mensagens = { ok: 'Leitura da conta, do número e dos modelos ativos confirmada. Nenhuma mensagem foi enviada.',
      modelo: 'Há modelo ativo sem aprovação ou incompatível com os parâmetros.',
      acesso: 'A Meta não confirmou o acesso à conta e ao número informado.',
      incompleto: 'Preencha as credenciais oficiais antes de testar.',
      alterado: 'A configuração mudou durante o teste. Teste novamente.',
      indisponivel: 'Não foi possível consultar a Meta agora.' };
    req.flash(resultado === 'ok' ? 'sucesso' : 'erro', mensagens[resultado]);
    res.redirect('/admin/configuracoes#whatsapp');
  } catch (err) { next(err); }
});

router.get('/estatisticas', requireAuth, (req,res) => {
  const stats=getManualStats();
  const idTeste = /^\d+$/.test(req.query.testeId || '') && Number.isSafeInteger(Number(req.query.testeId)) ? Number(req.query.testeId) : null;
  const descartados = db.prepare('SELECT COUNT(*) AS total FROM agendamentos_teste_descartados').get().total;
  res.render('admin/estatisticas',{titulo:'Estatísticas',adminUsuario:req.session.adminUsuario,stats,autoStats:getAutoStats(),dados:resumoExclusao(),testes:limpezaTestes.previa(idTeste),idTeste,descartados,indicadores:analytics(req.query),sucesso:req.flash('sucesso'),erro:req.flash('erro')});
});
router.post('/estatisticas', requireAuth, (req,res) => {
  ['atendimentos_hoje','atendimentos_semana','atendimentos_mes','atendimentos_ano'].forEach(c =>
    db.prepare('INSERT OR REPLACE INTO estatisticas (chave,valor) VALUES (?,?)').run(c, parseInt(req.body[c], 10) || 0)
  );
  db.prepare('INSERT OR REPLACE INTO estatisticas (chave,valor) VALUES (?,?)').run('total_horas', parseFloat(req.body.total_horas) || 0);
  req.flash('sucesso','Salvo!'); res.redirect('/admin/estatisticas');
});
router.post('/estatisticas/reset', requireAuth, (req,res) => {
  if (req.body.confirmar !== 'zerar-manuais') return res.status(400).send('Confirme a operação.');
  db.prepare("UPDATE estatisticas SET valor=0 WHERE chave IN ('atendimentos_hoje','atendimentos_semana','atendimentos_mes','atendimentos_ano','total_horas')").run();
  req.flash('sucesso', 'Estatísticas manuais zeradas.');
  res.redirect('/admin/estatisticas');
});

router.post('/estatisticas/limpar-agendamentos', requireAuth, (req,res) => {
  if (req.body.confirmar !== 'limpar-agendamentos') return res.status(400).send('Confirme a operação.');
  const removidos = limparAgendamentosElegiveis();
  if (removidos) req.flash('sucesso', `${removidos} agendamento(s) excluído(s); limpeza no Google Sheets enfileirada.`);
  else req.flash('erro', 'Nenhum agendamento sem vínculo financeiro ou histórico está elegível.');
  res.redirect('/admin/estatisticas');
});

router.post('/estatisticas/limpar-testes', requireAuth, (req,res) => {
  const id = req.body.id === '' ? null : Number(req.body.id);
  if (req.body.confirmar !== 'descartar-testes' || (id !== null && (!Number.isSafeInteger(id) || id < 1))) {
    return res.status(400).send('Confirme o descarte na prévia.');
  }
  const { removidos, atualizada } = limpezaTestes.descartar(req.session.adminId, req.body.versao, id);
  if (removidos) req.flash('sucesso', `${removidos} agendamento(s) de teste descartado(s). Limpeza no Google Sheets enfileirada.`);
  else req.flash('erro', atualizada ? 'A prévia mudou. Confira os registros e confirme novamente.' :
    'Nenhum teste elegível: registros sem prova de ambiente ou com efeitos externos em aberto permanecem protegidos.');
  res.redirect('/admin/estatisticas' + (id ? '?testeId=' + id : '') + '#limpeza-testes');
});

router.post('/estatisticas/reconstruir-sheets', requireAuth, (req,res) => {
  if (req.body.confirmar !== 'reconstruir-sheets') return res.status(400).send('Confirme a operação.');
  const total = sheetsFila.reconstruir(req.body.removerDescartados === '1');
  if (total) req.flash('sucesso', `${total} registro(s) enfileirado(s) para reconstrução no Google Sheets.`);
  else req.flash('erro', 'Nenhum registro disponível para reconstrução.');
  res.redirect('/admin/estatisticas');
});

router.get('/backups', requireAuth, (req, res) => {
  res.render('admin/backups', {
    titulo: 'Backups',
    adminUsuario: req.session.adminUsuario,
    backups: backups.listBackups(),
    imported: req.session.backupImport,
    sucesso: req.flash('sucesso'),
    erro: req.flash('erro'),
  });
});

router.post('/backups/criar', requireAuth, (req, res) => {
  try {
    const label = String(req.body.label || 'manual').trim() || 'manual';
    const result = backups.createBackup(label);
    req.flash('sucesso', `Backup criado com sucesso: ${result.name}`);
    res.redirect('/admin/backups');
  } catch (err) {
    console.error('Erro ao criar backup.');
    req.flash('erro', 'Não foi possível criar o backup.');
    res.redirect('/admin/backups');
  }
});

router.post('/backups/importar', requireAuth, backupLimiter, (req, res, next) => {
  uploadBackup(req, res, err => {
    if (!err) return next();
    req.flash('erro', err.code === 'LIMIT_FILE_SIZE' ? 'O limite do arquivo é 32 MiB.' : 'Envie um único arquivo de backup.');
    res.redirect('/admin/backups');
  });
}, csrf, (req, res) => {
  const previous = req.session.backupImport?.token;
  delete req.session.backupImport;
  try {
    req.session.backupImport = backups.stageImport(req.file?.buffer, previous);
  } catch (err) {
    req.flash('erro', err.safeBackup ? err.message : 'Backup inválido, corrompido ou incompatível com esta instalação.');
  }
  res.redirect('/admin/backups');
});

function finishRestore(req, res, next, restore) {
  try {
    const result = restore();
    req.session.regenerate(err => {
      if (err) return next(err);
      req.flash('sucesso', `Backup restaurado (${result.safeguard} é a cópia de segurança). Faça login novamente.`);
      if (result.credentialsDisabled) req.flash('erro', 'Credenciais incompatíveis foram removidas. Reconfigure as integrações no painel.');
      res.redirect('/admin/login');
    });
  } catch (err) {
    req.flash('erro', err.safeBackup ? err.message : 'Não foi possível restaurar o backup. Verifique integridade, conflitos de arquivos e divergências financeiras.');
    res.redirect('/admin/backups');
  }
}

router.post('/backups/confirmar-importacao', requireAuth, backupLimiter, (req, res, next) => {
  const imported = req.session.backupImport;
  if (!imported || req.body.token !== imported.token || req.body.confirmar !== '1') {
    return res.status(400).send('Confirme a restauração de um backup validado.');
  }
  delete req.session.backupImport;
  finishRestore(req, res, next, () => backups.restoreImport(imported.token));
});

router.post('/backups/restaurar/:name', requireAuth, backupLimiter, (req, res, next) => {
  finishRestore(req, res, next, () => backups.restoreBackup(req.params.name));
});

router.get('/backups/download/:name', requireAuth, (req, res) => {
  try {
    const payload = backups.exportBackup(req.params.name);
    const filename = `${req.params.name}.json`;
    res.set('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(JSON.stringify(payload, null, 2));
  } catch (err) {
    console.error('Erro ao exportar backup.');
    req.flash('erro', 'Não foi possível baixar o backup.');
    res.redirect('/admin/backups');
  }
});

router.post('/backups/excluir/:name', requireAuth, (req, res) => {
  try {
    backups.deleteBackup(req.params.name);
    req.flash('sucesso', 'Backup excluído com sucesso.');
    res.redirect('/admin/backups');
  } catch (err) {
    console.error('Erro ao excluir backup.');
    req.flash('erro', 'Não foi possível excluir o backup.');
    res.redirect('/admin/backups');
  }
});

// ── NOTIFICAÇÕES PENDENTES ───────────────────────────────────────────────

router.get('/notificacoes', requireAuth, (req, res) => {
  const cfg = notificacoes.configuracao();
  notificacoes.prepararLembretes(cfg);
  const estadoSheets = sheetsFila.configuracao();
  const fila = db.prepare(`
    SELECT agendamento_id, tentativas, falha, CASE
      WHEN falha='exclusao_local' THEN 'indisponivel'
      WHEN revisao=sincronizada THEN 'concluido'
      WHEN lease IS NOT NULL AND tentativa_apos>? THEN 'pendente'
      WHEN falha IS NOT NULL THEN 'falha'
      ELSE 'pendente'
    END AS estado
    FROM sheets_efeitos
    ORDER BY (revisao<>sincronizada) DESC, (falha IS NOT NULL) DESC, agendamento_id DESC
  `).all(Date.now());
  const retentativas = !!(estadoSheets.ativo && estadoSheets.destino && estadoSheets.credencial &&
    db.prepare(`SELECT 1 FROM sheets_efeitos WHERE revisao<>sincronizada AND falha IS NOT NULL
      AND (lease IS NULL OR tentativa_apos<=?) LIMIT 1`).get(Date.now()));
  const agenda = db.prepare(`
    SELECT a.id, a.data_consulta, a.horario, CASE
      WHEN e.agendamento_id IS NOT NULL THEN 'pendente'
      WHEN NULLIF(a.calendar_event_id,'') IS NOT NULL THEN 'concluido'
      ELSE 'indisponivel'
    END AS estado
    FROM agendamentos a LEFT JOIN financeiro_efeitos e ON a.id=e.agendamento_id
      AND (e.atualizar_agenda=1 OR (e.status='confirmado' AND e.agenda_pronta=0))
    WHERE a.status='confirmado' OR NULLIF(a.calendar_event_id,'') IS NOT NULL OR e.agendamento_id IS NOT NULL
    ORDER BY a.data_consulta DESC, a.horario DESC, a.id DESC
  `).all();
  const historicoAgenda = db.prepare(`
    SELECT agendamento_id, data_anterior, horario_anterior, data_nova, horario_novo, criado
    FROM agendamento_historico WHERE tipo='reagendamento' ORDER BY id DESC LIMIT 20
  `).all();
  const mensagens = db.prepare(`
    SELECT a.id, a.nome, a.telefone, a.status, a.data_consulta, a.horario, a.criado, a.payment_status, a.valor, a.tipo_atendimento, a.tipo_atendimento_nome, w.evento, w.registrado,
      c.aceito, c.revogado, (SELECT f.estado FROM wa_fila f WHERE f.agendamento_id=a.id
        AND (f.evento=w.evento OR (f.evento IN ('pagamento','confirmacao') AND w.evento IN ('pagamento','confirmacao')))
        AND f.estado IN ('aguardando','processando','aceito','enviado','entregue','lido','indeterminado')
        ORDER BY (f.estado='processando') DESC, f.rowid DESC LIMIT 1) AS automatico
    FROM whatsapp_efeitos w JOIN agendamentos a ON a.id=w.agendamento_id
    LEFT JOIN wa_consentimento c ON c.id=a.id
    ORDER BY (w.registrado=0) DESC, w.registrado DESC, a.id DESC, w.evento
  `).all().filter(a => Object.hasOwn(notificacoes.eventos, a.evento)).map(a => {
    const consentido = !!a.aceito && !a.revogado;
    const link = consentido && !a.registrado && a.automatico !== 'processando' && notificacoes.gerarLink(a, a.evento, cfg);
    return { id: a.id, nome: a.nome, evento: a.evento, titulo: notificacoes.eventos[a.evento][0],
      estado: a.registrado ? 'concluido' : link ? 'pendente' : 'indisponivel', link, registrado: a.registrado,
      consentido, revogado: !!a.revogado, automatico: a.automatico, telefoneValido: Boolean(numeroWhatsApp(a.telefone)) };
  });
  const estados = { todos: 'Todos', concluido: 'Concluído ou registrado', pendente: 'Pendente',
    falha: 'Falha registrada', indisponivel: 'Indisponível ou sem vínculo' };
  const filtro = typeof req.query.estado === 'string' && Object.hasOwn(estados, req.query.estado) ? req.query.estado : 'todos';
  const resumir = rows => ({
    contagens: rows.reduce((total, row) => { total[row.estado] = (total[row.estado] || 0) + 1; return total; }, {}),
    itens: rows.filter(row => filtro === 'todos' || row.estado === filtro).slice(0, 50),
  });
  const estadosCloud = whatsappFila.ESTADOS;
  const filtroCloud = typeof req.query.wa_estado === 'string' && Object.hasOwn(estadosCloud, req.query.wa_estado) ? req.query.wa_estado : '';
  const filaCloud = db.prepare(`SELECT f.id,f.agendamento_id,f.evento,f.estado,f.tentativas,f.atualizado,f.codigo,f.provedor_id,
    (c.aceito>0 AND c.revogado IS NULL) AS consentido FROM wa_fila f LEFT JOIN wa_consentimento c ON c.id=f.agendamento_id
    WHERE (?='' OR f.estado=?) ORDER BY f.atualizado DESC,f.rowid DESC LIMIT 50`).all(filtroCloud, filtroCloud);
  const totaisCloud = db.prepare('SELECT estado,count(*) AS total FROM wa_fila GROUP BY estado').all();
  res.set('Cache-Control', 'no-store');
  res.render('admin/notificacoes', {
    titulo: 'Notificações e sincronização', adminUsuario: req.session.adminUsuario,
    mensagens: resumir(mensagens), fila: resumir(fila), agenda: resumir(agenda),
    historicoAgenda, estadoAgenda: calendar.configuracao(), filtro, estados, retentativas, maxTentativas: sheetsFila.MAX_TENTATIVAS,
    sheetsAtivo: estadoSheets.ativo, sheetsPronto: estadoSheets.destino && estadoSheets.credencial,
    whatsappAtivo: cfg.notificacoes_whatsapp_ativado === '1',
    cloud: whatsappCloud.painel(), cloudEventos: whatsappCloud.EVENTOS, estadosCloud, filtroCloud, filaCloud, totaisCloud,
    sucesso: req.flash('sucesso'), erro: req.flash('erro'),
  });
});

router.post('/notificacoes/sheets/tentar', requireAuth, integracaoLimiter, (req, res) => {
  const config = sheetsFila.configuracao();
  if (config.ativo && config.destino && config.credencial) {
    const total = sheetsFila.solicitarNovaTentativa();
    req.flash('sucesso', total ? 'Retentativas agendadas.' : 'Nenhuma falha disponível para nova tentativa.');
  } else {
    req.flash('erro', 'Ative e configure o Google Sheets antes de tentar novamente.');
  }
  res.redirect('/admin/notificacoes');
});

router.post('/notificacoes/whatsapp/registrar', requireAuth, integracaoLimiter, (req, res) => {
  const id = Number(req.body.id);
  const evento = req.body.evento;
  if (!Number.isSafeInteger(id) || id < 1 || !Object.hasOwn(notificacoes.eventos, evento)) return res.sendStatus(400);
  const registrado = db.transacao(() => {
    const consentido = db.prepare('SELECT 1 FROM wa_consentimento WHERE id=? AND aceito>0 AND revogado IS NULL').get(id);
    if (!consentido || notificacoes.configuracao().notificacoes_whatsapp_ativado !== '1') return false;
    const correlatos = "(evento=? OR (? IN ('pagamento','confirmacao') AND evento IN ('pagamento','confirmacao')))";
    const ativo = db.prepare("SELECT estado FROM wa_fila WHERE agendamento_id=? AND " + correlatos +
      " AND estado IN ('aguardando','processando','aceito','enviado','entregue','lido','indeterminado')").all(id, evento, evento);
    if (ativo.some(a => a.estado === 'processando') || (ativo.length && req.body.ciente !== '1')) return false;
    const agora = Date.now();
    const result = db.prepare('UPDATE whatsapp_efeitos SET registrado=? WHERE agendamento_id=? AND evento=? AND registrado=0').run(agora, id, evento);
    if (result.changes) db.prepare("UPDATE wa_fila SET estado='cancelado',atualizado=? WHERE estado='aguardando' AND agendamento_id=? AND " + correlatos)
      .run(agora, id, evento, evento);
    return !!result.changes;
  });
  if (!registrado) req.flash('erro', 'Registro indisponível: confira o consentimento e se já existe envio registrado.');
  else req.flash('sucesso', 'Envio manual registrado. A entrega não foi verificada.');
  res.redirect('/admin/notificacoes');
});

router.post('/notificacoes/whatsapp/consentimento', requireAuth, integracaoLimiter, (req, res) => {
  const id = Number(req.body.id);
  if (!Number.isSafeInteger(id) || id < 1 || !['autorizar','revogar'].includes(req.body.acao)) return res.sendStatus(400);
  db.transacao(() => {
    if (!db.prepare('SELECT 1 FROM agendamentos WHERE id=?').get(id)) return;
    if (req.body.acao === 'revogar') whatsappFila.revogar(id);
    else if (req.body.confirmado === '1') whatsappFila.autorizarManual(id);
  });
  res.redirect('/admin/notificacoes');
});

router.post('/notificacoes/whatsapp/assumir', requireAuth, integracaoLimiter, (req, res) => {
  const id = Number(req.body.id);
  const evento = req.body.evento;
  if (!Number.isSafeInteger(id) || id < 1 || !Object.hasOwn(notificacoes.eventos, evento)) return res.sendStatus(400);
  const total = db.transacao(() => {
    if (notificacoes.configuracao().notificacoes_whatsapp_ativado !== '1') return 0;
    return db.prepare(`UPDATE wa_fila SET estado='cancelado',atualizado=? WHERE agendamento_id=? AND estado='aguardando'
      AND (evento=? OR (? IN ('pagamento','confirmacao') AND evento IN ('pagamento','confirmacao')))
      AND EXISTS (SELECT 1 FROM wa_consentimento WHERE id=? AND aceito>0 AND revogado IS NULL)`)
      .run(Date.now(), id, evento, evento, id).changes;
  });
  req.flash(total ? 'sucesso' : 'erro', total ? 'Retirado da fila; confira a conversa antes do envio manual.' : 'A operação não está mais aguardando envio.');
  res.redirect('/admin/notificacoes');
});

router.post('/notificacoes/whatsapp/tentar', requireAuth, integracaoLimiter, (req, res) => {
  const id = req.body.id;
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return res.sendStatus(400);
  const total = db.transacao(() => {
    if (!whatsappCloud.carregar().pronto) return 0;
    return db.prepare(`UPDATE wa_fila SET estado='aguardando',tentativas=0,proxima=0,atualizado=?
      WHERE id=? AND estado='falha' AND provedor_id IS NULL AND codigo IS NOT NULL
      AND EXISTS (SELECT 1 FROM wa_consentimento c WHERE c.id=agendamento_id AND c.aceito>0 AND c.revogado IS NULL)`)
      .run(Date.now(), id).changes;
  });
  req.flash(total ? 'sucesso' : 'erro', total ? 'Retentativa agendada.' : 'Somente recusas explícitas sem ID do provedor podem ser reenfileiradas.');
  res.redirect('/admin/notificacoes');
});

// ── DEPOIMENTOS ───────────────────────────────────────────────────────────────
router.get('/depoimentos', requireAuth, (req,res) => {
  const deps=db.prepare('SELECT * FROM depoimentos ORDER BY ordem,id').all();
  res.render('admin/depoimentos',{titulo:'Depoimentos',adminUsuario:req.session.adminUsuario,depoimentos:deps,sucesso:req.flash('sucesso'),erro:req.flash('erro')});
});
router.post('/depoimentos/novo', requireAuth, body('texto').trim().notEmpty().isLength({max:500}), (req,res)=>{
  if(!validationResult(req).isEmpty()){req.flash('erro','Texto obrigatório.');return res.redirect('/admin/depoimentos');}
  db.prepare('INSERT INTO depoimentos (nome,texto,estrelas,ordem) VALUES (?,?,?,?)').run(req.body.nome||'Paciente Anônimo',req.body.texto,parseInt(req.body.estrelas)||5,parseInt(req.body.ordem)||0);
  req.flash('sucesso','Adicionado.'); res.redirect('/admin/depoimentos');
});
router.post('/depoimentos/toggle/:id', requireAuth, (req,res)=>{
  const d=db.prepare('SELECT ativo FROM depoimentos WHERE id=?').get(+req.params.id);
  if(d)db.prepare('UPDATE depoimentos SET ativo=? WHERE id=?').run(d.ativo?0:1,+req.params.id);
  res.redirect('/admin/depoimentos');
});
router.post('/depoimentos/excluir/:id', requireAuth, (req,res)=>{
  db.prepare('DELETE FROM depoimentos WHERE id=?').run(+req.params.id);
  req.flash('sucesso','Excluído.'); res.redirect('/admin/depoimentos');
});

// ── DISPONIBILIDADE ───────────────────────────────────────────────────────────
router.get('/disponibilidade', requireAuth, (req,res)=>{
  const slots=db.prepare('SELECT * FROM disponibilidade ORDER BY dia_semana,hora').all();
  const porDia={};for(let d=0;d<=6;d++)porDia[d]={dia:DIAS[d],slots:[]};
  slots.forEach(s=>porDia[s.dia_semana].slots.push(s));
  res.render('admin/disponibilidade',{titulo:'Disponibilidade',adminUsuario:req.session.adminUsuario,porDia,DIAS,sucesso:req.flash('sucesso'),erro:req.flash('erro')});
});
router.post('/disponibilidade/novo', requireAuth, (req,res)=>{
  const d=parseInt(req.body.dia_semana);
  if(isNaN(d)||d<0||d>6||!req.body.hora){req.flash('erro','Dados inválidos.');return res.redirect('/admin/disponibilidade');}
  if(!db.prepare('SELECT id FROM disponibilidade WHERE dia_semana=? AND hora=?').get(d,req.body.hora.trim()))
    db.prepare('INSERT INTO disponibilidade (dia_semana,hora) VALUES (?,?)').run(d,req.body.hora.trim());
  req.flash('sucesso','Adicionado.'); res.redirect('/admin/disponibilidade');
});
router.post('/disponibilidade/toggle/:id', requireAuth, (req,res)=>{
  const s=db.prepare('SELECT ativo FROM disponibilidade WHERE id=?').get(+req.params.id);
  if(s)db.prepare('UPDATE disponibilidade SET ativo=? WHERE id=?').run(s.ativo?0:1,+req.params.id);
  res.redirect('/admin/disponibilidade');
});
router.post('/disponibilidade/excluir/:id', requireAuth, (req,res)=>{
  db.prepare('DELETE FROM disponibilidade WHERE id=?').run(+req.params.id);
  req.flash('sucesso','Removido.'); res.redirect('/admin/disponibilidade');
});

// ── SENHA ─────────────────────────────────────────────────────────────────────
router.post('/senha', requireAuth, configuracaoLimiter, body('nova_senha').isString().bail().isLength({min:14})
  .custom(valor => Buffer.byteLength(valor) <= 72), (req,res)=>{
  const {senha_atual,nova_senha,confirmar_senha}=req.body;
  if(!validationResult(req).isEmpty()){req.flash('erro',validationResult(req).array()[0].msg);return res.redirect('/admin/configuracoes?aba=10');}
  if(nova_senha!==confirmar_senha){req.flash('erro','Senhas não coincidem.');return res.redirect('/admin/configuracoes?aba=10');}
  const u=db.prepare('SELECT * FROM usuarios WHERE id=?').get(req.session.adminId);
  if(!u || typeof senha_atual !== 'string' || Buffer.byteLength(senha_atual) > 72 || !bcrypt.compareSync(senha_atual,u.senha)){req.flash('erro','Senha atual incorreta.');return res.redirect('/admin/configuracoes?aba=10');}
  db.prepare('UPDATE usuarios SET senha=? WHERE id=?').run(bcrypt.hashSync(nova_senha,12),req.session.adminId);
  req.flash('sucesso','Senha alterada!'); res.redirect('/admin/configuracoes?aba=10');
});

router.post('/configuracoes/credencial', requireAuth, integracaoLimiter, (req,res) => {
  const chave = typeof req.body?.chave === 'string' ? req.body.chave : '';
  if (req.body?.acao !== 'remover' || !CREDENCIAIS_PRIVADAS.includes(chave)) {
    req.flash('erro', 'Ação de credencial inválida.');
    return res.redirect('/admin/configuracoes?aba=10');
  }
  setCfg(chave, '');
  setCfg('config_version', String(Date.now()));
  req.flash('sucesso', 'Credencial removida explicitamente.');
  res.redirect('/admin/configuracoes?aba=10');
});

router.post('/configuracoes/testar-integracao', requireAuth, integracaoLimiter, async (req,res) => {
  if (req.body?.provedor !== 'mercadopago') {
    req.flash('erro', 'Integração não suportada para teste.');
    return res.redirect('/admin/configuracoes?aba=10');
  }
  const cfg = getCfg();
  const payments = require('../lib/payments');
  const resultado = await payments.testarMercadoPagoAccessToken(payments.mercadoPagoCredentials(cfg).token);
  const baseUrl = process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
  const configuracao = payments.diagnosticarConfiguracaoMercadoPago({ cfg, baseUrl });
  if (!resultado.ok) {
    req.flash('erro', `Não foi possível autenticar no Mercado Pago (${resultado.codigo}).`);
  } else if (!configuracao.ok) {
    req.flash('erro', `Token autenticado, mas o checkout permanece bloqueado: ${configuracao.problemas.join(', ')}.`);
  } else {
    req.flash('sucesso', 'Mercado Pago autenticado e pronto para criar checkout; nenhuma cobrança foi criada.');
  }
  res.redirect('/admin/configuracoes?aba=10');
});

module.exports = router;
