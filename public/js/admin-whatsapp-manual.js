'use strict';

const dialog = document.querySelector('#wa-preview');
if (dialog) {
  const mensagem = dialog.querySelector('#wa-message');
  const abrir = dialog.querySelector('[data-wa-open]');
  const feedback = dialog.querySelector('[data-wa-feedback]');
  let destino;
  function atualizarLink() {
    destino.searchParams.set('text', mensagem.value);
    if (mensagem.value.trim()) abrir.href = destino.href;
    else abrir.removeAttribute('href');
  }
  for (const botao of document.querySelectorAll('[data-wa-preview]')) {
    botao.hidden = false;
    botao.addEventListener('click', () => {
      destino = new URL(botao.dataset.waLink);
      dialog.querySelector('[data-wa-recipient]').textContent = botao.dataset.waName + ' · +' + destino.pathname.slice(1);
      mensagem.value = destino.searchParams.get('text');
      feedback.textContent = '';
      atualizarLink();
      dialog.showModal();
    });
  }
  mensagem.addEventListener('input', atualizarLink);
  abrir.addEventListener('click', () => {
    if (abrir.hasAttribute('href')) feedback.textContent = 'Conversa aberta. Nenhum envio foi registrado.';
  });
  dialog.querySelector('[data-wa-copy]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(mensagem.value);
      feedback.textContent = 'Mensagem copiada.';
    } catch {
      mensagem.focus();
      mensagem.select();
      feedback.textContent = 'Não foi possível copiar automaticamente. Copie o texto selecionado.';
    }
  });
}

const modelos = document.querySelector('[data-wa-sample]');
if (modelos) {
  const amostra = JSON.parse(modelos.dataset.waSample);
  modelos.addEventListener('click', event => {
    const botao = event.target.closest('[data-wa-default], [data-wa-sample-preview]');
    if (!botao) return;
    const grupo = botao.closest('.form-grupo');
    const campo = grupo.querySelector('textarea');
    const saida = grupo.querySelector('output');
    if (botao.hasAttribute('data-wa-default')) {
      campo.value = botao.dataset.waDefault;
      saida.textContent = 'Padrão restaurado no formulário. Salve para aplicar.';
    } else {
      saida.textContent = campo.value.replace(/\{\{(\w+)\}\}/g, (tag, chave) =>
        Object.hasOwn(amostra, chave) ? amostra[chave] : 'Variável inválida: ' + chave);
    }
  });
}
