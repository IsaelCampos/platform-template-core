'use strict';

const navbar = document.getElementById('navbar');
const toggle = document.getElementById('navToggle');
const menu = document.getElementById('navMobile');

function abrirMenu(aberto) {
  menu.classList.toggle('aberto', aberto);
  toggle.setAttribute('aria-expanded', String(aberto));
}

const atualizarCabecalho = () => navbar.classList.toggle('navbar-scroll', window.scrollY > 50);
window.addEventListener('scroll', atualizarCabecalho, { passive: true });
window.addEventListener('pageshow', atualizarCabecalho);
toggle.addEventListener('click', () => abrirMenu(toggle.getAttribute('aria-expanded') !== 'true'));
navbar.addEventListener('keydown', event => {
  if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
    abrirMenu(false);
    toggle.focus();
  }
});
menu.addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  abrirMenu(false);
  const destino = link.hash && document.getElementById(link.hash.slice(1));
  if (destino && link.pathname === location.pathname) {
    destino.tabIndex = -1;
    destino.focus({ preventScroll: true });
  }
});
matchMedia('(max-width: 768px)').addEventListener('change', event => { if (!event.matches && toggle.getAttribute('aria-expanded') === 'true') {
  const focoNoMenu = menu.contains(document.activeElement) || document.activeElement === toggle;
  abrirMenu(false);
  if (focoNoMenu) navbar.querySelector('.nav-logo').focus();
} });
