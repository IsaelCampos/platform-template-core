'use strict';
const { autenticado } = require('../middleware/auth');
const presentation = require('../lib/presentation');
const express      = require('express');
const path         = require('path');
const fs           = require('fs');
const arquivos = require('../lib/uploads');
const pastas = require('../lib/storage-paths');
const { regularFile } = require('../lib/private-storage');
const { httpsUrl, configurarLinksPublicos } = require('../lib/urls');
const { numeroWhatsApp } = require('../lib/telefone');
const sanitizeHtml = require('sanitize-html');
const { body, validationResult } = require('express-validator');
const db           = require('../database/db');
const { declarado: ambienteDeclarado, ambienteSalvo, identificadorCredencial, contaMercadoPago } = require('../lib/ambiente-pagamento');
const pix          = require('../lib/pix');
const calendar     = require('../lib/calendar');
const notificacoes = require('../lib/notificacoes');
const whatsappFila = require('../lib/whatsapp-fila');
const { adminToken, csrf, sameOrigin } = require('../middleware/security');
const { randomUUID } = require('node:crypto');
const { setTimeout: aguardar } = require('node:timers/promises');
const envioAgendamento = require('../lib/envio-agendamento');
const { getCfg, getMergedStats, registrarPagamento } = require('../lib/agendamentos');
const { comDisponibilidade, diasDisponiveis, limiteFuturo } = require('../lib/disponibilidade');
const { hojeLocal } = require('../lib/horarios');
const modalidades = require('../lib/modalidades');
const modalidadeAtiva = (id, cfg = getCfg()) => modalidades.ativas(cfg).find(item => item.id === id);
const payments     = require('../lib/payments');
const { contatoLimiter, apiLimiter, agendamentoLimiter } = require('../middleware/rateLimiter');
const router       = express.Router();
const aparencia = require('../lib/aparencia');
router.use((_req, res, next) => {
  res.locals.numeroWhatsApp = numeroWhatsApp;
  res.locals.atributosAparencia = (cfg, grupos) => aparencia.atributos(cfg || getCfg(), grupos);
  next();
});

// ── Upload comprovante ────────────────────────────────────────────────────────
const uploadComp = arquivos.upload();
router.get('/uploads/:arquivo', (req, res, next) => {
  if (!arquivos.fotoPublica(req.params.arquivo)) return next();
  const foto = db.prepare("SELECT chave FROM configuracoes WHERE chave IN ('hero_foto','sobre_foto') AND valor=? LIMIT 1").get(req.params.arquivo);
  if (!foto || !regularFile(path.join(pastas.uploads, req.params.arquivo))) return next();
  res.sendFile(req.params.arquivo, { root: pastas.uploads, dotfiles: 'deny' });
});

// ── Sanitização HTML (artigos do editor) ──────────────────────────────────────
// Lista branca de tags e atributos permitidos — previne XSS
const SANITIZE_OPTS = {
  allowedTags: [
    'h1','h2','h3','h4','p','br','strong','em','u','s','blockquote','pre','code',
    'ul','ol','li','a','img','hr','table','thead','tbody','tr','th','td','div','span'
  ],
  allowedAttributes: {
    'a':   ['href','target','rel'],
    'img': ['src','alt','style'],
    '*':   ['style'],
  },
  allowedStyles: {
    '*': { 'text-align': [/.*/], 'max-width': [/.*/] }
  },
  // Força links externos a abrirem em nova aba com rel=noopener
  transformTags: {
    'a': (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' }
    })
  }
};

// ── Helpers ───────────────────────────────────────────────────────────────────
function formatarData(d) {
  if (!d) return '';
  return new Date(d).toLocaleDateString('pt-BR', { day:'2-digit', month:'long', year:'numeric', timeZone:'UTC' });
}

function textoPlanoArtigo(html = '') {
  return String(html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
}

function tempoLeitura(html = '') {
  const palavras = textoPlanoArtigo(html).split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(palavras / 200));
}

function extrairImagemArtigo(html = '') {
  const src = String(html).match(/<img\b[^>]*\bsrc=["']([^"']+)["']/i)?.[1] || '';
  return /^(?:https:\/\/|data:image\/)/i.test(src) ? src : '';
}

function metaArtigo(artigo) {
  const descricao = String(artigo.descricao || textoPlanoArtigo(artigo.conteudo_html || '')).slice(0, 160);
  const html = artigo.tipo === 'editor' ? sanitizeHtml(artigo.conteudo_html || '', SANITIZE_OPTS) : '';
  return { ...artigo, descricaoSeo: descricao, imagem: extrairImagemArtigo(html), tempoLeitura: tempoLeitura(html), conteudoSeguro: html };
}

function linksSeo(req, titulo, descricao, tipo = 'website') {
  const base = httpsUrl(process.env.PUBLIC_BASE_URL)?.origin;
  const canonical = base ? `${base}${req.originalUrl.split('?')[0]}` : '';
  return { canonical, titulo, descricao: String(descricao || '').slice(0, 160), tipo };
}

router.get('/robots.txt', (req, res) => {
  const origem = httpsUrl(process.env.PUBLIC_BASE_URL)?.origin;
  const desativado = process.env.BLOCK_INDEXING === '1';
  res.type('text/plain').send(desativado ? 'User-agent: *\nDisallow: /\n' :
    'User-agent: *\nAllow: /\n' + (origem ? `Sitemap: ${origem}/sitemap.xml\n` : ''));
});

