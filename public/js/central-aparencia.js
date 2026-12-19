'use strict';

(() => {
  const central = document.querySelector('[data-visual-base]');
  if (!central) return;
  const frame = central.querySelector('[data-visual-frame]');
  const janela = frame.parentElement;
  const tamanho = central.querySelector('[data-visual-tamanho]');
  const pagina = central.querySelector('[data-visual-pagina]');
  const integral = central.querySelector('[data-visual-integral]');
  const base = central.dataset.visualBase;
  if (matchMedia('(max-width:750px)').matches) tamanho.value = '390';
  let amostra;
  let temporizador;

  function redimensionar() {
    const largura = Number(tamanho.value);
    const escala = Math.min(1, janela.clientWidth / largura);
    frame.width = largura;
    frame.style.transform = 'scale(' + escala + ')';
    janela.style.height = Math.max(1, 800 * escala) + 'px';
  }

  function camposEmEdicao() {
    const dados = {};
    for (const form of document.querySelectorAll('form[id^="configuracoes-"][data-visual-grupo]')) {
      for (const [campo, valor] of new FormData(form)) {
        if (!['_csrf', 'revisao'].includes(campo)) dados[campo] = valor;
      }
    }
    return dados;
  }

  function visualizar(incluirEdicao = false, integralNova = false) {
    const destino = new URL(base + '/previa', location.origin);
    destino.searchParams.set('pagina', pagina.value);
    if (amostra) {
      destino.searchParams.set('origem', amostra.searchParams.get('origem'));
      destino.searchParams.set('id', amostra.searchParams.get('id'));
    }
    integral.href = destino.href;
    if (!incluirEdicao || amostra) {
      frame.src = destino.href;
      return;
    }
    const dados = camposEmEdicao();
    const post = document.createElement('form');
    post.action = destino.href;
    post.method = 'post';
    post.target = integralNova ? '_blank' : frame.name;
    if (integralNova) post.rel = 'noopener';
    for (const [name, value] of Object.entries({
      _csrf: central.dataset.visualCsrf, revisao: central.dataset.visualRevisao,
      pagina: pagina.value, campos: JSON.stringify(dados),
    })) {
      const campo = document.createElement('input');
      Object.assign(campo, { type: 'hidden', name, value });
      post.append(campo);
    }
    document.body.append(post);
    post.submit();
    post.remove();
  }

  function abrirAncora() {
    const elemento = document.getElementById(location.hash.slice(1));
    if (!elemento || !central.contains(elemento)) return;
    const detalhes = elemento.closest('details');
    if (detalhes) detalhes.open = true;
    if (!central.hidden) elemento.scrollIntoView({block:'start'});
  }

  function iniciar() {
    if (central.hidden) return;
    if (!frame.src || frame.src === 'about:blank') visualizar();
    redimensionar();
  }
  document.querySelector('[data-settings-tab="7"]')?.addEventListener('click', () => {
    queueMicrotask(() => {
      iniciar();
      abrirAncora();
    });
  });
  window.addEventListener('hashchange', abrirAncora);
  new ResizeObserver(redimensionar).observe(janela);
  integral.addEventListener('click', evento => {
    if (amostra || evento.ctrlKey || evento.metaKey || evento.shiftKey) return;
    evento.preventDefault();
    visualizar(true, true);
  });
  tamanho.addEventListener('change', redimensionar);
  pagina.addEventListener('change', () => visualizar(!amostra));
  central.querySelector('[data-visual-recarregar]').addEventListener('click', () => {
    amostra = null;
    visualizar(true);
  });
  central.addEventListener('click', evento => {
    const link = evento.target.closest('[data-visual-amostra]');
    if (!link || evento.ctrlKey || evento.metaKey || evento.shiftKey) return;
    evento.preventDefault();
    amostra = new URL(link.href);
    visualizar();
    janela.scrollIntoView({block:'nearest'});
  });
  central.addEventListener('change', evento => {
    if (!evento.target.form?.hasAttribute('data-visual-grupo') && !evento.target.matches('[data-cor],[data-paleta]')) return;
    amostra = null;
    clearTimeout(temporizador);
    temporizador = setTimeout(() => visualizar(true), 650);
  });
  central.querySelector('[data-visual-import-preview]')?.addEventListener('submit', () => janela.scrollIntoView({block:'nearest'}));
  central.querySelector('[data-visual-arquivo]')?.addEventListener('change', async evento => {
    const arquivo = evento.target.files[0];
    const erro = central.querySelector('[data-visual-arquivo-erro]');
    if (!arquivo) return;
    if (arquivo.size > 16384) {
      erro.textContent = 'O arquivo ultrapassa 16 KiB.';
      return;
    }
    try {
      evento.target.form.elements.json.value = await arquivo.text();
      erro.textContent = 'Arquivo carregado; revise antes de importar.';
    } catch {
      erro.textContent = 'Não foi possível ler o arquivo.';
    }
  });
  const salvarTudo = central.querySelector('[data-visual-salvar-tudo]');
  salvarTudo.hidden = false;
  salvarTudo.addEventListener('submit', () => {
    salvarTudo.elements.campos.value = JSON.stringify(camposEmEdicao());
  });

  // Conserva apenas controles visuais desta aba quando o servidor devolve erro.
  const chaveLocal = 'central-aparencia-entrada';
  document.addEventListener('submit', evento => {
    if (!central.contains(evento.target) && !evento.target.matches('[data-visual-grupo]')) return;
    try { sessionStorage.setItem(chaveLocal, JSON.stringify(camposEmEdicao())); } catch { /* armazenamento indisponível */ }
  });
  try {
    const gravado = sessionStorage.getItem(chaveLocal);
    sessionStorage.removeItem(chaveLocal);
    if (gravado && document.querySelector('main > .alerta-erro')) {
      const campos = JSON.parse(gravado);
      for (const controle of central.querySelectorAll('[name][form^="configuracoes-"]')) {
        const valor = campos[controle.name];
        if (typeof valor !== 'string') continue;
        if (controle.type === 'radio') controle.checked = controle.value === valor;
        else if (controle.value !== valor) {
          controle.value = valor;
          controle.dispatchEvent(new Event('change', {bubbles:true}));
        }
      }
    }
  } catch { /* os controles renderizados continuam disponíveis */ }
  iniciar();
  abrirAncora();
})();
