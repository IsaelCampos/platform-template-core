'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { fixture } = require('./r02a-fixture');

function mockSheets() {
  const linhas = [
    ['ID', 'Agendado em', 'Nome', 'E-mail', 'Telefone', 'Data da Consulta', 'Horário', 'Tipo', 'Valor (R$)', 'Status', 'Observações', 'Comprovante', 'Status do pagamento', 'Nota manual'],
    ['1', '', 'nome legado'],
    ['1', '', 'duplicata legada'],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '=1+1'],
  ];
  const api = { spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: { title: 'Agendamentos', sheetId: 1, gridProperties: { rowCount: 100, columnCount: 26 } } }] } }),
    batchUpdate: async ({ requestBody }) => {
      for (const { repeatCell } of requestBody.requests) {
        assert.equal(repeatCell?.cell.userEnteredFormat.numberFormat.type, 'CURRENCY');
      }
    },
    values: {
      get: async () => ({ data: { values: linhas } }),
      batchUpdate: async ({ requestBody }) => {
        assert.equal(requestBody.valueInputOption, 'RAW');
        for (const item of requestBody.data) {
          const [, column, row] = /!([A-Z])(\d+)/.exec(item.range);
          linhas[row - 1] ||= [];
          linhas[row - 1][column.charCodeAt(0) - 65] = item.values[0][0];
        }
      },
    },
  } };
  return { api, linhas };
}

test('H03: Sheets atualiza por ID, minimiza dados e retenta sem duplicar após resposta perdida', async () => {
  const a = await fixture();
  try {
    const sheets = a.load('lib/sheets');
    const { sincronizar: sync } = require('../lib/sheets');
    const fila = a.load('lib/sheets-fila');
    const { api, linhas } = mockSheets();
    const config = { ativo: true, destino: true, credencial: true, titulo: 'Agendamentos', spreadsheetId: 'sintetico' };
    sheets.configuracao = () => config;
    const write = api.spreadsheets.values.batchUpdate;
    const erros = [];
    let perderResposta = true;
    api.spreadsheets.values.batchUpdate = async args => {
      await write(args);
      if (perderResposta) {
        perderResposta = false;
        throw Object.assign(new Error('segredo não pode ser persistido'), { status: 503 });
      }
    };
    sheets.sincronizar = async (cfg, id, agendamento) => {
      try { return await sync(cfg, id, agendamento, api); }
      catch (err) { erros.push(err.message); throw err; }
    };
    assert.equal((await a.book({ observacao: 'nota clínica sintética' })).status, 302);
    const id = a.rows()[0].id;
    a.db.prepare('UPDATE agendamentos SET criado=? WHERE id=?').run('2026-12-15 17:48:00', id);
    config.ativo = false;
    await fila.processar();
    assert.equal(linhas[1][2], 'nome legado');
    config.ativo = true;
    await fila.processar();
    assert.equal(a.db.prepare('SELECT falha FROM sheets_efeitos').get().falha, 'falha_temporaria');
    assert.deepEqual(erros, ['segredo não pode ser persistido']);
    assert.equal(linhas.filter(r => r[0] === String(id)).length, 1);
    assert.doesNotMatch(JSON.stringify(linhas), /nome legado|duplicata legada|pessoa@example|nota clínica/);
    a.db.prepare('UPDATE sheets_efeitos SET tentativa_apos=0').run();
    await fila.processar();
    assert.equal(a.db.prepare('SELECT revisao=sincronizada AS ok FROM sheets_efeitos').get().ok, 1);
    await a.load('lib/agendamentos').atualizarStatusAgendamento(id, 'confirmado');
    await fila.processar();
    assert.equal(linhas[1][9], 'Confirmada');
    assert.equal(linhas[1][7], 'Atendimento Online – 60 minutos');
    assert.equal(linhas[1][8], 150);
    assert.equal(linhas[1][14], 60);
    assert.equal(linhas[3][13], '=1+1');
    assert.match(linhas[1][1], /15\/12\/2026.*14:48/);
    assert.equal(linhas.filter(r => r[0] === String(id)).length, 1);

    // Primeiro registro sem linha anterior, com confirmação da escrita perdida.
    assert.equal((await a.book({ horario: '15:00' })).status, 302);
    const novo = a.rows()[1].id;
    perderResposta = true;
    await fila.processar();
    assert.equal(linhas.filter(r => r[0] === String(novo)).length, 1);
    assert.equal(fila.solicitarNovaTentativa(), 1);
    a.db.close();
    await a.db.init();
    await fila.processar();
    assert.equal(linhas.filter(r => r[0] === String(novo)).length, 1);
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM sheets_efeitos WHERE revisao<>sincronizada').get().n, 0);
    const excluir = a.load('lib/agendamentos').excluirAgendamento;
    const linhaNova = linhas.find(r => r[0] === String(novo));
    linhaNova[13] = 'nota preservada';
    assert.equal((await excluir(novo)).ok, true);
    a.db.close();
    await a.db.init();
    await fila.processar();
    assert.equal(linhas.filter(r => r[0] === String(novo)).length, 0);
    assert.equal(linhaNova[13], 'nota preservada');
    assert.equal(linhas[3][13], '=1+1');
    assert.equal(fila.reconstruir(), 1);
    await fila.processar();
    assert.equal(linhas.filter(r => r[0] === String(novo)).length, 0);

    sheets.sincronizar = async () => { throw Object.assign(new Error('quota'), { status: 429 }); };
    a.db.prepare("UPDATE agendamentos SET status='cancelado' WHERE id=?").run(id);
    for (let tentativa = 0; tentativa < fila.MAX_TENTATIVAS; tentativa++) {
      a.db.prepare('UPDATE sheets_efeitos SET tentativa_apos=0').run();
      await fila.processar();
    }
    a.db.prepare('UPDATE sheets_efeitos SET tentativa_apos=0').run();
    await fila.processar();
    assert.equal(a.db.prepare('SELECT tentativas FROM sheets_efeitos WHERE agendamento_id=?').get(id).tentativas, fila.MAX_TENTATIVAS);
  } finally { await a.close(); }
});