router.get('/sitemap.xml', (req, res) => {
  const origem = httpsUrl(process.env.PUBLIC_BASE_URL)?.origin;
  if (!origem || process.env.BLOCK_INDEXING === '1') return res.sendStatus(404);
  const artigos = db.prepare('SELECT slug FROM artigos WHERE publicado=1 ORDER BY id').all();
  const urls = ['/', '/blog', ...artigos.map(({ slug }) => '/artigo/' + encodeURIComponent(slug))];
  res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?>' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    urls.map(url => `<url><loc>${origem}${url}</loc></url>`).join('') + '</urlset>');
});

// ── GET / ─────────────────────────────────────────────────────────────────────
router.get('/', (req, res) => {
  try {
    const cfg    = configurarLinksPublicos(getCfg());
    const stats  = getMergedStats();
    const preview = autenticado(req);
    const models = Object.fromEntries(Object.keys(presentation.models).map(key => [key,
      presentation.select(key, preview && presentation.valid(key, req.query[key]) ? req.query[key] : cfg[key])
    ]));
    // Cada carregamento novo emite uma operação; não reutilize HTML de formulários.
    res.set('Cache-Control', 'private, no-store');
    const images = models.artigos_modelo !== 'classic';
    const columns = images ? ',conteudo_html' : '';
    const limit = models.artigos_modelo === 'magazine' ? ' LIMIT 5' : '';
    const artigos = db.prepare(
      `SELECT titulo,slug,descricao,tags,criado${columns} FROM artigos WHERE publicado=1 ORDER BY criado DESC, id DESC${limit}`
    ).all().map(({ conteudo_html, ...article }) => ({
      ...article, dataFormatada: formatarData(article.criado), ...(images && { imagem: extrairImagemArtigo(conteudo_html) }),
    }));
    const depoimentos    = db.prepare('SELECT * FROM depoimentos WHERE ativo=1 ORDER BY ordem,id').all();
    const hoje = hojeLocal();
    res.render('index', {
      metodosPagamento: payments.metodosDisponiveis(cfg, basePagamento(req)),
      cfg, stats, artigos, depoimentos, models, modalidades: modalidades.ativas(cfg),
      operacaoAgendamento: envioAgendamento.emitir(),
      diasDisponiveis: JSON.stringify(diasDisponiveis()),
      dataHoje: hoje,
      dataLimite: limiteFuturo(hoje),
      temaVersao:      cfg.config_version || Date.now(),
      mensagemSucesso: req.flash('sucesso'),
      mensagemErro:    req.flash('erro'),
      contatoSucesso:  req.flash('contatoSucesso'),
      contatoErro:     req.flash('contatoErro'),
      titulo:          cfg.site_nome || 'Blog'
    });
  } catch (err) {
    console.error('Falha ao renderizar a página inicial.');
    res.status(500).render('erro', { mensagem: 'Erro interno.' });
  }
});

// ── GET /blog ─────────────────────────────────────────────────────────────────
router.get('/blog', (req, res) => {
  try {
    const cfg   = configurarLinksPublicos(getCfg());
    const stats = getMergedStats();

    const paginaAtual    = Math.max(1, parseInt(req.query.page, 10) || 1);
    const tagSelecionada = (req.query.tag || '').trim();
    const busca          = (req.query.q || '').trim();
    const porPagina      = 9;

    const condicoes = ['publicado=1'];
    const params    = [];
    if (tagSelecionada) {
      condicoes.push('tags LIKE ?');
      params.push(`%${tagSelecionada}%`);
    }
    if (busca) {
      condicoes.push('(titulo LIKE ? OR descricao LIKE ?)');
      params.push(`%${busca}%`, `%${busca}%`);
    }
    const whereSql = condicoes.join(' AND ');

    const totalArtigos = db.prepare(`SELECT COUNT(*) AS n FROM artigos WHERE ${whereSql}`).get(...params).n;
    const totalPaginas = Math.max(1, Math.ceil(totalArtigos / porPagina));
    const offset       = (paginaAtual - 1) * porPagina;

    const artigos = db.prepare(
      `SELECT * FROM artigos WHERE ${whereSql} ORDER BY criado DESC LIMIT ? OFFSET ?`
    ).all(...params, porPagina, offset);
    artigos.forEach(a => { a.dataFormatada = formatarData(a.criado); });

    const artigosParaExibir = db.prepare(
      `SELECT titulo,slug,descricao,tags,criado FROM artigos WHERE ${whereSql} ORDER BY criado DESC`
    ).all(...params);
    artigosParaExibir.forEach(a => { a.dataFormatada = formatarData(a.criado); });

    const todosPublicados = db.prepare('SELECT tags FROM artigos WHERE publicado=1').all();
    const tagsSet = new Set();
    todosPublicados.forEach(a => {
      String(a.tags || '').split(',').forEach(t => {
        const tag = t.trim();
        if (tag) tagsSet.add(tag);
      });
    });
    const tags = Array.from(tagsSet).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const artigosComMeta = artigos.map(metaArtigo);
    const artigoDestaque = artigosComMeta.length >= 2 ? artigosComMeta[0] : null;
    res.render('blog', {
      cfg, stats, artigos: artigosComMeta, tags,
      paginaAtual, totalPaginas,
      tagSelecionada, busca,
      artigosParaExibir,
      artigoDestaque,
      seo: linksSeo(req, `Blog — ${cfg.site_nome || 'Psicologia'}`, 'Artigos e conteúdos sobre psicologia, comportamento e bem-estar emocional.')
    });
  } catch (err) {
    console.error('Falha ao renderizar o blog.');
    res.status(500).render('erro', { mensagem: 'Erro interno.' });
  }
});

