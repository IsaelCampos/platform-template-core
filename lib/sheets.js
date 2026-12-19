'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { formatarCriacao, dataCivil, duracaoAgendamento } = require('./horarios');
const { valorEmCentavos } = require('./payments');
const { ambienteComprovado, dadosSalvos } = require('./ambiente-pagamento');

const HEADERS = ['ID', 'Agendado em', 'Nome', 'E-mail', 'Telefone', 'Data da consulta', 'Horário',
  'Tipo de consulta', 'Valor da consulta', 'Status da consulta', null, null,
  'Status do pagamento', 'Duração', 'Valor recebido', 'Método de pagamento', 'Data do pagamento', 'Ambiente'];
const LEGADO = ['ID', 'Agendado em', 'Nome', 'E-mail', 'Telefone', 'Data da Consulta',
  'Horário', 'Tipo', 'Valor (R$)', 'Status', 'Observações', 'Comprovante'];
const VAZIOS = { 2: 'Nome (não exportado)', 3: 'E-mail (não exportado)', 4: 'Telefone (não exportado)',
  7: 'Tipo (não exportado)', 8: 'Valor (não exportado)', 10: 'Observações (não exportadas)', 11: 'Comprovante (não exportado)' };
const CAMPOS_PESSOAIS = ['nome', 'email', 'telefone'];
const STATUS_CONSULTA = { pendente: 'Pendente', confirmado: 'Confirmada', cancelado: 'Cancelada' };
const STATUS_PAGAMENTO = {
  manual_pending: 'Aguardando Pix', criando_checkout: 'Criando checkout', checkout_criado: 'Checkout criado',
  pending: 'Pendente', paid: 'Pago', approved: 'Aprovado', pago_reconciliar: 'A reconciliar', refunded: 'Reembolsado',
  reembolsado: 'Reembolsado', reembolsado_parcial: 'Reembolso parcial', expirado: 'Expirado',
  falha_checkout: 'Falha no checkout', pagamento_falhou: 'Pagamento recusado', indeterminado: 'Indeterminado',
  pagamento_pendente: 'Pendente', rejected: 'Recusado', cancelled: 'Cancelado', in_process: 'Em processamento',
};
const options = { timeout: 15_000, retry: false };

function colunaA1(indice) {
  let nome = '';
  for (let n = indice + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    nome = String.fromCharCode(65 + (n - 1) % 26) + nome;
  }
  return nome;
}

function configuracao(cfg) {
  const arquivo = process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    path.resolve(__dirname, '..', 'credentials', 'google-credentials.json');
  const spreadsheetId = process.env.GOOGLE_SHEET_ID?.trim();
  return {
    ativo: cfg.google_sheets_ativado === undefined ? !!spreadsheetId : cfg.google_sheets_ativado === '1',
    pessoais: CAMPOS_PESSOAIS.filter(campo => cfg['google_sheets_exportar_' + campo] === '1'),
    credencial: fs.existsSync(arquivo),
    destino: !!spreadsheetId,
    arquivo, spreadsheetId, titulo: process.env.GOOGLE_SHEET_NAME || 'Agendamentos',
  };
}

