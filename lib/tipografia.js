'use strict';

const serif = "Georgia, 'Times New Roman', serif";
const sans = "system-ui, -apple-system, 'Segoe UI', sans-serif";
const catalogo = Object.fromEntries([
  ['cormorant-garamond', 'Cormorant Garamond', serif, 500, 700],
  ['playfair-display', 'Playfair Display', serif, 400, 900],
  ['lora', 'Lora', serif, 400, 700],
  ['libre-baskerville', 'Libre Baskerville', serif, 400, 700],
  ['manrope', 'Manrope', sans, 400, 700],
  ['dm-sans', 'DM Sans', sans, 400, 700],
  ['montserrat', 'Montserrat', sans, 400, 700],
  ['inter', 'Inter', sans, 400, 700],
].map(([id, nome, fallback, min, max]) => [id, { nome, fallback, min, max, familia: `'${nome}', ${fallback}` }]));

const campos = {
  fonte_titulo: { rotulo: 'Fonte dos títulos', padrao: 'cormorant-garamond' },
  fonte_texto: { rotulo: 'Fonte dos textos', padrao: 'manrope' },
  peso_titulo: { rotulo: 'Peso dos títulos', padrao: 'original', fonte: 'fonte_titulo' },
  peso_texto: { rotulo: 'Peso dos textos', padrao: 'original', fonte: 'fonte_texto' },
  peso_botao: { rotulo: 'Peso dos botões', padrao: 'original', fonte: 'fonte_texto' },
  escala_titulo: { rotulo: 'Escala dos títulos', padrao: '100', opcoes: { 90: '90%', 95: '95%', 100: '100%', 105: '105%', 110: '110%' } },
  escala_texto: { rotulo: 'Escala dos textos', padrao: '100', opcoes: { 95: '95%', 100: '100%', 105: '105%', 110: '110%' } },
  altura_linha: { rotulo: 'Altura das linhas', padrao: 'original', opcoes: { original: 'Original por componente', 160: '1,60', 170: '1,70', 180: '1,80', 190: '1,90' } },
  espaco_titulo: { rotulo: 'Espaçamento entre letras dos títulos', padrao: 'original',
    opcoes: { original: 'Original por componente', '-10': '−0,01 em', 0: '0 em', 10: '+0,01 em', 20: '+0,02 em' } },
};
const chaves = Object.keys(campos).map(campo => 'tipografia_' + campo);

function opcoes(campo, valores) {
  const definicao = campos[campo];
  if (definicao.opcoes) return definicao.opcoes;
  if (!definicao.fonte) return Object.fromEntries(Object.entries(catalogo).map(([id, item]) => [id, item.nome]));
  const { min, max } = catalogo[valores[definicao.fonte]];
  const pesos = Array.from({ length: (max - min) / 100 + 1 }, (_, index) => min + index * 100);
  return { original: 'Original por componente', ...Object.fromEntries(pesos.map(peso => [peso, String(peso)])) };
}

function ler(cfg) {
  const valores = {};
  for (const [campo, { padrao }] of Object.entries(campos)) {
    const valor = cfg['tipografia_' + campo];
    valores[campo] = typeof valor === 'string' && Object.hasOwn(opcoes(campo, valores), valor) ? valor : padrao;
  }
  return valores;
}

function validar(dados) {
  const valores = ler(dados);
  return Object.entries(campos)
    .filter(([campo]) => dados['tipografia_' + campo] !== valores[campo])
    .map(([, campo]) => `Campo ${campo.rotulo}: selecione uma opção válida para a fonte escolhida.`);
}

function fontesCss(ids, prefixo = '') {
  return [...new Set(ids)].map(id => {
    const { nome, min, max } = catalogo[id];
    return `@font-face{font-family:'${prefixo}${nome}';font-style:normal;font-weight:${min} ${max};font-display:swap;src:url('/fonts/${id}-latin.woff2') format('woff2');}`;
  }).join('\n');
}

function css(cfg, escopo = ':root') {
  const t = ler(cfg);
  const ids = [t.fonte_titulo, t.fonte_texto];
  const previa = escopo !== ':root';
  const familia = id => {
    const { nome, fallback } = catalogo[id];
    return previa ? `'Preview ${nome}', ${fallback}` : catalogo[id].familia;
  };
  const propriedades = [];
  if (previa || t.fonte_titulo !== campos.fonte_titulo.padrao) propriedades.push(['--fonte-serif', familia(t.fonte_titulo)]);
  if (previa || t.fonte_texto !== campos.fonte_texto.padrao) propriedades.push(['--fonte', familia(t.fonte_texto)]);
  for (const nome of ['titulo', 'texto', 'botao']) {
    if (t['peso_' + nome] !== 'original') propriedades.push(['--peso-' + nome, t['peso_' + nome]]);
  }
  if (t.escala_titulo !== '100') propriedades.push(['--escala-titulo', Number(t.escala_titulo) / 100]);
  if (t.escala_texto !== '100') propriedades.push(['--escala-texto', Number(t.escala_texto) / 100]);
  if (t.altura_linha !== 'original') propriedades.push(['--altura-texto', Number(t.altura_linha) / 100]);
  if (t.espaco_titulo !== 'original') propriedades.push(['--espaco-titulo', Number(t.espaco_titulo) / 1000 + 'em']);
  // As duas fontes originais já têm declarações estáticas, inclusive para fallback sem tema.
  const fontes = previa ? '' : fontesCss(ids.filter(id => !['cormorant-garamond', 'manrope'].includes(id)));
  if (!propriedades.length) return '';
  const titulos = ':root :is(h1,h2,h3,h4,h5,h6,.nav-logo,.tipo-card-corpo strong,.stat-pub-num)';
  const controles = ':root :is(button:not(.cal-dia),.btn,.btn-hero-prim,.btn-hero-sec,.btn-agendar,.btn-contato,.btn-footer-cta,.btn-outline,.btn-agendar-form)';
  const regras = [
    t.fonte_titulo !== 'cormorant-garamond' && `${titulos}{font-family:var(--fonte-serif);overflow-wrap:anywhere}\n:root .hero-titulo{line-height:1.08}`,
    t.escala_titulo !== '100' && ':root .tipo-card-corpo strong{font-size:calc(var(--cartao-titulo-base,1rem) * var(--escala-titulo))}',
    t.peso_titulo !== 'original' && `${titulos}{font-weight:var(--peso-titulo)}`,
    t.espaco_titulo !== 'original' && `${titulos}{letter-spacing:var(--espaco-titulo)}`,
    t.peso_botao !== 'original' && `${controles}{font-weight:var(--peso-botao)}`,
    t.fonte_texto !== 'manrope' && `${controles},:root :is(input:not(.pix-payload-input),select,textarea){font-family:var(--fonte)}`,
  ].filter(Boolean);
  return `\n${fontes}\n${escopo}{${propriedades.map(([nome, valor]) => nome + ':' + valor).join(';')}}\n${regras.join('\n').replaceAll(':root', escopo)}\n`;
}

module.exports = { catalogo, campos, chaves, ler, validar, opcoes, fontesCss, css };