// ── GET /api/slots ── com rate limit ──────────────────────────────────────────
router.get('/api/slots', apiLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { data, tipo, revisao } = req.query;
    res.json(await comDisponibilidade(data, tipo, (resultado, livre, item) => {
      if (livre && revisao && revisao !== item.revisao) {
        return { ok: false, slots: [], erro: 'A modalidade mudou. Atualize a página para consultar novamente.' };
      }
      return livre && revisao ? { ...resultado, valor: item.valor } : resultado;
    }, {
      consultarModalidade: () => tipo === undefined ? modalidades.ativas(getCfg())[0] : modalidadeAtiva(tipo),
    }));
  } catch (err) {
    console.error('Falha ao consultar disponibilidade.');
    res.status(503).json({ ok: false, slots: [], erro: 'Não foi possível consultar a disponibilidade. Tente novamente.' });
  }
});

// ── GET /api/pix-qrcode ── com rate limit ─────────────────────────────────────
router.get('/api/pix-qrcode', apiLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const cfg = getCfg();
    if (payments.getPaymentProvider(cfg) !== 'pix_manual')
      return res.status(400).json({ ok: false, erro: 'PIX manual não está ativo no momento.' });

    const item = req.query.tipo === undefined ? modalidades.ativas(cfg)[0] : modalidadeAtiva(req.query.tipo, cfg);
    if (!item) return res.status(400).json({ ok: false, erro: 'Tipo inválido.' });
    if (req.query.revisao && req.query.revisao !== item.revisao) {
      return res.status(409).json({ ok: false, erro: 'A modalidade mudou. Atualize a página antes de pagar.' });
    }
    const { valor } = item;
    const { payload, qrcode } = await pix.gerarQRCode({
      chave: cfg.pix_chave, beneficiario: cfg.pix_beneficiario || cfg.sobre_nome,
      cidade: cfg.pix_cidade || 'Brasil', valor, descricao: `Consulta ${item.id}`
    });
    res.json({ ok: true, qrcode, payload, valor });
  } catch (err) {
    console.error('Falha ao gerar QR Code.');
    res.status(500).json({ ok: false, erro: 'Erro ao gerar QR Code PIX.' });
  }
});

// ── GET /artigo/:slug ─────────────────────────────────────────────────────────
router.get('/artigo/:slug', (req, res) => {
  try {
    // Valida slug: apenas letras, números e hífens
    if (!/^[a-z0-9-]+$/.test(req.params.slug))
      return res.status(404).render('erro', { mensagem: 'Artigo não encontrado.' });

    const artigo = db.prepare('SELECT * FROM artigos WHERE slug=? AND publicado=1').get(req.params.slug);
    if (!artigo) return res.status(404).render('erro', { mensagem: 'Artigo não encontrado.' });
    db.prepare('UPDATE artigos SET views=views+1 WHERE id=?').run(artigo.id);

    const cfg = getCfg();
    artigo.dataFormatada = formatarData(artigo.criado);

    if (artigo.tipo === 'html' && artigo.arquivo) {
      if (!arquivos.artigoLocal(artigo.arquivo) || !regularFile(path.join(pastas.artigos, artigo.arquivo))) {
        return res.status(404).render('erro', { mensagem: 'Artigo não encontrado.' });
      }
      res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'self'");
      return res.sendFile(artigo.arquivo, { root: pastas.artigos, dotfiles: 'deny' }, err => {
        if (err && !res.headersSent) res.status(err.status || 404).render('erro', { mensagem: 'Artigo não encontrado.' });
      });
    }
    if (artigo.tipo === 'iframe' && artigo.url_embed) {
      const destino = httpsUrl(artigo.url_embed);
      if (!destino || destino.host.toLowerCase() === req.get('host')?.toLowerCase()) {
        return res.status(404).render('erro', { mensagem: 'Conteúdo não disponível.' });
      }
      return res.render('article-iframe', { artigo, cfg, titulo: artigo.titulo });
    }
    if (artigo.tipo === 'editor' && artigo.conteudo_html) {
      // Sanitiza o HTML antes de renderizar (previne XSS)
      artigo.conteudo_html = sanitizeHtml(artigo.conteudo_html, SANITIZE_OPTS);
      const artigoMeta = metaArtigo(artigo);
      const tags = String(artigo.tags || '').split(',').map(t => t.trim()).filter(Boolean);
      const relacionados = tags.length ? db.prepare('SELECT titulo,slug,descricao,tags,criado FROM artigos WHERE publicado=1 AND id<>? ORDER BY criado DESC, id DESC').all(artigo.id)
        .filter(a => String(a.tags || '').split(',').some(t => tags.includes(t.trim()))) : [];
      relacionados.forEach(a => { a.dataFormatada = formatarData(a.criado); });
      artigo.tempoLeitura = artigoMeta.tempoLeitura;
      return res.render('article-editor', {
        artigo, cfg, titulo: artigo.titulo,
        relacionados,
        seo: linksSeo(req, `${artigo.titulo} — ${cfg.site_nome || 'Psicologia'}`, artigo.descricao || textoPlanoArtigo(artigo.conteudo_html), 'article'),
        dadosEstruturados: { '@context':'https://schema.org', '@type':'Article', headline: artigo.titulo, description: String(artigo.descricao || textoPlanoArtigo(artigo.conteudo_html)).slice(0, 160), datePublished: artigo.criado, dateModified: artigo.criado, mainEntityOfPage: linksSeo(req, artigo.titulo, '', 'article').canonical || undefined }
      });
    }
    res.status(404).render('erro', { mensagem: 'Conteúdo não disponível.' });
  } catch (err) {
    res.status(500).render('erro', { mensagem: 'Erro ao carregar artigo.' });
  }
});

