'use strict';
for (const tel of document.querySelectorAll('.wa-tel')) {
  const menu = tel.popoverTargetElement;
  if (!menu) continue;
  function posicionar() {
    const r = tel.getBoundingClientRect();
    const h = menu.offsetHeight;
    const topo = r.bottom + 6 + h <= innerHeight - 12 ? r.bottom + 6 : r.top - h - 6;
    menu.style.left = Math.max(12, Math.min(r.left, innerWidth - menu.offsetWidth - 12)) + 'px';
    menu.style.top = Math.max(12, Math.min(topo, innerHeight - h - 12)) + 'px';
  }
  menu.addEventListener('toggle', () => {
    if (menu.matches(':popover-open')) {
      posicionar();
      window.addEventListener('resize', posicionar);
      window.addEventListener('scroll', posicionar, true);
    } else {
      window.removeEventListener('resize', posicionar);
      window.removeEventListener('scroll', posicionar, true);
    }
  });
  menu.addEventListener('submit', () => menu.hidePopover());
}
