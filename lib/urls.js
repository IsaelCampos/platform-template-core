'use strict';

function httpsUrl(valor) {
  if (typeof valor !== 'string' || !valor) return null;
  try {
    const url = new URL(valor);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch (_) { return null; }
}

function configurarLinksPublicos(cfg) {
  for (const campo of ['rs_instagram', 'rs_facebook', 'rs_linkedin']) {
    cfg[campo] = httpsUrl(cfg[campo])?.href || '';
  }
  return cfg;
}

module.exports = { httpsUrl, configurarLinksPublicos };
