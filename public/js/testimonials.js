'use strict';

(() => {
  const semMovimento = document.body.dataset.animacoesNivel === 'desativadas';
  document.querySelectorAll('[data-testimonials]').forEach(root => {
    if (root.dataset.ready === 'true') return;
    root.dataset.ready = 'true';
    const slides = [...root.querySelectorAll('[data-testimonial-slide]')];
    const previous = root.querySelector('[data-testimonial-prev]');
    const next = root.querySelector('[data-testimonial-next]');
    const status = root.querySelector('[data-testimonial-status]');
    const progress = root.querySelector('[data-testimonial-progress]');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let active = 0;
    let busy = false;
    if (slides.length < 2) return;

    function update() {
      slides.forEach((slide, index) => {
        const selected = index === active;
        slide.toggleAttribute('data-active', selected);
        slide.setAttribute('aria-hidden', String(!selected));
        slide.toggleAttribute('inert', !selected);
      });
      previous.disabled = active === 0;
      next.disabled = active === slides.length - 1;
      status.textContent = `${active + 1} / ${slides.length}`;
      if (progress) progress.style.transform = `scaleX(${(active + 1) / slides.length})`;
    }

    function go(target) {
      if (busy || target < 0 || target >= slides.length || target === active) return;
      const oldSlide = slides[active];
      const newSlide = slides[target];
      active = target;
      busy = true;
      oldSlide.classList.add('is-exiting');
      newSlide.setAttribute('data-active', 'true');
      newSlide.removeAttribute('inert');
      newSlide.setAttribute('aria-hidden', 'false');
      update();
      if (semMovimento || reduced.matches || !window.gsap) {
        oldSlide.classList.remove('is-exiting');
        busy = false;
        return;
      }
      const stack = root.dataset.model === 'stack';
      window.gsap.timeline({ defaults: { ease: 'power2.out' }, onComplete: () => { busy = false; } })
        .to(oldSlide, { opacity: 0, y: -12, ...(stack && { scale: .93 }), duration: .22 })
        .fromTo(newSlide, { opacity: 0, y: 18, ...(stack && { scale: .96 }) }, { opacity: 1, y: 0, ...(stack && { scale: 1 }), duration: .42 }, '<')
        .from(newSlide.querySelectorAll('.depo-texto, .depo-nome'), { opacity: 0, y: 10, duration: .3, stagger: .06 }, '-=.22')
        .set(oldSlide, { clearProps: 'opacity,transform', onComplete: () => oldSlide.classList.remove('is-exiting') });
    }

    previous.addEventListener('click', () => go(active - 1));
    next.addEventListener('click', () => go(active + 1));
    root.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.key === 'ArrowLeft' ? active - 1 : event.key === 'ArrowRight' ? active + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? slides.length - 1 : null;
      if (target === null) return;
      event.preventDefault();
      go(target);
    });
    let startX = 0;
    let startY = 0;
    root.addEventListener('pointerdown', event => { startX = event.clientX; startY = event.clientY; }, { passive: true });
    root.addEventListener('pointerup', event => {
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) go(active + (dx < 0 ? 1 : -1));
    }, { passive: true });
    reduced.addEventListener('change', update);
    update();
  });

  const top = document.querySelector('[data-voltar-topo]');
  top?.addEventListener('click', () => window.scrollTo({ top: 0, behavior: semMovimento || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
})();