// ── POST /contato ─────────────────────────────────────────────────────────────
router.post('/contato',
  contatoLimiter,
  body('nome').trim().notEmpty().withMessage('Nome obrigatório.').isLength({ max: 100 }),
  body('email').trim().isEmail().withMessage('E-mail inválido.').normalizeEmail(),
  body('mensagem').trim().notEmpty().isLength({ min: 5, max: 2000 }),
  (req, res) => {
    const erros = validationResult(req);
    if (!erros.isEmpty()) {
      req.flash('contatoErro', erros.array().map(e => e.msg).join(' '));
      return res.redirect('/#contato');
    }
    db.prepare('INSERT INTO mensagens (nome,email,mensagem) VALUES (?,?,?)').run(req.body.nome, req.body.email, req.body.mensagem);
    req.flash('contatoSucesso', '✅ Mensagem enviada com sucesso!');
    res.redirect('/#contato');
  }
);

// ── POST /agendar ── com rate limit ───────────────────────────────────────────
function basePagamento(req) {
  try { return payments.buildBaseUrl(req); }
  catch (err) {
    if (err instanceof payments.CheckoutRecusado) return '';
    throw err;
  }
}

function encaminharCheckout(req, res, checkoutUrl) {
  // Em Chromium, form-action também abrange o redirecionamento de um POST.
  // Termine o envio na origem antes de navegar para o provedor, sem afrouxar a CSP.
  if (req.get('Sec-Fetch-Mode') === 'navigate' || req.get('Accept')?.includes('text/html')) {
    return res.render('agendamento-checkout', { checkoutUrl });
  }
  return res.redirect(checkoutUrl);
}

