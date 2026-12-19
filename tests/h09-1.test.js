'use strict';
const assert = require('node:assert/strict');
const { fixture } = require('./r02a-fixture');
const { chromium } = require('playwright-core');
const { hashSync } = require('bcryptjs');

require('node:test')('H09.1: mensagens manuais em Agendamentos', async t => {
  const a = await fixture();
  t.after(() => a.close());
  a.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('fixture', hashSync('senha-fixture', 4));
  a.config('notificacoes_whatsapp_ativado', '1');
  const modelo = 'Olá & {{nome}}! {{data}} às {{horario}} · {{modalidade}} + {{valor}}';
  a.config('notificacoes_whatsapp_template_pagamento', modelo);
  a.db.exec(`INSERT INTO agendamentos(id,nome,email,telefone,data_consulta,horario,tipo_atendimento,tipo_atendimento_nome,status,valor,payment_status)
    VALUES (1,'Ana Silva','ana@example.test','(11) 98765-4321','2035-01-15','14:00','50min','Online','confirmado','150,00','paid'),
    (2,'João Souza','joao@example.test','123','2035-01-16','15:00','50min','Online','pendente','150,00','pending');
    INSERT INTO wa_consentimento(id,aceito,origem) VALUES(1,1,'fixture'),(2,1,'fixture')`);
  const rota = '/admin/agendamentos/1/whatsapp/';
  assert.equal((await a.request(rota+'pagamento',{method:'POST'})).headers.get('location'),'/admin/login');
  const browser = await chromium.launch({executablePath:process.env.R02A_CHROMIUM, channel:process.env.R02A_CHROMIUM ? undefined : 'msedge',args:['--disable-background-networking']});
  t.after(() => browser.close());
  const context = await browser.newContext();
  const links = [];
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(a.url+'/')) return route.continue();
    if (url.startsWith('https://wa.me/')) {
      links.push(new URL(url));
      return route.fulfill({body:'Simulado'});
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(a.url+'/admin/login');
  await page.fill('[name=usuario]','fixture');
  await page.fill('[name=senha]','senha-fixture');
  await page.click('button[type=submit]');
  await page.waitForURL('**/admin/dashboard');
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:900});
    const response = await page.goto(a.url+'/admin/agendamentos');
    assert.equal(response.status(),200);
    assert.equal(await page.locator('.wa-tel').count(),1);
    const tel = page.locator('.wa-tel');
    const menu = page.locator('#wa-1');
    await tel.evaluate(el => el.scrollIntoView({block:'center',inline:'nearest'}));
    await tel.press('Enter');
    await menu.waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await menu.locator('button:focus').count(),1);
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    await tel.click();
    await menu.waitFor(); await page.waitForTimeout(150);
    await page.mouse.click(5,5);
    await menu.waitFor({state:'hidden'});
    await tel.click();
    await page.waitForTimeout(250);
    assert.equal(await menu.locator('button').count(),7);
    assert.equal(await menu.locator('button:enabled').count(),3);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const box = await menu.boundingBox();
    assert(box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<=900);
    if(process.env.H09_CAPTURAS) await page.screenshot({path:process.env.H09_CAPTURAS+'/'+width+'.png'});
    const popup = context.waitForEvent('page',{timeout:5000});
    await menu.locator('button[formaction$="/pagamento"]').click();
    const aba = await popup;
    await aba.waitForURL('https://wa.me/**',{timeout:5000});
    await aba.close();
    const link = links.at(-1);
    assert.equal(link.pathname,'/5511987654321');
    assert.match(link.searchParams.get('text'),/^Olá & Ana! 15\/01\/2035 às 14:00 · Online \+ R\$\s150,00/);
    assert.equal(a.db.prepare('SELECT registrado FROM whatsapp_efeitos WHERE evento=?').get('pagamento').registrado,0);
  }
  const token = await page.locator('#wa-1 input').inputValue();
  assert.equal((await context.request.post(a.url+rota+'pagamento',{form:{}})).status(),403);
  const registro = await context.request.post(a.url+'/admin/notificacoes/whatsapp/registrar',
    {form:{_csrf:token,id:1,evento:'pagamento'},maxRedirects:0});
  assert.equal(registro.status(),302);
  assert(a.db.prepare("SELECT registrado FROM whatsapp_efeitos WHERE evento='pagamento'").get().registrado>0);
  const post = async (evento, path=rota) => (await context.request.post(a.url+path+evento,{form:{_csrf:token},maxRedirects:0})).status();
  assert.equal(await post('recebido','/admin/agendamentos/2/whatsapp/'),409);
  assert.equal(await post('pagamento'),409);
  assert.equal(await post('confirmacao'),200);
  assert.equal(await post('lembrete'),200);
  assert.equal(await post('reagendamento'),409);
  a.db.exec("INSERT INTO agendamento_historico(agendamento_id,tipo,data_nova,horario_novo) VALUES(1,'reagendamento','2035-01-15','14:00')");
  assert.equal(await post('reagendamento'),200);
  a.db.exec("UPDATE agendamentos SET data_consulta='2000-01-01' WHERE id=1");
  assert.equal(await post('lembrete'),409);
  a.db.exec("UPDATE agendamentos SET status='pendente',payment_status='pending' WHERE id=1");
  assert.equal(await post('pagamento'),409);
  assert.equal(await post('pendente'),200);
  assert.equal(await post('recebido'),200);
  a.db.exec("UPDATE agendamentos SET status='cancelado' WHERE id=1");
  assert.equal(await post('cancelamento'),200);
  a.db.exec('UPDATE wa_consentimento SET revogado=1 WHERE id=1');
  assert.equal(await post('cancelamento'),409);
  assert.equal(a.load('lib/notificacoes').configuracao().notificacoes_whatsapp_template_pagamento,modelo);
  assert.equal(a.db.prepare('SELECT count(*) n FROM wa_fila').get().n,0);
});
