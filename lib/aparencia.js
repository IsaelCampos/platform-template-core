'use strict';

const original = { original: 'Original do componente' };
const estilos = { original: 'Original do componente', solido: 'Sólido', contornado: 'Contornado',
  suave: 'Suave', capsula: 'Cápsula', minimalista: 'Minimalista', editorial: 'Editorial' };
const escolha = (rotulo, padrao, opcoes) => ({ rotulo, padrao, opcoes });
const medida = (rotulo, valores, token) => ({
  ...escolha(rotulo, 'original', { ...original, ...Object.fromEntries(valores.map(n => [n, n + ' px'])) }),
  token, unidade: 'px',
});
const mostrar = { sim: 'Sim', nao: 'Não' };
const densidade = { compacta: 'Compacta', padrao: 'Padrão', ampla: 'Ampla' };
const modelo = opcoes => escolha('Modelo', 'original', opcoes);
const categorias = {
  botoes: { titulo: 'Botões', campos: {
    primario: escolha('Estilo primário', 'original', estilos),
    secundario: escolha('Estilo secundário', 'original', estilos),
    raio: medida('Arredondamento', [0, 4, 8, 12, 16, 24], 'acao-raio'),
    borda: medida('Espessura da borda', [0, 1, 2, 3], 'acao-borda'),
    tamanho: escolha('Tamanho', 'original', { ...original, pequeno: 'Pequeno', medio: 'Médio', grande: 'Grande' }),
    espaco: medida('Espaçamento interno horizontal', [8, 12, 16, 20, 24, 32], 'acao-espaco'),
    icone: escolha('Ícones decorativos', 'sim', mostrar),
    transicao: escolha('Transições', 'original', { ...original, nenhuma: 'Nenhuma', leve: 'Leve', moderada: 'Moderada' }),
  } },
  cartoes: { titulo: 'Cartões de atendimento', campos: {
    modelo: escolha('Modelo', 'classico', { classico: 'Editorial clássico', moderno: 'Moderno arredondado',
      horizontal: 'Minimalista horizontal', premium: 'Premium com destaque' }),
    raio: medida('Arredondamento', [0, 4, 8, 12, 16, 24], 'cartao-raio'),
    borda: medida('Espessura da borda', [0, 1, 2, 3], 'cartao-borda'),
    espaco: medida('Espaçamento interno', [12, 16, 20, 24, 28, 32], 'cartao-espaco'),
    intervalo: medida('Distância entre cartões', [8, 12, 16, 20, 24, 32], 'cartao-intervalo'),
    sombra: escolha('Sombra', 'nenhuma', { nenhuma: 'Nenhuma', discreta: 'Discreta', moderada: 'Moderada' }),
    icone: escolha('Ícone decorativo', 'sim', mostrar),
    densidade: escolha('Densidade', 'padrao', { compacta: 'Compacta', padrao: 'Padrão', confortavel: 'Confortável' }),
  } },
  cabecalho: { titulo: 'Cabeçalho', campos: {
    modelo: modelo({ original: 'Clássico', centralizado: 'Centralizado', flutuante: 'Flutuante' }),
    posicao: escolha('Posição', 'fixa', { fixa: 'Fixa', fluxo: 'Na página' }),
    cta: escolha('Exibir CTA de agendamento', 'sim', mostrar),
    densidade: escolha('Densidade', 'padrao', densidade),
    sombra: escolha('Sombra (flutuante)', 'discreta', { nenhuma: 'Nenhuma', discreta: 'Discreta' }),
  } },
  hero: { titulo: 'Hero', campos: {
    modelo: modelo({ original: 'Editorial dividido', centralizado: 'Centralizado', invertido: 'Editorial invertido' }),
  } },
  sobre: { titulo: 'Sobre', campos: {
    modelo: modelo({ original: 'Original', editorial: 'Editorial dividido', narrativa: 'Narrativa centralizada' }),
  } },
  estatisticas: { titulo: 'Estatísticas', campos: {
    modelo: modelo({ original: 'Editorial clássico', cartoes: 'Cartões individuais', icones: 'Minimalista com ícones' }),
    mobile: escolha('Movimento no celular', 'animado', { animado: 'Automático', manual: 'Rolagem manual' }),
  } },
  formularios: { titulo: 'Formulários', campos: {
    modelo: modelo({ original: 'Original', contornado: 'Contornado', editorial: 'Editorial minimalista' }),
    raio: medida('Arredondamento', [0, 4, 8, 12, 16], 'estrutura-campo-raio'),
    densidade: escolha('Densidade', 'padrao', densidade),
  } },
  contato: { titulo: 'Contato', campos: {
    modelo: modelo({ original: 'Original', cartoes: 'Cartões de contato', editorial: 'Editorial dividido' }),
  } },
  rodape: { titulo: 'Rodapé', campos: {
    modelo: modelo({ original: 'Original', colunas: 'Organizado em colunas', centralizado: 'Minimalista centralizado' }),
  } },
  espacos: { titulo: 'Espaçamentos', campos: {
    densidade: escolha('Densidade global', 'padrao', densidade),
    secao: medida('Espaçamento vertical', [48, 64, 80, 96, 112], 'estrutura-secao'),
    interno: medida('Espaço interno', [12, 16, 24, 32], 'estrutura-interno'),
    largura: medida('Largura máxima de conteúdo', [960, 1080, 1160, 1280, 1440], 'estrutura-largura'),
  } },
  animacoes: { titulo: 'Animações', campos: {
    nivel: escolha('Intensidade', 'completas', { desativadas: 'Desativadas', discretas: 'Discretas', completas: 'Completas' }),
    velocidade: escolha('Velocidade das revelações discretas', 'normal', { lenta: 'Lenta', normal: 'Normal', rapida: 'Rápida' }),
  } },
};

const chave = (grupo, campo) => `aparencia_${grupo}_${campo}`;
function ler(cfg, grupo) {
  return Object.fromEntries(Object.entries(categorias[grupo].campos).map(([campo, { opcoes, padrao }]) => {
    const valor = cfg[chave(grupo, campo)];
    return [campo, typeof valor === 'string' && Object.hasOwn(opcoes, valor) ? valor : padrao];
  }));
}

function atributos(cfg, grupos = Object.keys(categorias)) {
  return grupos.map(grupo => {
    const valores = ler(cfg, grupo);
    const campos = categorias[grupo].campos;
    const extras = Object.entries(valores).some(([campo, valor]) =>
      !['primario', 'secundario', 'modelo'].includes(campo) && valor !== campos[campo].padrao);
    // Tanto os nomes quanto os valores vêm exclusivamente das listas internas.
    return Object.entries(valores).map(([campo, valor]) => `data-${grupo}-${campo}="${valor}"`)
      .concat(extras ? [`data-${grupo}-extras`] : []).join(' ');
  }).join(' ');
}

function medidasCss() {
  return Object.entries(categorias).flatMap(([grupo, { campos }]) =>
    Object.entries(campos).flatMap(([campo, { token, unidade, opcoes }]) =>
      token ? Object.keys(opcoes).filter(valor => valor !== 'original').map(valor =>
        `[data-${grupo}-${campo}="${valor}"]{--${token}:${valor}${unidade}}`) : [])).join('\n');
}

module.exports = { categorias, chave, ler, atributos, medidasCss };