router.post('/agendar',
  agendamentoLimiter,
  uploadComp.single('comprovante'),
  body('nome').isString().withMessage('Nome obrigatório.').bail().trim().notEmpty().withMessage('Nome obrigatório.').isLength({ max: 150 }),
  body('email').isString().withMessage('E-mail inválido.').bail().trim().isEmail().withMessage('E-mail inválido.').normalizeEmail(),
  body('telefone').isString().withMessage('Telefone obrigatório.').bail().trim().notEmpty().withMessage('Telefone obrigatório.').isLength({ max: 20 }),
  body('observacao').optional().isString().withMessage('Observação inválida.'),
  body('data_consulta').trim(),
  body('horario').trim(),

  async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const recusar = mensagem => {
      req.flash('erro', mensagem);
      return res.redirect('/#agendamentos');
    };
    const erros = validationResult(req);
    if (!erros.isEmpty()) return recusar(erros.array().map(e => e.msg).join(' '));
    const { nome, email, telefone, data_consulta, horario, tipo_atendimento, observacao = '' } = req.body;
    const metodo = req.body.metodo_pagamento;
    if (metodo !== undefined && !['pix', 'cartao', 'stripe', 'pix_manual'].includes(metodo)) {
      return recusar('Forma de pagamento inválida.');
    }
    const consentimento = req.body.whatsapp_consentimento === '1';
    const token = req.body.operacao_agendamento;
    const operacao = envioAgendamento.validar(token);
    if ((token !== undefined || metodo === 'cartao' || metodo === 'pix') && !operacao) return recusar('Formulário inválido. Reabra a página para agendar.');
    const assinatura = operacao && envioAgendamento.assinaturaDados(
      [nome, email, telefone, data_consulta, horario, tipo_atendimento, observacao, consentimento, ...(metodo === undefined ? [] : [metodo])], req.file);
    const buscarEnvio = () => operacao && envioAgendamento.buscar(operacao);
    const recuperar = async anterior => {
      if (anterior.assinatura !== assinatura || !anterior.id) {
        return recusar('Esta operação já foi usada com outros dados. Inicie um novo agendamento; a reserva anterior não foi alterada.');
      }
      // O primeiro POST pode ainda estar aguardando o provedor, sem travar o SQLite.
      for (let i = 0; i < 5 && anterior?.payment_status === 'criando_checkout'; i++) {
        await aguardar(300);
        anterior = buscarEnvio();
      }
      if (anterior?.status === 'pendente' && ['checkout_criado', 'pending'].includes(anterior.payment_status) &&
          httpsUrl(anterior.payment_checkout_url)) return encaminharCheckout(req, res, anterior.payment_checkout_url);
      if (anterior?.status !== 'cancelado' && anterior?.payment_provider === 'pix_manual') {
        req.flash('sucesso', 'Este agendamento já foi solicitado. Confira o estado com o consultório.');
        return res.redirect('/#agendamentos');
      }
      if (anterior?.payment_status === 'criando_checkout') {
        return res.status(202).render('erro', { mensagem: 'Seu checkout ainda está sendo preparado. Use o botão Voltar do navegador e reenvie o mesmo formulário em instantes.' });
      }
      if (anterior?.payment_status === 'indeterminado') {
        return recusar('Não foi possível verificar o checkout. A reserva aguarda reconciliação; entre em contato.');
      }
      return recusar('Este agendamento já foi processado. Se precisar confirmar o estado, entre em contato com o consultório.');
    };
    let agendObj;
    let cfg;
    let gravado;
    try {
      const anterior = buscarEnvio();
      if (anterior) return await recuperar(anterior);
      const resultado = await comDisponibilidade(data_consulta, tipo_atendimento, (consulta, livre, modalidade) => {
        const existente = buscarEnvio();
        if (existente) return { existente };
        if (!livre) return { erro: consulta.erro || consulta.aviso || 'Horário indisponível. Consulte a agenda novamente.' };
        cfg = getCfg();
        const provider = payments.getPaymentProvider(cfg);
        if (!['pix_manual', 'stripe', 'mercadopago'].includes(provider) || (provider === 'mercadopago' && cfg.mercadopago_ativo === '0')) return { erro: 'Provedor de pagamento não configurado.' };
        if (metodo !== undefined && !payments.metodosDisponiveis(cfg, basePagamento(req)).includes(metodo)) {
          return { erro: 'Forma de pagamento indisponível. Atualize a página e selecione novamente.' };
        }
        if (provider !== 'pix_manual' && req.file) return { erro: 'Comprovante manual só é aceito quando o pagamento está em PIX manual.' };

        if (req.body.modalidade_revisao && req.body.modalidade_revisao !== modalidade.revisao) {
          return { erro: 'A modalidade mudou. Atualize a página antes de agendar.' };
        }
        const { valor, titulo, descricao, minutos } = modalidade;
        const file = arquivos.preparar(req.file, 'comprovante');
        if (file) gravado = arquivos.gravar(file, 'uploads');
        const comprovante = file?.filename || null;
        const payment_status = provider === 'pix_manual' ? 'manual_pending' : 'criando_checkout';
        const payment_reference = provider === 'pix_manual' ? null : (metodo === 'pix' ? 'pix_' : '') + randomUUID();
        const ambienteMP = provider === 'mercadopago' && cfg.mercadopago_api === 'orders'
          ? payments.mercadoPagoCredentials(cfg).ambiente : null;
        const credencialMP = ambienteMP ? identificadorCredencial(payments.mercadoPagoCredentials(cfg).token) : null;
        const comDiaLegado = db.prepare('PRAGMA table_info(agendamentos)').all()
          .some(coluna => coluna.name === 'dia');
        const { lastInsertRowid: id } = db.prepare(`
          INSERT INTO agendamentos (nome,email,telefone,data_consulta,horario,tipo_atendimento,tipo_atendimento_nome,tipo_atendimento_descricao,duracao_minutos,valor,
            comprovante,observacao,payment_provider,payment_status,payment_reference,payment_mp_ambiente,payment_mp_credencial${comDiaLegado ? ',dia' : ''})
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?${comDiaLegado ? ',?' : ''})
        `).run(nome, email, telefone, data_consulta, horario, tipo_atendimento, titulo, descricao, minutos, valor,
          comprovante, observacao, provider, payment_status, payment_reference, ambienteMP, credencialMP, ...(comDiaLegado ? [data_consulta] : []));
        if (operacao) envioAgendamento.registrar(operacao, assinatura, id);
        whatsappFila.consentir(id, 'formulario_publico_v1', consentimento, true);
        if (consentimento) {
          const registrarManual = db.prepare('INSERT OR IGNORE INTO whatsapp_efeitos(agendamento_id,evento) VALUES (?,?)');
          registrarManual.run(id, 'recebido');
          if (provider === 'pix_manual') registrarManual.run(id, 'pendente');
        }
        return { agendamento: { id, nome, email, telefone, data_consulta, horario, tipo_atendimento,
          tipo_atendimento_nome: titulo, tipo_atendimento_descricao: descricao, duracao_minutos: minutos,
          valor, comprovante, observacao, status: 'pendente',
          payment_provider: provider, payment_status, payment_reference } };
      }, { hora: horario || '', consultarModalidade: () => modalidadeAtiva(tipo_atendimento) });
      if (resultado.existente) return await recuperar(resultado.existente);
      if (resultado.erro) return recusar(resultado.erro);
      agendObj = resultado.agendamento;
    } catch (err) {
      if (gravado) fs.unlink(gravado, () => {});
      if (err.status === 400) return next(err);
      console.error('Falha ao reservar.');
      return recusar('Não foi possível consultar ou reservar o horário. Tente novamente.');
    }

    if (agendObj.payment_provider === 'pix_manual') {
      req.flash('sucesso', '✅ Agendamento solicitado! O horário ficou reservado e aguarda a validação manual do PIX pelo admin.');
      return res.redirect('/#agendamentos');
    }

    let enviado = false;
    try {
      // A reserva e a referência já foram confirmadas na transação local.
      const args = { agendamento: agendObj, cfg, metodo, baseUrl: payments.buildBaseUrl(req), statusToken: calendar.gerarTokenICS(agendObj.id) };
      enviado = true;
      const checkout = agendObj.payment_provider === 'stripe'
        ? await payments.createStripeCheckout(args)
        : metodo === 'pix' ? await payments.createMercadoPagoPix(args)
          : cfg.mercadopago_api === 'orders' ? await payments.createMercadoPagoOrder(args)
            : await payments.createMercadoPagoPreference(args);
      if (typeof checkout.externalId !== 'string' || !checkout.externalId ||
          !checkout.checkoutUrl || new URL(checkout.checkoutUrl).protocol !== 'https:') {
        throw new Error('Resposta de checkout incompleta.');
      }

      db.prepare(`
        UPDATE agendamentos SET payment_external_id=COALESCE(payment_external_id, ?),
          payment_checkout_url=?, payment_payload=COALESCE(payment_payload, ?),
          payment_mp_conta=COALESCE(payment_mp_conta, ?),
          payment_status=CASE WHEN payment_status='criando_checkout' THEN 'checkout_criado' ELSE payment_status END
        WHERE id=?
      `).run(checkout.externalId, checkout.checkoutUrl, JSON.stringify(checkout.raw || {}),
        agendObj.payment_provider === 'mercadopago' ? contaMercadoPago(checkout.raw) : null, agendObj.id);
      const atual = db.prepare('SELECT * FROM agendamentos WHERE id=?').get(agendObj.id);
      if (atual.status !== 'pendente') return res.redirect(`/pagamento/retorno?agendamento=${encodeURIComponent(args.statusToken)}`);
      return encaminharCheckout(req, res, checkout.checkoutUrl);
    } catch (err) {
      const recusado = !enviado || err instanceof payments.CheckoutRecusado;
      if (agendObj.payment_provider === 'mercadopago') {
        console.warn('Mercado Pago checkout diagnostic', {
          kind: recusado ? 'rejected' : 'indeterminate',
          api: metodo === 'pix' || cfg.mercadopago_api === 'orders' ? 'orders' : 'preferences',
          metodo: metodo || 'legado',
          reason: err.diagnostic?.problemas || undefined,
          httpStatus: Number.isInteger(err.httpStatus) ? err.httpStatus : undefined,
          providerCode: ['order_items_total_amount_mismatch', 'invalid_total_amount', 'json_syntax_error'].includes(err.providerCode)
            ? err.providerCode : undefined,
        });
      }
      console.error('Erro ao iniciar pagamento automático:', recusado ? 'recusa de criação' : 'resultado indeterminado');
      db.prepare(`
        UPDATE agendamentos SET status=?, payment_status=?
        WHERE id=? AND status='pendente' AND payment_status='criando_checkout'
      `).run(recusado ? 'cancelado' : 'pendente', recusado ? 'falha_checkout' : 'indeterminado', agendObj.id);
      req.flash('erro', recusado
        ? 'Não foi possível iniciar o checkout. O horário foi liberado.'
        : 'Não foi possível verificar o checkout. A reserva aguarda reconciliação; entre em contato.');
      return res.redirect('/#agendamentos');
    }
  }
);