test('H03: processos distintos não sincronizam simultaneamente e revisões concorrentes são preservadas', async () => {
  const a = await fixture();
  const child = promisify(execFile);
  try {
    await a.book();
    await a.book({ horario: '15:00' });
    const id = a.rows()[0].id;
    const fila = a.load('lib/sheets-fila');
    const sheets = a.load('lib/sheets');
    sheets.configuracao = () => ({ ativo: true, credencial: true, destino: true });
    const revisoes = [];
    sheets.sincronizar = async (_cfg, rowId, row) => {
      revisoes.push([rowId, row.status]);
      if (revisoes.length === 1) {
        const script = [
          "const path=require('node:path');",
          "Date.now=()=>Date.parse('2030-01-07T13:00:00Z');",
          "const load=(p)=>require(path.join(process.cwd(),p));",
          "const db=load('database/db');",
          "db.init().then(async()=>{",
          "const sheets=load('lib/sheets');",
          "sheets.configuracao=()=>({ativo:true,credencial:true,destino:true});",
          "sheets.sincronizar=async()=>{throw new Error('duplo escritor');};",
          "db.prepare('UPDATE agendamentos SET status=? WHERE id=?').run('cancelado',1);",
          "await load('lib/sheets-fila').processar();",
          "if (db.prepare('SELECT 1 FROM sheets_efeitos WHERE falha IS NOT NULL').get()) process.exitCode=1;",
          "db.close();}).catch(()=>{process.exitCode=1});",
        ].join('\n');
        await child(process.execPath, ['-e', script], {
          cwd: a.base, env: { PATH: process.env.PATH, DATABASE_PATH: process.env.DATABASE_PATH, NODE_ENV: 'test' },
        });
        assert.equal(a.db.prepare('SELECT status FROM agendamentos WHERE id=?').get(id).status, 'cancelado');
      }
      return { ok: true };
    };
    await fila.processar();
    assert.deepEqual(revisoes, [[id, 'pendente'], [id, 'cancelado'], [a.rows()[1].id, 'pendente']]);
  } finally { await a.close(); }
});