function cliente(arquivo) {
  const { google } = require('googleapis');
  const auth = new google.auth.GoogleAuth({
    keyFile: arquivo, scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  return google.sheets({ version: 'v4', auth });
}

async function sincronizar(config, id, agendamento, api = cliente(config.arquivo)) {
  const { spreadsheetId, titulo } = config;
  const aba = "'" + titulo.replaceAll("'", "''") + "'";
  const planilha = api.spreadsheets;
  const meta = await planilha.get({ spreadsheetId, fields: 'sheets(properties)' }, options);
  let propriedades = meta.data.sheets?.find(item => item.properties.title === titulo)?.properties;
  if (!propriedades) {
    if (!agendamento) return { ok: true };
    const criada = await planilha.batchUpdate({
      spreadsheetId, requestBody: { requests: [{ addSheet: { properties: { title: titulo } } }] },
    }, options);
    propriedades = criada.data.replies[0].addSheet.properties;
  }

  const resp = await planilha.values.get({ spreadsheetId, range: aba, valueRenderOption: 'FORMULA' }, options);
  const registros = resp.data.values || [];
  const cabecalho = registros[0] || [];
  const indices = HEADERS.map((nome, i) => cabecalho.reduce((achados, valor, coluna) => {
    if (typeof valor === 'string' && valor && [nome, LEGADO[i], VAZIOS[i]].includes(valor)) achados.push(coluna);
    return achados;
  }, []));
  const layoutNovo = indices.slice(13).filter(colunas => colunas.length).length;
  if (indices.some(colunas => colunas.length > 1) || (registros.length && !indices[0].length) ||
      (layoutNovo > 0 && layoutNovo < HEADERS.length - 13)) {
    return { ok: false, falha: 'cabecalho_incompativel' };
  }
  const linhas = [];
  for (let index = 1; index < registros.length; index++) {
    if (String(registros[index]?.[indices[0][0]]) === String(id)) linhas.push(index + 1);
  }
  if (!linhas.length && !agendamento) return { ok: true };
  let largura = registros.reduce((max, registro) => Math.max(max, registro.length), 0);
  const colunas = indices.map(([coluna], i) => {
    const opcional = CAMPOS_PESSOAIS[i - 2];
    const criar = agendamento && HEADERS[i] && (!opcional || config.pessoais?.includes(opcional));
    return coluna ?? (criar ? largura++ : null);
  });
  const linha = linhas[0] || Math.max(2, registros.length + 1);
  const { sheetId, gridProperties } = propriedades;
  const expansoes = [];
  if (linha > gridProperties.rowCount) {
    expansoes.push({ appendDimension: { sheetId, dimension: 'ROWS', length: linha - gridProperties.rowCount } });
  }
  if (gridProperties.columnCount < largura) {
    expansoes.push({ appendDimension: { sheetId, dimension: 'COLUMNS', length: largura - gridProperties.columnCount } });
  }
  if (expansoes.length) {
    await planilha.batchUpdate({
      spreadsheetId, requestBody: { requests: expansoes },
    }, options);
  }

  const valores = agendamento ? linhaAgendamento(id, agendamento, config) : Array(HEADERS.length).fill('');
  const dados = [];
  function escrever(coluna, n, valor) {
    dados.push({ range: aba + '!' + colunaA1(coluna) + n, values: [[valor]] });
  }
  colunas.forEach((coluna, i) => {
    if (coluna === null) return;
    if (agendamento && HEADERS[i] && cabecalho[coluna] !== HEADERS[i]) escrever(coluna, 1, HEADERS[i]);
    escrever(coluna, linha, valores[i]);
    for (const duplicata of linhas.slice(1)) escrever(coluna, duplicata, '');
  });
  await planilha.values.batchUpdate({
    spreadsheetId, requestBody: { valueInputOption: 'RAW', data: dados },
  }, options);
  if (agendamento && (typeof valores[8] === 'number' || typeof valores[14] === 'number')) {
    await planilha.batchUpdate({ spreadsheetId, requestBody: { requests: [8, 14].map(i => ({
      repeatCell: {
        range: { sheetId, startRowIndex: linha - 1, endRowIndex: linha, startColumnIndex: colunas[i], endColumnIndex: colunas[i] + 1 },
        cell: { userEnteredFormat: { numberFormat: { type: 'CURRENCY', pattern: '"R$" #,##0.00' } } },
        fields: 'userEnteredFormat.numberFormat',
      },
    })) } }, options);
  }
  return { ok: true };
}

function linhaAgendamento(id, agend, config) {
  const payload = dadosSalvos(agend);
  const valor = /\d/.test(String(agend.valor ?? '')) ? valorEmCentavos(agend.valor) / 100 : NaN;
  const pago = ['paid', 'approved'].includes(agend.payment_status);
  const reportado = payload?.total_paid_amount ?? payload?.transaction_amount;
  const recebido = reportado == null || reportado === '' ? valor : Number(reportado);
  const ambiente = ambienteComprovado(agend);
  return [
    String(id), formatarCriacao(agend.criado),
    ...CAMPOS_PESSOAIS.map(campo => config.pessoais?.includes(campo) ? agend[campo] || '' : ''),
    dataCivil(agend.data_consulta) ? agend.data_consulta.split('-').reverse().join('/') : '',
    /^(?:[01]\d|2[0-3]):[0-5]\d(?:$|:)/.test(agend.horario) ? agend.horario.slice(0, 5) : '',
    agend.tipo_atendimento_nome || agend.tipo_atendimento || '', Number.isFinite(valor) ? valor : '',
    STATUS_CONSULTA[agend.status] || '', '', '', STATUS_PAGAMENTO[agend.payment_status] || '',
    duracaoAgendamento(agend) ?? '', pago && Number.isFinite(recebido) ? recebido : '',
    { mercadopago: 'Mercado Pago', stripe: 'Stripe', pix_manual: 'Pix manual' }[agend.payment_provider] || '',
    pago ? formatarCriacao(payload?.date_approved ||
      (Number.isFinite(agend.payment_recebido_em) ? new Date(agend.payment_recebido_em).toISOString() : '')) : '',
    { teste: 'Teste', producao: 'Produção' }[ambiente] || 'Não identificado',
  ];
}

module.exports = { configuracao, sincronizar, CAMPOS_PESSOAIS };
