'use strict';

const express = require('express');
const db = require('../database/db');
const cloud = require('../lib/whatsapp-cloud');
const fila = require('../lib/whatsapp-fila');
const { apiLimiter } = require('../middleware/rateLimiter');

const router = express.Router();
router.get('/', apiLimiter, (req, res) => {
  const desafio = req.query['hub.challenge'];
  if (req.query['hub.mode'] !== 'subscribe' || typeof desafio !== 'string' || !/^\d{1,64}$/.test(desafio)) return res.sendStatus(403);
  const verificado = db.transacao(() => {
    const { verify_token, configurado } = cloud.carregar();
    if (!configurado || !cloud.igual(req.query['hub.verify_token'], verify_token)) return false;
    cloud.set('webhook', Date.now());
    return true;
  });
  if (!verificado) return res.sendStatus(403);
  res.type('text').send(desafio);
});
router.post('/', express.raw({ type: 'application/json', limit: '1mb', inflate: false }), (req, res) => {
  const cfg = cloud.carregar();
  if (!cloud.assinaturaValida(req.body, req.get('X-Hub-Signature-256'), cfg.app_secret)) {
    return apiLimiter(req, res, () => res.sendStatus(403));
  }
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); }
  catch { return res.sendStatus(400); }
  fila.receber(cfg, payload);
  res.sendStatus(200);
});

module.exports = router;
