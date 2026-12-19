'use strict';

const progress = document.getElementById('artigoProgresso');
if (progress) {
  let ticking = false;
  const atualizar = () => {
    const maximo = document.documentElement.scrollHeight - window.innerHeight;
    const valor = maximo > 0 ? Math.min(1, Math.max(0, window.scrollY / maximo)) : 0;
    progress.style.transform = `scaleX(${valor})`;
    ticking = false;
  };
  window.addEventListener('scroll', () => {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(atualizar);
    }
  }, { passive: true });
  atualizar();
}
