(() => {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const semMovimento = document.body.dataset.animacoesNivel === 'desativadas';

  document.querySelectorAll('[data-carousel]').forEach(carousel => {
    if (carousel.hasAttribute('data-ready')) return;
    carousel.setAttribute('data-ready', '');

    const track = carousel.querySelector('.carousel__track');
    const cards = Array.from(track.children);
    const previous = carousel.querySelector('[data-carousel-prev]');
    const next = carousel.querySelector('[data-carousel-next]');
    const status = carousel.querySelector('[data-carousel-status]');
    const testimonials = carousel.classList.contains('carousel--testimonials');
    const gsap = window.gsap;
    let stops = [];
    let destination = null;
    let tween;
    let fadedCard;

    function currentIndex() {
      const left = track.scrollLeft;
      return stops.reduce((nearest, stop, index) =>
        Math.abs(stop - left) < Math.abs(stops[nearest] - left) ? index : nearest, 0);
    }

    function update() {
      const index = destination ?? currentIndex();
      previous.setAttribute('aria-disabled', String(index === 0));
      next.setAttribute('aria-disabled', String(index >= stops.length - 1));
      const position = `${index + 1} / ${stops.length}`;
      if (status.textContent !== position && destination === null) status.textContent = position;
    }

    function cancel() {
      tween?.kill();
      if (fadedCard) gsap.set(fadedCard, { clearProps: 'opacity' });
      fadedCard = null;
      destination = null;
      track.classList.remove('is-moving');
    }

    function measure() {
      cancel();
      const capacity = Number(getComputedStyle(carousel).getPropertyValue('--carousel-visible'));
      const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
      const origin = cards[0].offsetLeft;
      stops = cards.slice(0, Math.max(1, cards.length - capacity + 1))
        .map(card => Math.min(maxScroll, card.offsetLeft - origin));
      carousel.toggleAttribute('data-overflow', maxScroll > 1);
      update();
    }

    function go(index) {
      if (index < 0 || index >= stops.length || index === (destination ?? currentIndex())) return;
      cancel();
      if (semMovimento || reducedMotion.matches || !gsap) {
        track.scrollLeft = stops[index];
        update();
        return;
      }

      const position = { left: track.scrollLeft };
      destination = index;
      track.classList.add('is-moving');
      update();
      tween = gsap.timeline({
        defaults: { duration: 0.36, ease: 'power2.out' },
        onComplete() {
          cancel();
          update();
        }
      }).to(position, {
        left: stops[index],
        onUpdate: () => { track.scrollLeft = position.left; }
      });
      if (testimonials) {
        fadedCard = cards[index];
        tween.fromTo(fadedCard, { opacity: 0.65 }, { opacity: 1 }, 0);
      }
    }

    const step = direction => go((destination ?? currentIndex()) + direction);
    previous.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    carousel.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || stops.length < 2) return;
      if (event.key === 'ArrowLeft') step(-1);
      else if (event.key === 'ArrowRight') step(1);
      else if (event.key === 'Home') go(0);
      else if (event.key === 'End') go(stops.length - 1);
      else return;
      event.preventDefault();
    });

    track.addEventListener('scroll', () => { if (destination === null) update(); }, { passive: true });
    track.addEventListener('pointerdown', cancel, { passive: true });
    track.addEventListener('wheel', event => { if (event.deltaX) cancel(); }, { passive: true });
    reducedMotion.addEventListener('change', measure);
    new ResizeObserver(measure).observe(track);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('pageshow', event => { if (event.persisted) measure(); });
    measure();
  });
})();