router.get('/pagamento/pix/:token', apiLimiter, async (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const id = calendar.verificarTokenICS(req.params.token);
  const a = id && db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
  if (!a?.payment_reference?.startsWith('pix_')) return res.sendStatus(404);

  try {
    const order = JSON.parse(a.payment_payload || '{}');
    const { codigo, expiracao, ticketUrl } = payments.detalhesPix(order);
    const emissao = Date.parse(order.created_date || order.date_created);
    const validade = Date.parse(expiracao) || (Number.isFinite(emissao) ? emissao + 30 * 60_000 : null);
    const encerrado = a.status === 'cancelado' || a.payment_status === 'falha_checkout';
    const expirado = encerrado && a.payment_status === 'expirado' &&
      (order.status === 'expired' || order.status_detail === 'expired');
    const aprovado = a.status === 'confirmado' && a.payment_status === 'approved';
    const aguardando = !encerrado && a.status === 'pendente' &&
      ['checkout_criado', 'pending'].includes(a.payment_status) && (!validade || validade > Date.now());
    const estado = aprovado ? 'Pagamento confirmado' : a.payment_status === 'pago_reconciliar' ? 'Pagamento em verificação' :
      expirado ? 'Cobrança expirada' : encerrado ? 'Pagamento cancelado' :
        aguardando ? 'Aguardando pagamento' : 'Pagamento em verificação';
    return res.render('pagamento-pix', {
      estado, aguardando, aprovado, teste: ambienteSalvo(a) === 'teste',
      codigo: aguardando ? codigo : '',
      ticketUrl: aguardando ? ticketUrl : null,
      qrcode: aguardando && codigo ? await require('qrcode').toDataURL(codigo) : null,
      validade: validade && new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
      }).format(validade),
      valor: payments.formatValorBRL(a.valor), referencia: a.payment_external_id,
      statusUrl: req.path,
      agendaUrl: aprovado ? '/pagamento/retorno?agendamento=' + encodeURIComponent(req.params.token) : null,
    });
  } catch (err) { return next(err); }
});

