'use strict';

for (const secao of document.querySelectorAll('.aparencia-config')) {
  const estrutura = secao.querySelector('.aparencia-previa-estrutura');
  if (estrutura) {
    prepararEstrutura(secao, estrutura);
    continue;
  }
  const previa = secao.querySelector('.aparencia-previa');
  const campos = [...secao.querySelectorAll('[data-aparencia-campo]')];
  const atualizar = () => {
    let extras = false;
    for (const select of campos) {
      const campo = select.dataset.aparenciaCampo;
      previa.setAttribute('data-' + secao.id + '-' + campo, select.value);
      if (['primario', 'secundario', 'modelo'].includes(campo)) continue;
      extras ||= select.value !== select.dataset.aparenciaPadrao;
    }
    previa.toggleAttribute('data-' + secao.id + '-extras', extras);
  };
  secao.addEventListener('change', evento => {
    if (evento.target.matches('[data-aparencia-campo]')) atualizar();
    if (evento.target.id === 'cartoes-largura') previa.classList.toggle('aparencia-previa-mobile', evento.target.value === 'mobile');
  });
  atualizar();
}

function prepararEstrutura(secao, previa) {
  const grupo = secao.closest('.aparencia-grupo');
  const campos = [...secao.querySelectorAll('[data-aparencia-campo]')];
  const largura = secao.querySelector('[data-largura-previa]');
  const movimentoReduzido = matchMedia('(prefers-reduced-motion: reduce)');
  let quadro;
  let animacao;

  function atualizar(reproduzir = false) {
    const doc = quadro?.contentDocument;
    if (!doc?.body) return;
    let extras = false;
    for (const campo of campos) {
      const nome = campo.dataset.aparenciaCampo;
      const atributo = 'data-' + secao.id + '-' + nome;
      doc.body.setAttribute(atributo, campo.value);
      doc.documentElement.setAttribute(atributo, campo.value);
      extras ||= nome !== 'modelo' && campo.value !== campo.dataset.aparenciaPadrao;
    }
    doc.body.toggleAttribute('data-' + secao.id + '-extras', extras);
    quadro.classList.toggle('aparencia-previa-mobile', largura.value === 'mobile');
    const alvo = doc.querySelector('[data-amostra-movimento]');
    animacao?.cancel();
    const nivel = doc.body.dataset.animacoesNivel;
    if (!reproduzir || !alvo || nivel === 'desativadas' || movimentoReduzido.matches) return;
    const discreta = nivel === 'discretas';
    animacao = alvo.animate([
      { opacity: discreta ? .65 : 0, transform: 'translateY(' + (discreta ? 6 : 22) + 'px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], {duration: discreta ? {lenta: 500, normal: 320, rapida: 200}[doc.body.dataset.animacoesVelocidade] : 700, easing: 'ease-out'});
  }

  function carregarQuadro() {
    if (!grupo.open || quadro) return;
    quadro = previa.querySelector('template').content.firstElementChild.cloneNode(true);
    quadro.addEventListener('load', () => atualizar());
    previa.append(quadro);
  }
  grupo.addEventListener('toggle', carregarQuadro);
  carregarQuadro();
  secao.addEventListener('change', evento => atualizar(evento.target.matches('[data-aparencia-campo]')));
  previa.querySelector('[data-repetir-previa]')?.addEventListener('click', () => atualizar(true));
  movimentoReduzido.addEventListener('change', () => animacao?.cancel());

  const abrirAncora = () => {
    if (location.hash === '#' + secao.id) grupo.open = true;
  };
  window.addEventListener('hashchange', abrirAncora);
  abrirAncora();
}