test('H04: remoção do Sheets prevalece sobre um upsert em trânsito mesmo após reiniciar a fila', async t => {
  const a = await fixture();
  t.after(() => a.close());
  await a.book();
  const id = a.rows()[0].id;
  const sheets = a.load('lib/sheets');
  const fila = a.load('lib/sheets-fila');
  sheets.configuracao = () => ({ ativo: true, destino: true, credencial: true });
  const remotos = new Set();
  const operacoes = [];
  sheets.sincronizar = async (_cfg, chave, agendamento) => {
    operacoes.push(Boolean(agendamento));
    if (agendamento) {
      assert.equal((await a.load('lib/agendamentos').excluirAgendamento(id)).ok, true);
      remotos.add(chave);
      return { ok: true };
    }
    return { ok: false, temporaria: true, falha: 'falha_temporaria' };
  };
  await fila.processar();
  assert.deepEqual(operacoes, [true, false]);
  assert.equal(remotos.has(id), true);
  a.db.close();
  await a.db.init();
  assert.equal(fila.reconstruir(), 0);
  assert.equal(fila.solicitarNovaTentativa(), 1);
  sheets.sincronizar = async (_cfg, chave, agendamento) => {
    assert.equal(agendamento, undefined);
    remotos.delete(chave);
    return { ok: true };
  };
  await fila.processar();
  assert.equal(remotos.has(id), false);
  assert.equal(a.db.prepare('SELECT revisao=sincronizada AS ok FROM sheets_efeitos WHERE agendamento_id=?').get(id).ok, 1);
});

test('H03: comunicação segue transições válidas sem depender do calendário ou enviar de fato', async () => {
  const a = await fixture();
  try {
    await a.book({ telefone: '19999999999' });
    const id = a.rows()[0].id;
    const notices = a.load('lib/notificacoes');
    const agendamentos = a.load('lib/agendamentos');
    const eventos = () => a.db.prepare('SELECT evento FROM whatsapp_efeitos ORDER BY evento').all().map(w => w.evento);
    assert.deepEqual(eventos(), []);
    a.db.prepare("UPDATE agendamentos SET payment_provider='stripe' WHERE id=?").run(id);
    a.calendar.criarEventoPsicologo = async () => { throw new Error('calendar indisponível'); };
    const evento = {
      provider: 'stripe', corresponde: () => true, chave: 'webhook-fixture',
      externalId: 'fixture', payload: { id: 'fixture' }, moeda: 'brl', status: 'paid', pago: true, centavos: 15000,
    };
    await agendamentos.registrarPagamento(id, evento);
    await agendamentos.registrarPagamento(id, evento);
    assert.equal(a.rows()[0].payment_status, 'paid');
    assert.equal(a.rows()[0].status, 'confirmado');
    assert.deepEqual(eventos(), ['pagamento']);
    assert.equal(notices.gerarLink(a.rows()[0], 'pagamento', {}), null);
    const cfg = { notificacoes_whatsapp_ativado: '1' };
    const mensagem = new URL(notices.gerarLink(a.rows()[0], 'pagamento', cfg)).searchParams.get('text');
    const link = new URL(mensagem.match(/https:\/\/\S+/)[0]);
    assert.match(await (await a.request(link.pathname)).text(), /Consulta: confirmada\./);
    assert.equal((await a.request(link.pathname + '0')).status, 404);
    assert.equal((await a.request('/agenda/ics/' + link.pathname.split('/').pop())).status, 400);
    assert.doesNotMatch(mensagem, /150,00|pessoa@example|60min/);
    assert.equal(a.rows()[0].notificacao_confirmacao_enviada, 0);
    a.db.prepare("UPDATE agendamentos SET status='cancelado' WHERE id=?").run(id);
    assert.deepEqual(eventos(), ['cancelamento', 'pagamento']);
    assert.equal(notices.gerarLink(a.rows()[0], 'pagamento', cfg), null);
    assert.match(await (await a.request(link.pathname)).text(), /Consulta: cancelada\./);

    await a.book({ horario: '15:00', telefone: '19999999999' });
    const manual = a.rows()[1].id;
    a.db.prepare("UPDATE agendamentos SET status='confirmado', data_consulta='2030-01-07', horario='11:00' WHERE id=?").run(manual);
    notices.prepararLembretes({});
    assert.deepEqual(eventos(), ['cancelamento', 'confirmacao', 'pagamento']);
    notices.prepararLembretes(cfg);
    notices.prepararLembretes(cfg);
    assert.deepEqual(eventos(), ['cancelamento', 'confirmacao', 'lembrete', 'pagamento']);
  } finally { await a.close(); }
});

