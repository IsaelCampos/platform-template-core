'use strict';

const { createHmac } = require('node:crypto');
const session = require('express-session');
const db = require('../database/db');

class SQLiteSessions extends session.Store {
  constructor(maxAge) {
    super();
    this.maxAge = maxAge;
  }

  expira(sessao) {
    const cookie = Date.parse(sessao.cookie?.expires);
    const limite = (sessao.adminAuthenticatedAt ?? Date.now()) + this.maxAge;
    return Number.isFinite(cookie) ? Math.min(cookie, limite) : limite;
  }

  get(sid, cb) {
    this.operar(cb, () => {
      const linha = db.prepare('SELECT dados FROM sessoes WHERE sid=? AND expira>?').get(sid, Date.now());
      return linha ? JSON.parse(linha.dados) : null;
    });
  }

  set(sid, sessao, cb) {
    this.operar(cb, () => db.transacao(() => {
      const agora = Date.now();
      db.prepare('DELETE FROM sessoes WHERE expira<=?').run(agora);
      db.prepare('DELETE FROM sessoes_revogadas WHERE expira<=?').run(agora);
      db.prepare(`
        INSERT INTO sessoes(sid,dados,expira)
        SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM sessoes_revogadas WHERE sid=?)
        ON CONFLICT(sid) DO UPDATE SET dados=excluded.dados,expira=excluded.expira
      `).run(sid, JSON.stringify(sessao), this.expira(sessao), sid);
    }));
  }

  touch(sid, sessao, cb) {
    this.operar(cb, () => {
      db.prepare('UPDATE sessoes SET expira=? WHERE sid=? AND expira>?')
        .run(this.expira(sessao), sid, Date.now());
    });
  }

  destroy(sid, cb) {
    this.operar(cb, () => db.transacao(() => {
      db.prepare('INSERT OR REPLACE INTO sessoes_revogadas VALUES (?,?)').run(sid, Date.now() + this.maxAge);
      db.prepare('DELETE FROM sessoes WHERE sid=?').run(sid);
    }));
  }

  operar(callback = () => {}, fn) {
    let valor;
    try { valor = fn(); } catch (err) { return callback(err); }
    callback(null, valor);
  }
}

class SQLiteRateLimit {
  constructor(escopo) { this.escopo = escopo; }
  init(options) { this.windowMs = options.windowMs; }
  chave(key) {
    return createHmac('sha256', process.env.SESSION_SECRET).update(key).digest('hex');
  }
  increment(key) {
    const agora = Date.now();
    const linha = db.transacao(() => {
      db.prepare('DELETE FROM rate_limits WHERE escopo=? AND expira<=?').run(this.escopo, agora);
      return db.prepare(`
        INSERT INTO rate_limits VALUES (?,?,1,?)
        ON CONFLICT(escopo,chave) DO UPDATE SET total=total+1
        RETURNING total,expira
      `).get(this.escopo, this.chave(key), agora + this.windowMs);
    });
    return { totalHits: linha.total, resetTime: new Date(linha.expira) };
  }
  decrement(key) {
    db.prepare('UPDATE rate_limits SET total=MAX(0,total-1) WHERE escopo=? AND chave=?')
      .run(this.escopo, this.chave(key));
  }
  resetKey(key) {
    db.prepare('DELETE FROM rate_limits WHERE escopo=? AND chave=?').run(this.escopo, this.chave(key));
  }
}

module.exports = { SQLiteSessions, SQLiteRateLimit };
