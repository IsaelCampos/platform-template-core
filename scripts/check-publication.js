'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error('Não foi possível ler os metadados Git.');
  return result.stdout.split('\0').map(name => name.trimStart()).filter(Boolean);
}

function category(name) {
  const parts = name.toLowerCase().split('/');
  const file = parts.at(-1);
  if (/\.(?:db3?|sqlite3?)(?:$|[.-])|-(?:wal|shm|journal)$/.test(file) ||
      (parts[0] === 'database' && !['database/db.js', 'database/init.js'].includes(name))) return 'SQLite ou auxiliar';
  if ((name !== '.env.example' && /^\.env(?:\.|$)/.test(file)) ||
      /\.(?:pem|key|p12|pfx|kdbx|credentials)$|^id_(?:rsa|ed25519)(?:$|\.)/.test(file) ||
      /(?:credentials|service.account).*\.json$/.test(file) ||
      parts.some(part => /^(credentials|secrets)$/.test(part))) return 'Ambiente ou credencial';
  if (/\.(?:seg01|bak|backup|dump|zip|tar|gz|7z|log)$|^\d{8}-\d{6}-.*\.json$|backup.*\.json$/.test(file) ||
      parts.includes('backups')) return 'Backup, arquivo compactado ou log';
  if (parts.some(part => /^(uploads|comprovantes|private|data)$/.test(part)) ||
      (parts[0] === 'artigos' && name !== 'artigos/exemplo-artigo.html')) return 'Armazenamento mutável';
  return null;
}

function filesystemFiles() {
  const root = process.cwd();
  const ignored = new Set(['.git', 'node_modules']);
  function visit(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      if (ignored.has(entry.name)) return [];
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) return visit(absolute);
      if (!entry.isFile()) return [];
      return [path.relative(root, absolute).replaceAll(path.sep, '/')];
    });
  }
  return visit(root);
}

function embeddedSecret(name) {
  const absolute = path.join(process.cwd(), ...name.split('/'));
  const stat = fs.statSync(absolute);
  if (stat.size > 2 * 1024 * 1024) return false;
  const text = fs.readFileSync(absolute, 'utf8');
  return /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+\b|\bAIza[0-9A-Za-z_-]{20,}\b|\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(text);
}

try {
  let scopes;
  try {
    scopes = {
      indice: git(['ls-files', '--cached', '-z']),
      preparados: git(['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z']),
      historico: git(['log', '--all', '--format=', '--name-only', '--no-renames', '-z']),
    };
  } catch {
    scopes = { exportacao: filesystemFiles() };
    console.log('Git não inicializado: verificando todos os arquivos da exportação.');
  }
  for (const [scope, paths] of Object.entries(scopes)) {
    const categories = new Map();
    let count = 0;
    for (const name of new Set(paths)) {
      const label = category(name);
      if (!label) continue;
      count++;
      categories.set(label, (categories.get(label) || 0) + 1);
    }
    console.log(scope + ': ' + count + ' caminho(s) potencialmente sensível(is).');
    for (const [label, total] of categories) console.log('  ' + label + ': ' + total);
    if (scope === 'exportacao') {
      const embedded = paths.filter(name => !category(name) && embeddedSecret(name));
      if (embedded.length) {
        console.log('  Segredo embutido: ' + embedded.length);
        count += embedded.length;
      }
    }
    if (count) process.exitCode = 1;
  }
} catch {
  console.error('Verificação de publicação incompleta.');
  process.exitCode = 2;
}
