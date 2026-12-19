'use strict';

const db = require('../database/db');
const tipografia = require('./tipografia');
const medidasAparencia = require('./aparencia').medidasCss();

function renderTema(c, escopo, tipoPrevia) {
    const hex = v => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null;
    const terra = hex(c.cor_primaria)   || '#A87568';
    const navy  = hex(c.cor_navy)       || '#43271E';
    const fundo = hex(c.cor_fundo)      || '#F2F0EA';
    const texto = hex(c.cor_texto)      || '#43271E';
    const sec   = hex(c.cor_navy) || '#43271E'; // cor_navy é a secundária
    const luminancia = cor => {
      const canais = cor.slice(1).match(/../g).map(canal => parseInt(canal, 16) / 255);
      const [r, g, b] = canais.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return r * 0.2126 + g * 0.7152 + b * 0.0722;
    };
    const contraste = (a, b) => {
      const l1 = luminancia(a), l2 = luminancia(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const legivel = (fundo, preferida = '#FFFFFF') => {
      if (contraste(fundo, preferida) >= 4.5) return preferida;
      return contraste(fundo, '#FFFFFF') >= 4.5 ? '#FFFFFF' : '#000000';
    };
    const terraTexto = contraste(terra, '#FFFFFF') >= 4.5 ? terra : '#963E2A';
    const tonal = cor => '#' + fundo.slice(1).match(/../g).map((canal, i) =>
      Math.round(parseInt(canal, 16) * .88 + parseInt(cor.slice(1 + i * 2, 3 + i * 2), 16) * .12)
        .toString(16).padStart(2, '0')).join('');
    const suavePrimario = tonal(terra);
    const suaveSecundario = tonal(navy);

    // CORREÇÃO: usa :root igual ao style.css.
    // Mesma especificidade (0,1,0) → CSS cascade decide: último carregado vence.
    // tema.css é carregado DEPOIS do style.css no HTML, então sobrescreve. ✅
    const tokens = `
/* ===== TEMA DINÂMICO — gerado pelo admin ===== */
/* Mesmo seletor :root do style.css → cascade garante que este vence */
:root {
--terra:        ${terra};
--terra-dark:   ${terraTexto};
--on-terra:     ${legivel(terra)};
--on-navy:      ${legivel(navy)};
--terra-light:  ${terra};
--navy:         ${navy};
--navy-md:      ${sec};
--slate:        ${sec};
--cream:        ${fundo};
--cream-dark:   ${fundo};
--text:         ${texto};
--text-md:      ${texto};
--text-lt:      ${legivel('#FFFFFF', texto)};
--on-paper:     ${legivel(fundo, '#24313A')};
--cor-primaria: ${terra};
--cor-fundo:    ${fundo};
--acao-legivel: ${legivel(fundo, navy)};
--acao-no-rodape: ${legivel(terra, navy)};
--acao-suave-primaria: ${suavePrimario};
--acao-suave-secundaria: ${suaveSecundario};
--on-acao-suave-primaria: ${legivel(suavePrimario, texto)};
--on-acao-suave-secundaria: ${legivel(suaveSecundario, texto)};
}
`;
    const publico = tokens + `
/* Regras explícitas com !important para garantir aplicação */
.navbar                                   { background: ${fundo} !important; }
.footer                                   { background: ${terra} !important; }
.btn-hero-prim                            { background: ${terra} !important; box-shadow: 0 4px 14px ${terra}55 !important; }
.btn-contato                              { background: ${terra} !important; }
.btn-agendar-form                         { background: ${terra} !important; }
.btn-agendar                              { background: ${sec}   !important; }
.btn-agendar:hover                        { background: ${navy}  !important; }
.passo-num                                { background: ${terra} !important; }
.cal-nav                                  { background: ${navy}  !important; }
.cal-dia.disponivel:hover                 { background: ${terra} !important; color: var(--on-terra) !important; }
.cal-dia.selecionado                      { background: ${terra} !important; color: var(--on-terra) !important; }
.tipo-duracao                             { color: ${terraTexto} !important; }
.stat-pub-num                             { color: ${terraTexto} !important; }
.stat-pub-icone                           { color: ${terra} !important; }
.link-seta                                { color: ${terraTexto} !important; }
.estrela-on                               { color: #f59e0b !important; }
.tag                                      { background: ${terra}14 !important; color: ${legivel('#F2F2F2', terraTexto)} !important; }
.hero-titulo                              { color: ${navy}  !important; }
.sobre-info h2                            { color: ${navy}  !important; }
.secao-header h2                          { color: ${navy}  !important; }
.info-card-destaque                       { border-color: ${terra} !important; }
.hero-card                                { border-left-color: ${terra} !important; }
.resumo-lateral                           { border-color: ${terra} !important; }
.stat-pub-destaque                        { border-color: ${terra} !important; }
.btn-hero-prim:hover                      { background: ${terraTexto} !important; color: #FFFFFF !important; }
body                                      { background: ${fundo} !important; }
.agend-duvida a                           { color: ${legivel(fundo, terraTexto)} !important; }
.artigo-voltar                            { color: ${legivel(fundo, terraTexto)} !important; }
`;
    const preview = `:root{--on-preview:${legivel(fundo, texto)};--on-preview-title:${legivel(fundo, navy)}}\n`;
    // As abas só são inicializadas pelo script; não baixe fontes da amostra durante a pintura da aba Site.
    const aparenciaVisivel = ':where(.settings-panel:not([hidden])) .aparencia-previa';
    return escopo === 'admin' ? tokens + (tipoPrevia === 'tipografia'
      ? preview + tipografia.fontesCss(Object.keys(tipografia.catalogo), 'Preview ') + tipografia.css(c, aparenciaVisivel) + medidasAparencia : '')
      : (escopo === 'tipografia' ? '' : publico) + tipografia.css(c) + (escopo === 'tipografia' ? '' : medidasAparencia);
}

module.exports = function tema(req, res) {
  try {
    const c = Object.fromEntries(db.prepare("SELECT chave,valor FROM configuracoes WHERE chave <> 'central_visual_v1'").all().map(({ chave, valor }) => [chave, valor]));
    const css = renderTema(c, req.query.escopo, req.query.previa);
    res.setHeader('Content-Type', 'text/css; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.removeHeader('ETag');
    res.send(css);
  } catch (e) {
    console.error('Falha ao carregar tema.');
    res.setHeader('Content-Type', 'text/css');
    res.status(200).send('/* tema temporariamente indisponível */');
  }
};

module.exports.renderTema = renderTema;
