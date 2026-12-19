'use strict';

const { randomUUID, createHash } = require('node:crypto');
const db = require('../database/db');
const { DURACAO_MIN } = require('./horarios');
const { valorEmCentavos } = require('./payments');

const prefixo = 'modalidade:';
const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function listar(cfg) {
  const registros = new Map(Object.entries(DURACAO_MIN).map(([id, minutos], ordem) => [id, {
    id, minutos, ordem, ativo: true, exibirPreco: false, descricao: 'Sessão de atendimento psicológico online.',
    titulo: cfg['tipo_' + id + '_nome'] || `Atendimento Online – ${minutos} minutos`,
    valor: cfg['pix_valor_' + id] || '',
  }]));
  for (const [chave, valor] of Object.entries(cfg)) {
    if (!chave.startsWith(prefixo)) continue;
    const id = chave.slice(prefixo.length);
    const item = JSON.parse(valor);
    if (item.excluido) registros.delete(id);
    else registros.set(id, { ...item, id });
  }
  return [...registros.values()].sort((a, b) => a.ordem - b.ordem || a.id.localeCompare(b.id));
}

function revisao(item) {
  return createHash('sha256').update(JSON.stringify([item.id, item.titulo, item.descricao, item.minutos, item.valor])).digest('hex');
}

function ativas(cfg) {
  return listar(cfg).filter(item => item.ativo && !item.arquivado).map(item => ({
    ...item, revisao: revisao(item), preco: valorEmCentavos(item.valor) > 0 ? moeda.format(valorEmCentavos(item.valor) / 100) : '',
  }));
}

function bloqueiosExclusao() {
  return new Set(db.prepare(`
    SELECT tipo_atendimento AS id FROM agendamentos
    UNION SELECT id FROM modalidades_historico
  `).all().map(item => item.id));
}

function temHistorico(id) {
  return db.prepare(`
    SELECT 1 FROM agendamentos WHERE tipo_atendimento=?
    UNION ALL SELECT 1 FROM modalidades_historico WHERE id=? LIMIT 1
  `).get(id, id);
}

// Chamado no mesmo BEGIN IMMEDIATE que lê as configurações e grava a ação.
function salvar(cfg, id, dados) {
  const atual = listar(cfg).find(item => item.id === id);
  if (id && !atual) return 'Modalidade não encontrada.';
  const gravar = item => db.prepare('INSERT OR REPLACE INTO configuracoes(chave,valor) VALUES (?,?)')
    .run(prefixo + item.id, JSON.stringify(item));
  if (dados.acao === 'excluir') {
    if (!atual || dados.confirmar !== '1') return 'Confirme a exclusão definitiva da modalidade.';
    if (temHistorico(id)) return 'Esta modalidade possui vínculos de agendamento ou histórico. Arquive-a para preservar os registros.';
    // Os IDs legados são gerados por padrão; o marcador oculta a opção sem reter seu conteúdo.
    if (Object.hasOwn(DURACAO_MIN, id)) gravar({ id, excluido: true });
    else db.prepare('DELETE FROM configuracoes WHERE chave=?').run(prefixo + id);
    return;
  }
  if (atual && dados.acao === 'arquivar') {
    gravar({ ...atual, ativo: false, arquivado: true });
    return;
  }
  if (atual && dados.acao === 'restaurar' && atual.arquivado) {
    gravar({ ...atual, ativo: false, arquivado: false });
    return;
  }
  if (atual && !atual.arquivado && ['ativar', 'desativar'].includes(dados.acao)) {
    gravar({ ...atual, ativo: dados.acao === 'ativar' });
    return;
  }
  if (dados.acao !== undefined) return 'Ação inválida para esta modalidade.';
  const titulo = typeof dados.titulo === 'string' ? dados.titulo.trim() : '';
  const descricao = typeof dados.descricao === 'string' ? dados.descricao.trim() : null;
  if (!titulo || titulo.length > 100 || !descricao || descricao.length > 500) {
    return 'Informe um título de até 100 caracteres e uma descrição de até 500.';
  }
  const minutos = Number(dados.minutos);
  // A agenda verifica conflitos no dia selecionado e nos dias adjacentes.
  if (typeof dados.minutos !== 'string' || !/^\d+$/.test(dados.minutos) || minutos < 1 || minutos > 1440) {
    return 'A duração deve ser um número inteiro de minutos, de 1 a 1440 (um dia).';
  }
  const ordem = Number(dados.ordem);
  if (typeof dados.ordem !== 'string' || !/^\d+$/.test(dados.ordem) || !Number.isSafeInteger(ordem)) {
    return 'Informe uma ordem de apresentação inteira e não negativa.';
  }
  const valor = typeof dados.valor === 'string' ? dados.valor.trim() : '';
  const centavos = valorEmCentavos(valor);
  const formatoBRL = /^(?:\d{1,12}(?:[,.]\d{1,2})?|\d{1,3}(?:\.\d{3}){1,3},\d{1,2})$/;
  if (!formatoBRL.test(valor) || !Number.isSafeInteger(centavos) || centavos <= 0) {
    return 'Informe um valor positivo em reais, por exemplo 150,00.';
  }
  gravar({ id: id || randomUUID(), titulo, descricao, minutos, ordem, valor: (centavos / 100).toFixed(2).replace('.', ','),
    ativo: dados.ativo === '1', arquivado: !!atual?.arquivado && dados.ativo !== '1', exibirPreco: dados.exibirPreco === '1' });
}

module.exports = { listar, ativas, salvar, bloqueiosExclusao };
