'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../database/db');
const aparencia = require('./aparencia');
const tipografia = require('./tipografia');
const presentation = require('./presentation');

const formato = 1;
const limiteArquivo = 16384;
const limiteTemas = 24;
const limiteHistorico = 30;
const chaveEstado = 'central_visual_v1';
const cores = {
  cor_primaria: '#A87568', cor_navy: '#43271E', cor_fundo: '#F2F0EA', cor_texto: '#43271E',
};
const grupos = {
  cores: { titulo: 'Cores', chaves: Object.keys(cores) },
  tipografia: { titulo: 'Tipografia', chaves: tipografia.chaves },
  ...Object.fromEntries(Object.entries(aparencia.categorias).map(([grupo, { titulo, campos }]) =>
    [grupo, { titulo, chaves: Object.keys(campos).map(campo => aparencia.chave(grupo, campo)) }])),
  artigos: { titulo: 'Artigos', chaves: ['artigos_modelo'] },
  depoimentos: { titulo: 'Depoimentos', chaves: ['depoimentos_modelo'] },
};
const chaves = Object.values(grupos).flatMap(grupo => grupo.chaves);
const corValida = valor => typeof valor === 'string' && /^#[0-9a-f]{6}$/i.test(valor);

function normalizar(cfg) {
  const dados = Object.fromEntries(Object.entries(cores).map(([chave, padrao]) =>
    [chave, corValida(cfg[chave]) ? cfg[chave] : padrao]));
  for (const [campo, valor] of Object.entries(tipografia.ler(cfg))) dados['tipografia_' + campo] = valor;
  for (const grupo of Object.keys(aparencia.categorias)) {
    for (const [campo, valor] of Object.entries(aparencia.ler(cfg, grupo))) dados[aparencia.chave(grupo, campo)] = valor;
  }
  for (const chave of Object.keys(presentation.models)) dados[chave] = presentation.select(chave, cfg[chave]);
  return dados;
}

class ErroVisual extends Error {
  constructor(mensagem, status = 400) {
    super(mensagem);
    this.status = status;
  }
}

function validar(dados) {
  if (!dados || Object.getPrototypeOf(dados) !== Object.prototype ||
      Object.keys(dados).length !== chaves.length || chaves.some(chave => !Object.hasOwn(dados, chave))) {
    throw new ErroVisual('O tema deve conter exatamente os campos visuais deste formato.');
  }
  const canonico = normalizar(dados);
  for (const [id, grupo] of Object.entries(grupos)) {
    if (grupo.chaves.some(chave => canonico[chave] !== dados[chave])) {
      const chave = grupo.chaves.find(chave => canonico[chave] !== dados[chave]);
      const campo = chave.slice(('aparencia_' + id + '_').length);
      const rotulo = aparencia.categorias[id]?.campos[campo]?.rotulo || grupo.titulo;
      const mensagem = id === 'tipografia' ? tipografia.validar(dados)[0] : rotulo + ': selecione uma opção válida.';
      const erro = new ErroVisual(mensagem);
      erro.grupo = id;
      throw erro;
    }
  }
  return canonico;
}

const original = normalizar({});
const identidade = [
  ['original','Original','A identidade inicial, sem as personalizações publicadas.', null],
  ['editorial','Editorial','Tons quentes e uma composição de revista.', ['#8C5144','#43271E','#F4EEE7','#43271E'], 'cormorant-garamond','manrope','editorial','classico','original','invertido','magazine'],
  ['minimalista','Minimalista','Superfícies neutras e leitura direta.', ['#545C5E','#263236','#F5F6F4','#283237'], 'dm-sans','inter','minimalista','horizontal','centralizado','original','classic'],
  ['organico','Orgânico','Verdes naturais e formas suaves.', ['#4B654C','#2B412C','#F1F3E9','#2C3A2F'], 'lora','manrope','suave','moderno','flutuante','original','gallery'],
  ['contemporaneo','Contemporâneo','Paleta fria e hierarquia objetiva.', ['#365C85','#243C56','#EDF3F9','#243A51'], 'montserrat','inter','solido','moderno','flutuante','invertido','classic'],
  ['acolhedor','Acolhedor','Tons quentes e composição centralizada.', ['#8C4C53','#543037','#FBF1EC','#513239'], 'lora','dm-sans','suave','moderno','centralizado','centralizado','classic'],
  ['sofisticado','Sofisticado','Fundo escuro e tipografia editorial.', ['#BC8D72','#F1DEC9','#1E242C','#EEE5DA'], 'playfair-display','manrope','contornado','premium','flutuante','invertido','magazine'],
];
const presets = Object.fromEntries(identidade.map(([id, nome, descricao, paleta, titulo, texto, botao, cartao, header, hero, artigos]) => {
  const configuracoes = { ...original };
  if (paleta) Object.assign(configuracoes, Object.fromEntries(Object.keys(cores).map((chave, i) => [chave, paleta[i]])), {
    tipografia_fonte_titulo: titulo, tipografia_fonte_texto: texto,
    aparencia_botoes_primario: botao, aparencia_cartoes_modelo: cartao,
    aparencia_cabecalho_modelo: header, aparencia_hero_modelo: hero, artigos_modelo: artigos,
    aparencia_animacoes_nivel: 'discretas',
    aparencia_estatisticas_modelo: id === 'sofisticado' ? 'icones' : 'original',
    aparencia_espacos_densidade: id === 'organico' ? 'ampla' : id === 'minimalista' ? 'compacta' : 'padrao',
  });
  return [id, { formato, nome, descricao, configuracoes: validar(configuracoes) }];
}));