router.get('/consulta/status/:token', apiLimiter, adminToken, (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const consulta = notificacoes.consultaAutorizada(req.params.token);
  const estados = { pendente: 'aguardando confirmação', confirmado: 'confirmada', cancelado: 'cancelada' };
  const mensagem = consulta ? 'Consulta: ' + (estados[consulta.status] || 'entre em contato') + '.' : 'Consulta não encontrada ou link expirado.';
  const pagamento = consulta && (['paid', 'approved'].includes(consulta.payment_status) ? 'Pagamento aprovado.' :
    ['pagamento_falhou', 'falha_checkout', 'rejected'].includes(consulta.payment_status) ? 'Pagamento não aprovado.' :
      consulta.payment_status === 'pago_reconciliar' ? 'Pagamento em reconciliação.' :
        consulta.status === 'pendente' ? 'Pagamento ainda não confirmado.' : '');
  const consentimento = consulta && db.prepare('SELECT aceito,revogado FROM wa_consentimento WHERE id=?').get(consulta.id);
  return res.status(consulta ? 200 : 404).render('consulta-status', {
    mensagem, pagamento, revogacao: consentimento?.aceito && !consentimento.revogado ? req.params.token : null,
    revogado: !!consentimento?.revogado,
  });
});

router.post('/consulta/status/:token/whatsapp/revogar', apiLimiter, sameOrigin, csrf, (req, res) => {
  const consulta = notificacoes.consultaAutorizada(req.params.token);
  if (!consulta) return res.sendStatus(404);
  db.transacao(() => whatsappFila.revogar(consulta.id));
  res.set('Referrer-Policy', 'no-referrer');
  res.redirect(303, '/consulta/status/' + req.params.token);
});
router.get('/pagamento/retorno', (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const id = calendar.verificarTokenICS(req.query.agendamento || '');
  if (!id) {
    req.flash('erro', 'Retorno de pagamento inválido.');
    return res.redirect('/#agendamentos');
  }

  const agend = db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
  if (!agend) {
    req.flash('erro', 'Agendamento não encontrado.');
    return res.redirect('/#agendamentos');
  }

  const cfg = getCfg();
  const status = String(req.query.status || '').toLowerCase();

  if (agend.status === 'confirmado') {
    req.flash('sucesso', JSON.stringify({
      msg: ['paid', 'approved'].includes(agend.payment_status)
        ? 'Pagamento aprovado. Sua consulta foi confirmada e já pode ser adicionada à agenda.'
        : 'Sua consulta foi confirmada e já pode ser adicionada à agenda.',
      linkAgenda: calendar.gerarLinkGoogleAgenda(agend, cfg),
      icsToken: calendar.gerarTokenICS(agend.id)
    }));
    return res.redirect('/#agendamentos');
  }

  if (['rejected', 'pagamento_falhou', 'falha_checkout'].includes(agend.payment_status)) {
    req.flash('erro', 'O pagamento não foi aprovado e a consulta não foi confirmada.');
    return res.redirect('/#agendamentos');
  }

  if (agend.status === 'cancelado' || agend.payment_status === 'pago_reconciliar') {
    req.flash('erro', 'A consulta não foi confirmada. Se houve pagamento, entre em contato para reconciliação.');
    return res.redirect('/#agendamentos');
  }

  if (status === 'cancelled') {
    req.flash('erro', 'Você saiu do checkout. A reserva não é liberada até o provedor confirmar o encerramento.');
    return res.redirect('/#agendamentos');
  }

  req.flash('sucesso', 'Pagamento ainda não confirmado. Sua consulta aguarda a atualização do provedor.');
  res.redirect('/#agendamentos');
});

router.post('/webhooks/stripe', async (req, res) => {
  const cfg = getCfg();
  let event;
  try {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    event = payments.verifyStripeWebhook(rawBody, req.get('Stripe-Signature'), cfg.stripe_webhook_secret);
  } catch (err) {
    return res.status(400).send('Webhook inválido.');
  }
  try {
    const type = event.type;
    const object = event.data?.object || {};
    const tipos = ['checkout.session.completed', 'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed', 'checkout.session.expired'];
    const id = Number(object.metadata?.agendamento_id || object.client_reference_id);
    if (Number.isSafeInteger(id) && id > 0 && object.id && tipos.includes(type)) {
      const pago = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(type) &&
        object.payment_status === 'paid';
      await registrarPagamento(id, {
        provider: 'stripe', externalId: object.id, payload: object, pago,
        chave: typeof event.id === 'string' && event.id ? event.id : undefined,
        expirado: type === 'checkout.session.expired' && object.payment_status === 'unpaid',
        status: pago ? 'paid' : type === 'checkout.session.async_payment_failed' ? 'pagamento_falhou' : 'pagamento_pendente',
        centavos: object.amount_total, moeda: object.currency,
        corresponde: a => a.payment_external_id ? a.payment_external_id === object.id :
          !!a.payment_reference && a.payment_reference === object.metadata?.reserva_ref,
      });
    }

    res.json({ received: true });
  } catch (err) {
    console.error('Falha no webhook Stripe.');
    res.status(500).json({ received: false });
  }
});

