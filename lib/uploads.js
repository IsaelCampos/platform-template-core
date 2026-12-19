'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const multer = require('multer');
const pastas = require('./storage-paths');

const MAX_BYTES = 5 * 1024 * 1024;
const signature = (buffer, hex) => buffer.subarray(0, hex.length / 2).toString('hex') === hex;
const imagens = {
  '.jpg': b => signature(b, 'ffd8ff') && b.subarray(-2).toString('hex') === 'ffd9',
  '.png': b => signature(b, '89504e470d0a1a0a') && b.subarray(-8).toString('hex') === '49454e44ae426082',
  '.gif': b => /^GIF8[79]a$/.test(b.toString('ascii', 0, 6)) && b.at(-1) === 0x3b,
  '.webp': b => b.length >= 20 && b.toString('ascii', 0, 4) === 'RIFF' &&
    b.toString('ascii', 8, 12) === 'WEBP' && b.readUInt32LE(4) === b.length - 8,
};

function upload(files = 1) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES, files, fields: 65, fieldSize: 1024 * 1024, parts: 68 },
  });
}

function preparar(file, tipo) {
  if (!file) return null;
  const ext = path.extname(file.originalname).toLowerCase().replace(/^\.jpeg$/, '.jpg');
  const b = file.buffer;
  const pdf = ext === '.pdf' && b.toString('ascii', 0, 5) === '%PDF-' && /%%EOF\s*$/.test(b.subarray(-1024).toString('latin1'));
  const html = ext === '.html' && !b.includes(0) && /^\s*(?:<!doctype\s+html\b|<html\b|<(?:article|section|div|h[1-6]|p)\b)/i.test(b.toString('utf8'));
  if (!(tipo === 'artigo' ? html : imagens[ext]?.(b) || (tipo === 'comprovante' && pdf))) {
    throw Object.assign(new Error('Formato de arquivo inválido.'), { status: 400 });
  }
  return { filename: `${tipo === 'foto' ? 'foto_' : tipo === 'comprovante' ? 'comp_' : 'artigo_'}${randomUUID()}${ext}`, buffer: b };
}

function gravar(file, dir) {
  const caminho = path.join(pastas[dir], file.filename);
  fs.writeFileSync(caminho, file.buffer, { flag: 'wx', mode: 0o600, flush: true });
  return caminho;
}

const fotoPublica = nome => typeof nome === 'string' && /^foto_[a-z0-9-]+\.(?:jpe?g|png|gif|webp)$/i.test(nome);
const comprovante = nome => typeof nome === 'string' && /^comp_[a-z0-9-]+\.(?:jpe?g|png|gif|webp|pdf)$/i.test(nome);
const artigoLocal = nome => typeof nome === 'string' && /^[a-z0-9][a-z0-9._-]*\.html$/i.test(nome);

module.exports = { upload, preparar, gravar, fotoPublica, comprovante, artigoLocal };
