'use strict';

function numeroWhatsApp(valor) {
  const texto = String(valor || '').trim();
  if (!/^\+?[\d().\s-]+$/.test(texto)) return '';
  const digitos = texto.replace(/\D/g, '');
  if (/^55[1-9]\d{9,10}$/.test(digitos)) return digitos;
  return /^[1-9]\d{9,10}$/.test(digitos) ? '55' + digitos : '';
}

module.exports = { numeroWhatsApp };