router.post('/webhooks/mercadopago', async (req, res) => {
  const cfg = getCfg();
  const ativo = payments.mercadoPagoCredentials(cfg).ambiente;
  const outro = ativo === 'teste' ? 'producao' : 'teste';
  const modos = [ativo];
  if (cfg['mercadopago_access_token_' + outro] && cfg['mercadopago_webhook_secret_' + outro]) modos.push(outro);
  const candidatos = modos.map(ambiente => {
    const config = { ...cfg, mercadopago_ambiente: ambiente };
    const credenciais = payments.mercadoPagoCredentials(config);
    const resourceId = payments.verifyMercadoPagoWebhook(req.query['data.id'], req.get('x-request-id'),
      req.get('x-signature'), credenciais.webhookSecret);
    return { config, credenciais, resourceId };
  }).filter(item => item.resourceId);
  const recurso = candidatos[0];
  const resourceId = recurso?.resourceId;
  if (!resourceId) return res.status(401).json({ ok: false });

  try {
    const isOrder = String(req.query.type || req.body?.type || '').toLowerCase() === 'order';
    if (isOrder) {
      if (db.prepare('SELECT 1 FROM agendamentos_teste_descartados WHERE order_id=?').get(resourceId)) {
        return res.status(200).json({ ok: true });
      }
      const local = db.prepare(`SELECT payment_mp_ambiente,payment_mp_credencial FROM agendamentos
        WHERE payment_provider='mercadopago' AND payment_external_id=? COLLATE NOCASE`).get(resourceId);
      const candidato = local?.payment_mp_ambiente
        ? candidatos.find(item => item.credenciais.ambiente === local.payment_mp_ambiente) : recurso;
      if (!candidato || (local?.payment_mp_credencial &&
          local.payment_mp_credencial !== identificadorCredencial(candidato.credenciais.token))) {
        return res.status(409).json({ ok: false });
      }
      const { credenciais } = candidato;
      const order = await payments.fetchMercadoPagoOrder(resourceId, candidato.config);
      if (String(order.id).toLowerCase() !== String(resourceId).toLowerCase()) return res.status(422).json({ ok: false });
      const match = String(order.external_reference || '').match(/^agendamento_(\d+)_([A-Za-z0-9_-]*)$/);
      if (!match) return res.json({ ok: true });
      const pixDireto = match[2].startsWith('pix_');
      await registrarPagamento(Number(match[1]), payments.eventoMercadoPagoOrder(order, a =>
        a.payment_reference && order.external_reference === payments.mercadoPagoExternalReference(a) &&
          (!pixDireto || !['expired', 'canceled', 'cancelled', 'failed', 'rejected'].includes(order.status) ||
            payments.valorEmCentavos(a.valor) === payments.centavosOrder(order.total_amount)) &&
          (!a.payment_external_id || a.payment_external_id === order.id) &&
          (!a.payment_mp_ambiente || ambienteSalvo(a) === credenciais.ambiente) &&
          (!ambienteDeclarado(order) || ambienteDeclarado(order) === credenciais.ambiente) &&
          (!a.payment_mp_conta || a.payment_mp_conta === contaMercadoPago(order)) &&
          (!a.payment_mp_credencial || a.payment_mp_credencial === identificadorCredencial(credenciais.token)), pixDireto));
      return res.status(200).json({ ok: true });
    }
    const paymentId = resourceId;
    const payment = await payments.fetchMercadoPagoPayment(paymentId, recurso.config);
    if (String(payment.id).toLowerCase() !== String(paymentId).toLowerCase()) return res.status(422).json({ ok: false });
    const [id, referencia] = String(payment.external_reference || '').split(':');
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || !payment.id) return res.json({ ok: true });
    await registrarPagamento(Number(id), {
      provider: 'mercadopago', externalId: null, payload: payment,
      pago: payment.status === 'approved', status: payment.status,
      centavos: Number.isFinite(payment.transaction_amount) ? Math.round(payment.transaction_amount * 100) : null,
      moeda: String(payment.currency_id || '').toLowerCase(),
      corresponde: a => !a.payment_reference?.startsWith('pix_') && (referencia ? a.payment_reference === referencia : !!a.payment_checkout_url && !/^[\da-f-]{36}$/i.test(a.payment_reference || '')),
    });

    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Falha no webhook Mercado Pago.');
    res.status(500).json({ ok: false });
  }
});

// ── GET /agenda/ics/:token ── com token HMAC ──────────────────────────────────
router.get('/agenda/ics/:token', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = calendar.verificarTokenICS(req.params.token);
  if (!id) return res.status(400).send('Token inválido.');
  try {
    const agend = db.prepare('SELECT * FROM agendamentos WHERE id=?').get(id);
    if (!agend) return res.status(404).send('Agendamento não encontrado.');
    if (agend.status !== 'confirmado') return res.status(403).send('A agenda só fica disponível após a confirmação.');
    const cfg = getCfg();
    const ics = calendar.gerarICS(agend, cfg);
    const [a, m, d] = agend.data_consulta.split('-');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="consulta-${d}-${m}-${a}.ics"`);
    res.send(ics);
  } catch (err) {
    res.status(500).send('Erro ao gerar arquivo.');
  }
});

module.exports = router;

