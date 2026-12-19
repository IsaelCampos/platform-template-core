'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { hashSync } = require('bcryptjs');
const { fixture } = require('./r02a-fixture');

test('H06.2: appearance storage and native export/import', async () => {
  const originalKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
  process.env.CREDENTIALS_ENCRYPTION_KEY = '01'.repeat(32);
  const app = await fixture();
  let portable, legacyPayload, backupKey;
  try {
    app.db.prepare('INSERT INTO usuarios(usuario,senha) VALUES (?,?)').run('fixture', hashSync('fixture-password', 4));
    const start = await app.formSession('/admin/login');
    const login = await app.request('/admin/login', {
      method: 'POST', headers: { Cookie: start.cookie },
      body: new URLSearchParams({ usuario: 'fixture', senha: 'fixture-password', _csrf: start.token }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const admin = await app.formSession('/admin/configuracoes', cookie);
    assert.match(admin.html, /value="classic" checked/);
    assert.match(admin.html, /value="split" checked/);
    const central = app.load('lib/central-aparencia');
    const save = (articles, testimonials) => {
      const body = new FormData();
      body.set('_csrf', admin.token);
      body.set('revisao', central.ler().revisao);
      body.set('artigos_modelo', articles);
      body.set('depoimentos_modelo', testimonials);
      return app.request('/admin/configuracoes', { method: 'POST', headers: { Cookie: cookie }, body });
    };
    assert.equal((await save('invalid', 'focus')).status, 400);
    assert.equal((await save('gallery', 'focus')).status, 302);
    app.db.close();
    await app.db.init();
    assert.match((await app.formSession('/admin/configuracoes', cookie)).html, /value="gallery" checked/);
    assert.match((await app.formSession('/admin/configuracoes', cookie)).html, /value="focus" checked/);
    assert.equal((await app.request('/admin/configuracoes/visual', {method:'POST', headers:{Cookie:cookie},
      body:new URLSearchParams({_csrf:admin.token,revisao:central.ler().revisao,acao:'publicar',confirmar:'1'}),
    })).status,302);
    app.db.prepare("INSERT INTO artigos(titulo,slug,tipo) VALUES ('Prévia','previa','editor')").run();
    assert.match(await (await app.request('/?artigos_modelo=magazine', { headers: { Cookie: cookie } })).text(), /class="home-magazine"/);
    assert.match(await (await app.request('/?artigos_modelo=magazine')).text(), /class="carousel carousel--gallery"/);

    const backups = app.load('lib/backups');
    const { encrypt } = app.load('lib/secure-credentials');
    app.config('site_nome', 'Fixture restaurada');
    app.config('mercadopago_access_token_teste', encrypt('fixture-only'));
    app.config('mercadopago_ativo', '1');
    fs.writeFileSync(path.join(app.base, 'artigos', 'fixture.html'), '<article>Fixture</article>');
    app.db.prepare("INSERT INTO artigos(titulo,slug,arquivo) VALUES ('Fixture','fixture','fixture.html')").run();
    const visualNoBackup = central.ler();
    const { name } = backups.createBackup('fixture');
    const response = await app.request('/admin/backups/download/' + name, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    portable = await response.json();
    assert.equal(portable.format, 'blog-backup-v2');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(portable.backup, undefined);
    backupKey = process.env.BACKUP_ENCRYPTION_KEY;
    const key = Buffer.from(backupKey, 'hex');
    const decipher = require('node:crypto').createDecipheriv('aes-256-gcm', key, Buffer.from(portable.iv, 'base64'));
    decipher.setAAD(Buffer.from(portable.format));
    decipher.setAuthTag(Buffer.from(portable.tag, 'base64'));
    legacyPayload = JSON.parse(Buffer.concat([decipher.update(Buffer.from(portable.content, 'base64')), decipher.final()]));
    process.env.BACKUP_ENCRYPTION_KEY = require('node:crypto').randomBytes(32).toString('hex');
    try {
      assert.throws(() => backups.stageImport(Buffer.from(JSON.stringify(portable))), /chave incorreta/);
    } finally { process.env.BACKUP_ENCRYPTION_KEY = key.toString('hex'); }
    const encode = value => Buffer.from(JSON.stringify(value));
    const submit = (token, authenticated = true) => {
      const body = new FormData();
      if (token) body.set('_csrf', token);
      body.set('backup', new Blob([encode(portable)]), 'fixture.json');
      return app.request('/admin/backups/importar', { method: 'POST', headers: authenticated ? { Cookie: cookie } : {}, body });
    };
    assert.equal((await submit(null, false)).headers.get('location'), '/admin/login');
    assert.equal((await submit(null)).status, 403);
    assert.equal((await submit(admin.token)).headers.get('location'), '/admin/backups');
    const validated = await app.formSession('/admin/backups', cookie);
    const token = validated.html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
    assert.ok(token, validated.html.replace(/value="[a-f0-9]{64}"/g, 'value="[csrf]"'));
    const confirm = fields => app.request('/admin/backups/confirmar-importacao', {
      method: 'POST', headers: { Cookie: cookie }, body: new URLSearchParams({ _csrf: admin.token, token, ...fields }),
    });
    assert.equal((await confirm({})).status, 400);
    app.config('site_nome', 'Antes da restauração');
    central.executar({acao:'aplicar',origem:'preset',id:'minimalista',confirmar:'1',revisao:visualNoBackup.revisao},1);
    let restoreError;
    const restoreImport = backups.restoreImport;
    backups.restoreImport = (...args) => {
      try { return restoreImport(...args); }
      catch (err) { restoreError = err; throw err; }
    };
    const restored = await confirm({ confirmar: '1' });
    const location = restored.headers.get('location');
    const feedback = location === '/admin/backups'
      ? (await app.formSession(location, cookie)).html.match(/role="alert">([^<]+)/)?.[1] : '';
    assert.equal(location, '/admin/login', restoreError?.stack || feedback);
    assert.equal((await app.request('/admin/backups', { headers: { Cookie: cookie } })).headers.get('location'), '/admin/login');
    assert.equal(app.db.prepare("SELECT valor FROM configuracoes WHERE chave='site_nome'").get().valor, 'Fixture restaurada');
    assert.deepEqual(central.ler(), visualNoBackup);

    const legacy = structuredClone(legacyPayload);
    legacy.backup.files = legacy.backup.files.filter(f => f.path !== 'manifest.json');
    const corrupt = structuredClone(legacyPayload);
    corrupt.backup.files.find(f => f.path === 'database/blog.db').content = 'eA==';
    assert.throws(() => backups.stageImport(encode(corrupt)));
    assert.throws(() => backups.stageImport(encode({ ...portable, format: 'blog-backup-v999' })));
    const invalidPath = structuredClone(legacy);
    invalidPath.backup.files.push({ path: 'artigos/../fixture.html', encoding: 'base64', content: 'eA==' });
    assert.throws(() => backups.stageImport(encode(invalidPath)));
    const unknown = structuredClone(legacy);
    unknown.backup.files.push({ path: 'uploads/key.pem', encoding: 'base64', content: 'eA==' });
    assert.throws(() => backups.stageImport(encode(unknown)));
    assert.equal(backups.stageImport(encode(legacy)).hashes, false);
    assert.ok(backups.listBackups().some(row => row.label === 'pre-restore'));
  } finally {
    await app.close();
  }

  process.env.CREDENTIALS_ENCRYPTION_KEY = '02'.repeat(32);
  const target = await fixture();
  try {
    process.env.BACKUP_ENCRYPTION_KEY = backupKey;
    const backups = target.load('lib/backups');
    const buffer = Buffer.from(JSON.stringify(portable));
    const stage = backups.stageImport(buffer);
    assert.equal(stage.credentialsDisabled, true);
    assert.equal(backups.restoreImport(stage.token).credentialsDisabled, true);
    assert.equal(target.db.prepare("SELECT valor FROM configuracoes WHERE chave='mercadopago_ativo'").get().valor, '0');
    assert.equal(target.db.prepare("SELECT valor FROM configuracoes WHERE chave='mercadopago_access_token_teste'").get().valor, '');
    assert.equal(fs.readFileSync(path.join(target.base, 'artigos', 'fixture.html'), 'utf8'), '<article>Fixture</article>');
    assert.throws(() => backups.restoreImport(stage.token));

    const legacy = structuredClone(legacyPayload);
    legacy.backup.files = legacy.backup.files.filter(f => f.path !== 'manifest.json');
    const claim = backups.stageImport(Buffer.from(JSON.stringify(legacy)));
    const childCode = [
      "const path = require('node:path');",
      "const local = name => require(path.join(process.env.FIXTURE_BASE, name));",
      "Date.now = () => Date.parse('2030-01-07T13:00:00Z');",
      "local('database/db').init().then(() => {",
      "  try { local('lib/backups').restoreImport(process.env.IMPORT_TOKEN); console.log('restored'); }",
      "  catch (err) { if (!err.safeBackup && err.code !== 'ENOENT') throw err; console.log('already used'); }",
      "});",
    ].join('\n');
    const compete = () => promisify(execFile)(process.execPath, ['-e', childCode], {
      env: { ...process.env, FIXTURE_BASE: target.base, IMPORT_TOKEN: claim.token,
        NODE_PATH: path.resolve(process.env.R02B_DEPS || '.', 'node_modules') },
    });
    const outcomes = await Promise.all([compete(), compete()]);
    assert.deepEqual(outcomes.map(item => item.stdout.trim()).sort(), ['already used', 'restored']);

    target.config('site_nome', 'Não mudar');
    fs.writeFileSync(path.join(target.base, 'artigos', 'fixture.html'), '<article>Conflito</article>');
    legacy.backup.files.push({ path: 'uploads/comp_fixture.pdf', encoding: 'base64', content: Buffer.from('%PDF-1.7\n%%EOF').toString('base64') });
    const conflict = backups.stageImport(Buffer.from(JSON.stringify(legacy)));
    assert.throws(() => backups.restoreImport(conflict.token), /Conflito/);
    assert.equal(target.db.prepare("SELECT valor FROM configuracoes WHERE chave='site_nome'").get().valor, 'Não mudar');
    assert.equal(fs.existsSync(path.join(target.base, 'uploads', 'comp_fixture.pdf')), false);
    assert.throws(() => backups.restoreImport(conflict.token));

    fs.writeFileSync(path.join(target.base, 'artigos', 'fixture.html'), '<article>Fixture</article>');
    const add = target.db.prepare("INSERT INTO agendamentos(nome,email,telefone,data_consulta,horario,status) VALUES ('Teste','a@example.test','0','2030-01-08','10:00',?)");
    const paid = add.run('confirmado').lastInsertRowid;
    const earlier = backups.stageImport(buffer);
    assert.throws(() => backups.restoreImport(earlier.token), /pagamentos manuais/);
    assert.equal(target.db.prepare('SELECT status FROM agendamentos WHERE id=?').get(paid).status, 'confirmado');
    const pending = add.run('pendente').lastInsertRowid;
    const snapshot = backups.exportBackup(backups.createBackup('sem-repetir-efeitos').name);
    target.db.prepare('DELETE FROM agendamentos WHERE id=?').run(pending);
    const reimport = backups.stageImport(Buffer.from(JSON.stringify(snapshot)));
    backups.restoreImport(reimport.token);
    assert.equal(target.db.prepare('SELECT status FROM agendamentos WHERE id=?').get(pending).status, 'pendente');
    assert.equal(target.db.prepare('SELECT revisao=sincronizada AS quiet FROM sheets_efeitos WHERE agendamento_id=?').get(pending).quiet, 1);
    assert.equal(target.db.prepare('SELECT COUNT(*) AS n FROM financeiro_efeitos').get().n, 0);
  } finally {
    await target.close();
    if (originalKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = originalKey;
  }
});
