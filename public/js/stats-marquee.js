'use strict';

(() => {
  const section = document.querySelector('[data-stats-marquee]');
  if (!section) return;
  const track = section.querySelector('.stats-pub-grid');
  const strip = track.querySelector('.stats-pub-strip');
  const button = section.querySelector('.stats-pub-pause');
  const cards = [...strip.children];
  const mobile = matchMedia('(max-width: 768px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const gsap = window.gsap;
  const automatico = document.body.dataset.estatisticasMobile !== 'manual' &&
    document.body.dataset.animacoesNivel !== 'desativadas';
  let clips = [];
  let numbers = [];
  let loop;
  let position = 0;
  let width = 0;
  let counting;
  let counted = false;
  let visible = false;
  let paused = false;
  let hovered = false;
  let interacting = false;
  let pointerId = null;
  let idle;

  function stop() {
    if (!loop) return;
    loop.kill();
    loop = undefined;
    strip.style.transform = '';
    track.scrollLeft = position;
  }

  function count() {
    if (counted || counting) return;
    const progress = { value: 0 };
    counting = gsap.to(progress, {
      value: 1, duration: .8, ease: 'power2.out',
      onUpdate() {
        numbers.forEach(({ value, precision, visual, copy }) => {
          visual.textContent = copy.textContent = (value * progress.value).toFixed(precision);
        });
      },
      onComplete() {
        counted = true;
        numbers.forEach(({ original, visual, copy }) => { visual.textContent = copy.textContent = original; });
      },
    });
  }

  function sync() {
    const onscreen = clips.length && visible && !document.hidden;
    if (!onscreen) counting?.pause();
    else { count(); counting?.resume(); }
    const focused = track.contains(document.activeElement);
    if (!onscreen || paused || hovered || focused || interacting || pointerId !== null) {
      stop();
      return;
    }
    if (loop) return;
    const span = clips[0].getBoundingClientRect().left - cards[0].getBoundingClientRect().left;
    if (span <= track.clientWidth) return;
    const from = track.scrollLeft % span;
    track.scrollLeft = 0;
    const travel = { x: 0 };
    const render = () => {
      position = (from + travel.x) % span;
      // Do not quantize the fractional frame displacement through scrollLeft.
      strip.style.transform = `translate3d(${-position}px, 0, 0)`;
    };
    render();
    loop = gsap.to(travel, {
      x: span, duration: span / (document.body.dataset.animacoesNivel === 'discretas' ? 16 : 24), repeat: -1, ease: 'none',
      onUpdate: render,
    });
  }

  function waitForScroll() {
    interacting = true;
    sync();
    clearTimeout(idle);
    idle = setTimeout(() => { interacting = false; sync(); }, 220);
  }

  function setup() {
    track.tabIndex = mobile.matches ? 0 : -1;
    const animated = automatico && mobile.matches && !reduced.matches && gsap && 'IntersectionObserver' in window;
    if (animated && !clips.length) {
      clips = cards.map(card => {
        const clone = card.cloneNode(true);
        clone.setAttribute('aria-hidden', 'true');
        clone.inert = true;
        strip.append(clone);
        return clone;
      });
      numbers = cards.map((card, index) => {
        const node = card.querySelector('.stat-pub-num');
        const original = node.textContent;
        const real = document.createElement('span');
        real.className = 'stats-pub-readable';
        real.textContent = original;
        const visual = document.createElement('span');
        visual.setAttribute('aria-hidden', 'true');
        visual.textContent = original;
        const size = document.createElement('span');
        size.className = 'stats-pub-size';
        size.setAttribute('aria-hidden', 'true');
        size.textContent = original;
        node.replaceChildren(real, size, visual);
        const copy = visual.cloneNode(true);
        clips[index].querySelector('.stat-pub-num').replaceChildren(size.cloneNode(true), copy);
        return { node, original, value: Number(original), precision: original.split('.')[1]?.length || 0,
          visual, copy };
      });
      section.setAttribute('data-stats-running', '');
      button.hidden = false;
    } else if (!animated && clips.length) {
      stop();
      if (counting) {
        counting.kill();
        counting = undefined;
        counted = true;
      }
      clips.forEach(clone => clone.remove());
      numbers.forEach(({ node, original }) => { node.textContent = original; });
      clips = [];
      numbers = [];
      section.removeAttribute('data-stats-running');
      button.hidden = true;
    }
    sync();
  }

  button.addEventListener('click', () => {
    paused = !paused;
    button.setAttribute('aria-label', paused ? 'Retomar movimento' : 'Pausar movimento');
    button.toggleAttribute('data-paused', paused);
    sync();
  });
  track.addEventListener('focusin', sync);
  track.addEventListener('focusout', () => queueMicrotask(sync));
  track.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') { hovered = true; sync(); }
  });
  track.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') { hovered = false; sync(); }
  });
  track.addEventListener('pointerdown', event => { pointerId = event.pointerId; sync(); });
  const release = event => {
    if (event.pointerId !== pointerId) return;
    pointerId = null;
    waitForScroll();
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  track.addEventListener('wheel', event => {
    if (event.deltaX || event.shiftKey) waitForScroll();
  }, { passive: true });
  track.addEventListener('scroll', () => {
    if (interacting) waitForScroll();
  }, { passive: true });
  document.addEventListener('visibilitychange', sync);
  if ('IntersectionObserver' in window) new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(track);
  if ('ResizeObserver' in window) new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    stop();
    sync();
  }).observe(track);
  mobile.addEventListener('change', setup);
  reduced.addEventListener('change', setup);
  setup();
})();
