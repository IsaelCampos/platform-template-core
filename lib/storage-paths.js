'use strict';

const path = require('node:path');
const configurado = process.env.BLOG_DATA_DIR;
if (process.env.NODE_ENV === 'production' && !configurado) throw new Error('BLOG_DATA_DIR obrigatório em produção.');
if (configurado && !path.isAbsolute(configurado)) throw new Error('BLOG_DATA_DIR deve ser absoluto.');
const raiz = configurado || path.join(__dirname, '..');

module.exports = Object.freeze(Object.fromEntries(
  ['uploads', 'artigos', 'backups'].map(pasta => [pasta, path.join(raiz, pasta)])
));
