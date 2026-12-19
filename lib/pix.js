// lib/pix.js — Gerador de payload PIX (EMV) + QR Code
'use strict';
const QRCode = require('qrcode');

// ── CRC16-CCITT ───────────────────────────────────────────────────────────────
function crc16(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1;
  }
  return (crc & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
}

function campo(id, valor) {
  const v = String(valor);
  return `${id}${String(v.length).padStart(2,'0')}${v}`;
}

function limparTexto(str) {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9 ]/g,'').substring(0,25).trim();
}

function limparValor(valor) {
  return String(valor).replace(/[^\d,.]/g,'').replace(',','.').replace(/\.(?=.*\.)/g,'');
}

/**
 * Normaliza chave PIX para o formato correto do Banco Central.
 * Tipos aceitos:
 *   CPF:      000.000.000-00  → apenas dígitos (11 dígitos)
 *   CNPJ:     00.000.000/0000 → apenas dígitos (14 dígitos)
 *   Telefone: (11)99999-9999  → +5511999999999 (com +55 obrigatório)
 *   E-mail:   mantém como está
 *   Aleatória: UUID 32 hex   → mantém como está
 */
function normalizarChavePix(chave) {
  const s = String(chave).trim();

  // E-mail: contém @
  if (s.includes('@')) return s;

  // UUID aleatório: 32 hex chars (com ou sem hífens)
  if (/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(s)) return s;

  // Remove tudo que não é dígito para analisar
  const somenteDigitos = s.replace(/\D/g,'');

  // CPF: 11 dígitos onde o 3º dígito NÃO é 9 (celular tem 9)
  // Celular com DDD: DD9XXXXXXXX (9 no início do número)
  if (somenteDigitos.length === 11) {
    const terceiro = somenteDigitos[2];
    // Se o 3º dígito for 9, é celular (ex: 19 9 84257208)
    if (terceiro === '9') return '+55' + somenteDigitos;
    // Senão é CPF
    if (!s.startsWith('+')) return somenteDigitos;
  }

  // CNPJ: 14 dígitos
  if (somenteDigitos.length === 14) return somenteDigitos;

  // Telefone: 10 ou 11 dígitos (com ou sem DDD, com ou sem +55)
  // Padrão BC: +55DDNNNNNNNNN
  if (somenteDigitos.length >= 10 && somenteDigitos.length <= 13) {
    let num = somenteDigitos;
    // Remove 55 do início se já estiver lá (ex: 5511999999999)
    if (num.startsWith('55') && num.length > 11) num = num.slice(2);
    // Adiciona +55
    return `+55${num}`;
  }

  // Fallback: retorna como veio
  return s;
}

function gerarPayload({ chave, beneficiario, cidade, valor, txid = '***', descricao = '' }) {
  const chaveNorm = normalizarChavePix(chave);
  const nome  = limparTexto(beneficiario).substring(0, 25);
  const cid   = limparTexto(cidade).substring(0, 15);
  const val   = limparValor(valor);
  const tx    = txid === '***' ? '***' : (limparTexto(txid).substring(0,25) || '***');

  const gui  = campo('00', 'BR.GOV.BCB.PIX');
  const key  = campo('01', chaveNorm);
  const desc = descricao ? campo('02', limparTexto(descricao).substring(0,25)) : '';
  const mai  = campo('26', gui + key + desc);
  const adf  = campo('62', campo('05', tx));

  let payload =
    campo('00','01') +
    campo('01','12') +
    mai +
    campo('52','0000') +
    campo('53','986') +
    (val ? campo('54', val) : '') +
    campo('58','BR') +
    campo('59', nome) +
    campo('60', cid) +
    adf +
    '6304';

  return payload + crc16(payload);
}

async function gerarQRCode(opts) {
  const payload = gerarPayload(opts);
  const dataUrl = await QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M', margin: 2, width: 256,
    color: { dark: '#1E3A5F', light: '#FFFFFF' }
  });
  return { payload, qrcode: dataUrl };
}

module.exports = { gerarPayload, gerarQRCode, normalizarChavePix };
