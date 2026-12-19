'use strict';

/* R09: motion é uma camada opcional. O conteúdo não depende dela para existir. */
(() => {
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const nivel = document.body.dataset.animacoesNivel;
let desmontar;

function initMotion() {
  if (reduced.matches || nivel === 'desativadas' || !window.gsap) return;
  if (document.documentElement.dataset.motionInitialized === 'true') return;
  document.documentElement.dataset.motionInitialized = 'true';

  const gsap = window.gsap;
  const ScrollTrigger = window.ScrollTrigger;
  const SplitText = window.SplitText;
  if (ScrollTrigger) gsap.registerPlugin(ScrollTrigger);
  if (SplitText) gsap.registerPlugin(SplitText);

  const cleanup = [];
  const ctx = gsap.context(() => {
    if (nivel === 'discretas') {
      if (!ScrollTrigger) return;
      const duration = { lenta: .5, normal: .32, rapida: .2 }[document.body.dataset.animacoesVelocidade] ?? .32;
      // O Hero fica integralmente visível na primeira pintura.
      gsap.utils.toArray('.secao-sobre, .secao-stats, #contato, .footer').forEach(section => {
        gsap.from(section, {
          opacity: .65, y: 6, duration, ease: 'power2.out',
          scrollTrigger: { trigger: section, start: 'top 90%', once: true },
        });
      });
      return;
    }
    const hero = document.querySelector('.hero');
    if (hero) {
      const title = hero.querySelector('.hero-titulo');
      const desc = hero.querySelector('.hero-desc');
      const actions = hero.querySelector('.hero-acoes');
      const artwork = hero.querySelector('.hero-imagem');
      const mobile = window.matchMedia('(max-width: 767px)').matches;
      const intro = [desc, mobile ? null : actions].filter(Boolean);
      const timeline = gsap.timeline({ defaults: { ease: 'power2.out' } });
      if (title && SplitText) {
        SplitText.create(title, {
          type: 'lines', mask: 'lines', autoSplit: true, aria: 'auto',
          onSplit: split => gsap.from(split.lines, { opacity: 0, yPercent: 30, duration: .7, stagger: .08, ease: 'power3.out' }),
        });
      } else if (title) {
        timeline.from(title, { opacity: 0, y: 18, duration: .7 }, .08);
      }
      if (intro.length) timeline.from(intro, { opacity: 0, y: 14, duration: .5, stagger: .08 }, .28);
      if (artwork) timeline.from(artwork, { opacity: 0, ...(mobile ? { y: 8 } : { x: 18 }), duration: .85 }, .1);
    }

    if (ScrollTrigger) {
      const sectionTargets = ['.hero-aba', '.secao-sobre', '.secao-estatisticas', '.secao-depoimentos', '.secao-contato', '.footer'];
      sectionTargets.flatMap(selector => Array.from(document.querySelectorAll(selector))).forEach(section => {
        gsap.from(section, {
          opacity: 0, y: 22, duration: .7, ease: 'power2.out',
          scrollTrigger: { trigger: section, start: 'top 86%', once: true },
        });
      });

      document.querySelectorAll('.depo-editorial').forEach(editorial => {
        gsap.from(editorial.querySelectorAll('.depo-editorial__intro > *, .depo-editorial__viewport'), {
          opacity: 0, y: 16, duration: .55, stagger: .08, ease: 'power2.out',
          scrollTrigger: { trigger: editorial, start: 'top 84%', once: true },
        });
      });
      document.querySelectorAll('.footer').forEach(footer => {
        const introTitle = footer.querySelector('.footer-intro h2');
        const columns = footer.querySelectorAll('.footer-grid .footer-col');
        if (introTitle) gsap.from(introTitle, { opacity: 0, y: 22, duration: .7, ease: 'power3.out', scrollTrigger: { trigger: footer, start: 'top 86%', once: true } });
        if (columns.length) gsap.from(columns, { opacity: 0, y: 14, duration: .5, stagger: .08, ease: 'power2.out', scrollTrigger: { trigger: footer, start: 'top 72%', once: true } });
        gsap.from(footer.querySelector('.footer-bottom'), { scaleX: 0, transformOrigin: 'left center', duration: .6, ease: 'power2.out', scrollTrigger: { trigger: footer, start: 'top 55%', once: true } });
      });

      document.querySelectorAll('.sobre-foto-wrap').forEach(image => gsap.from(image, {
        opacity: 0, x: -18, duration: .75, ease: 'power2.out',
        scrollTrigger: { trigger: image, start: 'top 82%', once: true },
      }));
      document.querySelectorAll('.sobre-info').forEach(content => gsap.from(content, {
        opacity: 0, x: 18, duration: .75, ease: 'power2.out',
        scrollTrigger: { trigger: content, start: 'top 82%', once: true },
      }));

      document.querySelectorAll('.blog-grid, .blog-grid-editorial').forEach(grid => {
        const cards = grid.querySelectorAll('.blog-card, .artigo-relacionado');
        if (cards.length) gsap.from(cards, {
          opacity: 0, y: 18, duration: .55, stagger: .08, ease: 'power2.out',
          scrollTrigger: { trigger: grid, start: 'top 84%', once: true },
        });
      });
      document.querySelectorAll('.artigo-topo').forEach(header => gsap.from(header.children, {
        opacity: 0, y: 14, duration: .5, stagger: .07, ease: 'power2.out',
      }));
    }

    const linkTargets = document.querySelectorAll('.btn-hero-prim, .btn-hero-sec, .btn-contato, .btn-agendar, .blog-card a');
    linkTargets.forEach(link => {
      const enter = () => gsap.to(link, { y: -2, duration: .18, ease: 'power1.out', overwrite: true });
      const leave = () => gsap.to(link, { y: 0, duration: .22, ease: 'power2.out', overwrite: true });
      link.addEventListener('mouseenter', enter); link.addEventListener('mouseleave', leave);
      cleanup.push(() => { link.removeEventListener('mouseenter', enter); link.removeEventListener('mouseleave', leave); });
    });
  });

  // SplitText já redivide por mudança de largura/fontes; consolida apenas a
  // medição dos gatilhos após layout, sem recriar a timeline.
  let quadro;
  let ativa = true;
  const refresh = () => {
    if (!ativa || !ScrollTrigger) return;
    cancelAnimationFrame(quadro);
    quadro = requestAnimationFrame(() => ScrollTrigger.refresh());
  };
  if (document.readyState !== 'complete') window.addEventListener('load', refresh, { once: true });
  if (document.fonts?.status === 'loading') document.fonts.ready.then(refresh).catch(() => {});
  cleanup.push(() => window.removeEventListener('load', refresh));
  cleanup.push(() => { ativa = false; cancelAnimationFrame(quadro); });
  desmontar = () => {
    cleanup.forEach(fn => fn());
    ctx.revert();
    document.querySelectorAll('.hero-titulo, .hero-desc, .hero-acoes, .hero-imagem, .hero-titulo *').forEach(element => {
      element.style.removeProperty('opacity');
      element.style.removeProperty('transform');
    });
    delete document.documentElement.dataset.motionInitialized;
    desmontar = undefined;
  };
}

initMotion();
reduced.addEventListener('change', event => {
  if (event.matches) desmontar?.();
});
window.addEventListener('pagehide', () => desmontar?.());
window.addEventListener('pageshow', event => {
  const navigation = performance.getEntriesByType('navigation')[0];
  if (event.persisted || navigation?.type === 'back_forward') {
    desmontar?.();
    document.querySelectorAll('.hero-titulo, .hero-desc, .hero-acoes, .hero-imagem, .hero-titulo *').forEach(element => {
      element.style.removeProperty('opacity');
      element.style.removeProperty('transform');
    });
    delete document.documentElement.dataset.motionInitialized;
    return;
  }
  if (document.documentElement.dataset.motionInitialized !== 'true') initMotion();
});
})();
