'use strict';

const central = require('./central-aparencia');
const aparencia = require('./aparencia');
const presentation = require('./presentation');
const { renderTema } = require('./tema');
const { numeroWhatsApp } = require('./telefone');

const rota = '/admin/configuracoes/visual/previa';
const db = require('../database/db');
const paginas = { inicio: 'index', agendamento: 'index', blog: 'blog', artigo: 'article-editor' };
const conteudo = {
  site_nome: 'ABA Sua Mente', site_subtitulo: 'Um espaço para cuidar de você',
  site_descricao: 'Atendimento psicológico com escuta, acolhimento e respeito ao seu tempo.',
  sobre_nome: 'Profissional de exemplo', sobre_bio: 'Conheça a proposta de atendimento e os caminhos possíveis para seu cuidado.',
  sobre_abordagem: 'Psicologia baseada em evidências', sobre_publico: 'Adultos',
  agendamento_titulo: 'Agende seu atendimento', pagamento_provedor: 'pix_manual',
  contato_email: 'contato@example.invalid', footer_descricao: 'Conteúdo ilustrativo para a prévia visual.',
};
const artigos = [
  ['escuta', 'Escuta e acolhimento', 'Um olhar cuidadoso sobre o que sentimos.'],
  ['rotina', 'Cuidado na rotina', 'Pequenos espaços de pausa no dia a dia.'],
  ['mudancas', 'Mudanças com gentileza', 'Como reconhecer seu próprio ritmo.'],
].map(([slug, titulo, descricao]) => ({
  slug, titulo, descricao, tags: 'Bem-estar', dataFormatada: '1 de junho', tempoLeitura: 3, views: 0,
  conteudo_html: '<p>Este texto é ilustrativo e não representa atendimento ou orientação individual.</p>',
  tipo: 'editor',
}));
const modalidades = [
  { id: 'exemplo-1', titulo: 'Escuta inicial', descricao: 'Uma conversa de acolhimento.', minutos: 30, preco: 'R$ 100,00', exibirPreco: true },
  { id: 'exemplo-2', titulo: 'Acompanhamento individual', descricao: 'Um encontro para conversar no seu ritmo.', minutos: 50, preco: 'R$ 150,00', exibirPreco: true },
];
const depoimentos = [
  { texto: 'Tive espaço para falar com calma.', nome: 'Depoimento ilustrativo', estrelas: 5 },
  { texto: 'Encontrei acolhimento durante o processo.', nome: 'Depoimento ilustrativo', estrelas: 5 },
];

module.exports = function previaVisual(req, res, next) {
  try {
    const entrada = req.method === 'POST' ? req.body : req.query;
    const pagina = entrada.pagina ?? 'inicio';
    if (!Object.hasOwn(paginas, pagina)) return res.sendStatus(404);
    const estado = central.ler();
    let valores = estado.rascunho?.configuracoes || estado.publicada;
    if (entrada.origem === 'publicada') valores = estado.publicada;
    else if (entrada.origem) valores = central.selecionar(estado, entrada.origem, entrada.id).configuracoes;
    if (req.method === 'POST' && entrada.json !== undefined) valores = central.importar(entrada.json).configuracoes;
    if (req.method === 'POST' && entrada.campos !== undefined) {
      if (entrada.revisao !== estado.revisao) throw new central.ErroVisual('Atualize a central antes de visualizar alterações desta aba.', 409);
      valores = central.validar({...valores, ...central.lerEdicao(entrada.campos)});
    }
    const fotos = dbFotos();
    const cfg = { ...conteudo, ...fotos, ...valores };
    const models = Object.fromEntries(Object.keys(presentation.models).map(chave => [chave, presentation.select(chave, cfg[chave])]));
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
    });
    res.append('Content-Security-Policy', "sandbox allow-same-origin allow-scripts; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src 'self' data:");
    res.render(paginas[pagina], {
      cfg, models, artigos, depoimentos, modalidades, titulo: cfg.site_subtitulo, previaVisual: pagina,
      cssVisual: renderTema(valores), atributosAparencia: (dados = cfg, grupos) => aparencia.atributos(dados, grupos),
      metodosPagamento: ['pix_manual'],
      numeroWhatsApp, operacaoAgendamento: '', diasDisponiveis: '[]', dataHoje: '2030-07-01', dataLimite: '',
      temaVersao: 'amostra', mensagemSucesso: [], mensagemErro: [], contatoSucesso: [], contatoErro: [],
      stats: { atendimentos_hoje: 3, atendimentos_semana: 15, atendimentos_mes: 56, atendimentos_ano: 301, total_horas: 250 },
      artigo: artigos.find(item => item.slug === entrada.artigo) || artigos[0], artigoDestaque: artigos[0],
      dadosEstruturados: {}, relacionados: [], seo: {}, tags: ['Bem-estar'], busca: '', tagSelecionada: '',
      totalPaginas: 1, paginaAtual: 1,
    }, (erro, html) => {
      if (erro) return next(erro);
      // Os templates e o conteúdo sintético são locais. Elimina destinos não
      // visuais antes de enviar o HTML, mesmo com JavaScript indisponível.
      const navega = (pagina, ancora = '') => {
        if (req.method === 'POST') return '#previa-visual';
        const parametros = new URLSearchParams({pagina});
        if (entrada.origem) {
          parametros.set('origem', entrada.origem);
          if (entrada.id) parametros.set('id', entrada.id);
        }
        return rota + '?' + parametros.toString().replaceAll('&', '&amp;') + ancora;
      };
      const saida = html.replace(/(<a\b[^>]*?\bhref=")([^"]*)"/g, (tag, prefixo, destino) => {
        if (destino.startsWith('#')) return tag;
        if (destino.startsWith('/#')) return prefixo + navega('inicio', destino.slice(1)) + '"';
        if (destino === '/') return prefixo + navega('inicio') + '"';
        if (destino === '/blog') return prefixo + navega('blog') + '"';
        if (destino.startsWith('/artigo/')) return prefixo + navega('artigo') + '"';
        return prefixo + '#previa-visual"';
      });
      res.send(saida);
    });
  } catch (err) {
    if (err instanceof central.ErroVisual) return res.status(err.status).type('text/plain').send(err.message);
    return next(err);
  }
};

function dbFotos() {
  return Object.fromEntries(db.prepare("SELECT chave,valor FROM configuracoes WHERE chave IN ('hero_foto','sobre_foto')").all()
    .filter(({valor}) => /^[a-z0-9_-]+\.(?:png|jpe?g|webp|gif)$/i.test(valor))
    .map(({chave, valor}) => [chave, valor]));
}
