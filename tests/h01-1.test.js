'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { spawnSync } = require('node:child_process');

test('H01.1: normaliza IPv4 mapeado e loopback IPv6 sem confiar no header diretamente', async () => {
  const { normalizarIp } = require('../middleware/rateLimiter');
  assert.equal(normalizarIp('::ffff:192.0.2.10'), '192.0.2.10');
  assert.equal(normalizarIp('::1'), '127.0.0.1');
  assert.equal(normalizarIp('2001:db8::10'), '2001:db8::10');
  assert.equal(normalizarIp(''), 'unknown');
});

test('H01.1: proxy explícito fornece req.ip; sem trust proxy X-Forwarded-For é ignorado', async () => {
  const app = express();
  app.set('trust proxy', ['127.0.0.1', '::1']);
  app.get('/trusted', (req, res) => res.json({ ip: req.ip, ips: req.ips }));
  const direct = express();
  direct.set('trust proxy', false);
  direct.get('/direct', (req, res) => res.json({ ip: req.ip, ips: req.ips }));
  const servers = await Promise.all([listen(app), listen(direct)]);
  try {
    const trusted = await fetch(`${servers[0].url}/trusted`, { headers: { 'X-Forwarded-For': '203.0.113.10' } }).then(r => r.json());
    assert.equal(trusted.ip, '203.0.113.10');
    const directResult = await fetch(`${servers[1].url}/direct`, { headers: { 'X-Forwarded-For': '198.51.100.20' } }).then(r => r.json());
    assert.match(directResult.ip, /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
    assert.notEqual(directResult.ip, '198.51.100.20');
  } finally {
    await Promise.all(servers.map(({ server }) => new Promise(resolve => server.close(resolve))));
  }
});

test('H01.1: limite de desenvolvimento é 30 por hora e a chave deriva de req.ip', () => {
  const rate = require('../middleware/rateLimiter');
  assert.equal(rate.agendamentoMax, 30);
  assert.equal(rate.agendamentoWindowMs, 60 * 60 * 1000);
  assert.notEqual(rate.chaveCliente({ ip: '203.0.113.10' }), rate.chaveCliente({ ip: '203.0.113.11' }));
  assert.equal(rate.chaveCliente({ ip: '::ffff:203.0.113.10' }), rate.chaveCliente({ ip: '203.0.113.10' }));
});

test('H01.1: limite de produção padrão é 5 por hora e valores inválidos não o desativam', () => {
  const child = spawnSync(process.execPath, ['-e', "const r=require('./middleware/rateLimiter');process.stdout.write(`${r.agendamentoMax}:${r.agendamentoWindowMs}`)"], {
    cwd: require('node:path').resolve(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', SESSION_SECRET: 'h01-1-sintetico-seguro-1234567890', RATE_LIMIT_AGENDAMENTO_MAX: '0' },
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '5:3600000');
});

function listen(app) {
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}
