'use strict';

const fs = require('node:fs');
const path = require('node:path');

const publicDir = path.resolve(__dirname, '../public');
const production = () => process.env.NODE_ENV === 'production';

function outsidePublic(target) {
  for (const root of [publicDir, fs.existsSync(publicDir) ? fs.realpathSync(publicDir) : publicDir]) {
    const relative = path.relative(root, target);
    if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
      throw new Error('Armazenamento privado não pode ficar no diretório público.');
    }
  }
}

function check(target, directory) {
  outsidePublic(path.resolve(target));
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return;
  outsidePublic(fs.realpathSync(target));
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
    throw new Error('Armazenamento privado exige arquivos e diretórios regulares, sem links.');
  }
  if (production() && process.platform !== 'win32' &&
      ((stat.mode & 0o077) || stat.uid !== process.getuid())) {
    throw new Error('Armazenamento privado deve pertencer ao serviço e ser inacessível a grupo e outros.');
  }
}

function privateDirectory(dir) {
  outsidePublic(path.resolve(dir));
  let ancestor = path.resolve(dir);
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  outsidePublic(path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, dir)));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  check(dir, true);
}

function databaseFile(file) {
  privateDirectory(path.dirname(file));
  for (const suffix of ['', '-wal', '-shm', '-journal']) check(file + suffix, false);
  try { fs.closeSync(fs.openSync(file, 'wx', 0o600)); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
  check(file, false);
}

function regularFile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1;
}

function validatePublicTree(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Diretório público inválido.');
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) validatePublicTree(target);
    else if (!regularFile(target)) throw new Error('A árvore pública deve conter apenas arquivos estáticos sem links.');
  }
}

module.exports = { privateDirectory, databaseFile, regularFile, validatePublicTree };