test('H03: painel exige autenticação, CSRF e origem; mantém token legado mascarado e limite de tentativas', async () => {
  const a = await fixture();
  const chaveOriginal = process.env.CREDENTIALS_ENCRYPTION_KEY;
  process.env.CREDENTIALS_ENCRYPTION_KEY = 'ab'.repeat(32);
  try {
    const segredo = 'somente-token-sintetico';
    const { encrypt } = a.load('lib/secure-credentials');
    a.config('notificacoes_whatsapp_webhook_token', encrypt(segredo));
    const bcrypt = require('bcryptjs');
    a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('h03', bcrypt.hashSync('senha-fixture', 4));
    const post = (url, cookie, body, origin = a.url) => a.request(url, {
      method: 'POST', headers: { Cookie: cookie || '', Origin: origin }, body: new URLSearchParams(body),
    });
    const retry = '/admin/notificacoes/sheets/tentar';
    assert.equal((await post(retry, '', {})).headers.get('location'), '/admin/login');
    const login = await a.formSession('/admin/login');
    const autenticado = await post('/admin/login', login.cookie, { usuario: 'h03', senha: 'senha-fixture', _csrf: login.token });
    const sessao = await a.formSession('/admin/configuracoes', autenticado.headers.get('set-cookie').split(';')[0]);
    assert.match(sessao.html, /Webhook legado \(não utilizado\):[^<]+token preservado/);
    assert.doesNotMatch(sessao.html, new RegExp(segredo));
    assert.match((await a.formSession('/admin/notificacoes', sessao.cookie)).html, /Não há envio automático/);
    assert.equal((await post('/admin/configuracoes', sessao.cookie, {
      _csrf: sessao.token, _aba: '8', google_sheets_ativado: '0',
    })).status, 302);
    assert.equal(a.db.prepare("SELECT valor FROM configuracoes WHERE chave='google_sheets_ativado'").get().valor, '0');
    assert.match(a.db.prepare("SELECT valor FROM configuracoes WHERE chave='notificacoes_whatsapp_webhook_token'").get().valor, /^enc:v1:/);
    assert.equal((await post(retry, sessao.cookie, {})).status, 403);
    assert.equal((await post(retry, sessao.cookie, { _csrf: sessao.token }, 'https://outro.example.test')).status, 403);
    for (let i = 0; i < 5; i++) assert.equal((await post(retry, sessao.cookie, { _csrf: sessao.token })).status, 302);
    assert.equal((await post(retry, sessao.cookie, { _csrf: sessao.token })).status, 429);
  } finally {
    if (chaveOriginal === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = chaveOriginal;
    await a.close();
  }
});
