'use strict';

const copiar = document.getElementById('pix-copiar');
const codigo = document.getElementById('pix-codigo');
const feedback = document.getElementById('pix-feedback');
copiar.hidden = false;
copiar.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(codigo.value);
    feedback.textContent = 'Código copiado';
  } catch {
    codigo.focus();
    codigo.select();
    feedback.textContent = 'Código selecionado. Copie pelo menu do dispositivo.';
  }
});