function metadata(nome, descricao = '') {
  if (typeof nome !== 'string' || !nome.trim() || nome.trim().length > 70 ||
      typeof descricao !== 'string' || descricao.trim().length > 240 ||
      /[<>\u0000-\u001f]/.test(nome + descricao)) {
    throw new ErroVisual('Informe um nome de até 70 caracteres e uma descrição de até 240, sem marcação.');
  }
  return { nome: nome.trim(), descricao: descricao.trim() };
}

function importar(texto) {
  if (typeof texto !== 'string' || Buffer.byteLength(texto) > limiteArquivo) {
    throw new ErroVisual('O arquivo deve ter no máximo 16 KiB.', 413);
  }
  let item;
  try { item = JSON.parse(texto); }
  catch { throw new ErroVisual('JSON inválido.'); }
  if (!item || item.formato !== formato || Object.keys(item).some(key =>
    !['formato', 'nome', 'descricao', 'configuracoes'].includes(key))) {
    throw new ErroVisual('Formato de tema incompatível ou com propriedades desconhecidas.');
  }
  return { formato, ...metadata(item.nome, item.descricao), configuracoes: validar(item.configuracoes) };
}

function ler() {
  const linhas = db.prepare('SELECT chave, valor FROM configuracoes WHERE chave IN (' +
    [...chaves, chaveEstado].map(() => '?').join(',') + ')').all(chaves, chaveEstado);
  const cfg = Object.fromEntries(linhas.map(({ chave, valor }) => [chave, valor]));
  const publicada = normalizar(cfg);
  const estado = cfg[chaveEstado] === undefined
    ? { formato, revisao: 'inicial', rascunho: null, temas: [], historico: [] }
    : JSON.parse(cfg[chaveEstado]);
  if (estado.formato !== formato) throw new ErroVisual('Formato visual armazenado incompatível.', 409);
  return { ...estado, publicada };
}

function diferencas(a, b) {
  return Object.values(grupos).filter(grupo => grupo.chaves.some(chave => a[chave] !== b[chave])).map(grupo => grupo.titulo);
}

function gravar(chave, valor) {
  db.prepare('INSERT OR REPLACE INTO configuracoes (chave, valor) VALUES (?, ?)').run(chave, valor);
}

function alterar(revisao, fn) {
  return db.transacao(() => {
    const estado = ler();
    if (revisao !== estado.revisao) throw new ErroVisual('Outra aba ou sessão alterou a central. Revise seus valores e confirme novamente.', 409);
    fn(estado);
    const { publicada, ...persistir } = estado;
    persistir.revisao = randomUUID();
    gravar(chaveEstado, JSON.stringify(persistir));
    return persistir.revisao;
  });
}

function selecionar(estado, origem, id) {
  let item;
  if (origem === 'preset' && Object.hasOwn(presets, id)) item = presets[id];
  if (origem === 'tema') item = estado.temas.find(tema => tema.id === id);
  if (origem === 'versao') item = estado.historico.find(versao => versao.id === id);
  if (!item) throw new ErroVisual('Aparência não encontrada.', 404);
  return item;
}

function lerEdicao(texto) {
  if (typeof texto !== 'string' || Buffer.byteLength(texto) > limiteArquivo) throw new ErroVisual('Edição visual inválida.');
  let dados;
  try { dados = JSON.parse(texto); }
  catch { throw new ErroVisual('Edição visual inválida.'); }
  if (!dados || Object.getPrototypeOf(dados) !== Object.prototype ||
      Object.keys(dados).some(chave => !chaves.includes(chave))) throw new ErroVisual('Campos visuais inválidos.');
  return dados;
}

function editar(revisao, campos) {
  return alterar(revisao, estado => {
    const anterior = estado.rascunho;
    const configuracoes = validar({ ...(anterior?.configuracoes || estado.publicada), ...campos });
    estado.rascunho = { configuracoes, origem: anterior?.origem || 'Edição manual' };
  });
}

function verificarFontes(configuracoes) {
  for (const id of [configuracoes.tipografia_fonte_titulo, configuracoes.tipografia_fonte_texto]) {
    if (!fs.statSync(path.join(__dirname, '../public/fonts', id + '-latin.woff2'), {throwIfNoEntry: false})?.isFile()) {
      throw new ErroVisual('A fonte selecionada não está instalada.');
    }
  }
}

function publicar(estado, administrador, descricao) {
  if (!estado.rascunho) throw new ErroVisual('Não há rascunho para publicar.');
  const configuracoes = validar(estado.rascunho.configuracoes);
  if (!diferencas(configuracoes, estado.publicada).length) throw new ErroVisual('O rascunho não difere da aparência publicada.');
  verificarFontes(configuracoes);
  const agora = new Date().toISOString();
  if (!estado.historico.length) estado.historico.push({
    formato, id: randomUUID(), nome: 'Aparência anterior à Central', descricao: '',
    data: agora, administrador: null, origem: 'Configuração anterior', configuracoes: estado.publicada,
  });
  estado.historico.unshift({
    formato, id: randomUUID(), nome: 'Aparência publicada', descricao: metadata('Versão', descricao).descricao,
    data: agora, administrador, origem: estado.rascunho.origem, configuracoes,
  });
  estado.historico.length = Math.min(estado.historico.length, limiteHistorico);
  for (const chave of chaves) gravar(chave, configuracoes[chave]);
  gravar('config_version', randomUUID());
  estado.rascunho = null;
}

function executar(dados, administrador) {
  return alterar(dados.revisao, estado => {
    const atual = estado.rascunho?.configuracoes || estado.publicada;
    if (['aplicar','descartar','publicar','atualizar','excluir','importar'].includes(dados.acao) && dados.confirmar !== '1') {
      throw new ErroVisual('Confirme a operação selecionada.');
    }
    switch (dados.acao) {
      case 'criar':
        if (estado.rascunho) throw new ErroVisual('Já existe um rascunho.', 409);
        estado.rascunho = { configuracoes: estado.publicada, origem: 'Aparência publicada' };
        break;
      case 'descartar':
        estado.rascunho = null;
        break;
      case 'aplicar': {
        const item = selecionar(estado, dados.origem, dados.id);
        const configuracoes = { ...item.configuracoes };
        if (dados.preservar === '1') for (const chave of Object.keys(cores)) configuracoes[chave] = atual[chave];
        estado.rascunho = { configuracoes: validar(configuracoes), origem: item.nome };
        break;
      }
      case 'importar': {
        const item = importar(dados.json);
        if (dados.destino === 'tema') adicionarTema(estado, item);
        else if (dados.destino === 'rascunho') estado.rascunho = { configuracoes: item.configuracoes, origem: item.nome };
        else throw new ErroVisual('Selecione o destino da importação.');
        break;
      }
      case 'salvar-tema':
        adicionarTema(estado, { ...metadata(dados.nome, dados.descricao), configuracoes: atual });
        break;
      case 'duplicar':
      case 'renomear':
      case 'atualizar':
      case 'excluir': {
        const tema = selecionar(estado, 'tema', dados.id);
        if (dados.acao === 'excluir') estado.temas = estado.temas.filter(item => item !== tema);
        if (dados.acao === 'renomear') Object.assign(tema, metadata(dados.nome, dados.descricao));
        if (dados.acao === 'duplicar') adicionarTema(estado, { ...tema, ...metadata(dados.nome, dados.descricao) });
        if (dados.acao === 'atualizar') tema.configuracoes = atual;
        break;
      }
      case 'publicar':
        publicar(estado, administrador, dados.descricao ?? '');
        break;
      default:
        throw new ErroVisual('Operação visual desconhecida.');
    }
  });
}

function adicionarTema(estado, item) {
  if (estado.temas.length >= limiteTemas) throw new ErroVisual('Limite de 24 temas personalizados atingido.');
  const { nome, descricao, configuracoes } = item;
  estado.temas.unshift({ formato, id: randomUUID(), nome, descricao, configuracoes: validar(configuracoes) });
}

module.exports = { formato, limiteArquivo, cores, grupos, chaves, original, presets, ler, editar, executar,
  validar, importar, selecionar, lerEdicao, diferencas, ErroVisual };
