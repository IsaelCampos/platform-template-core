'use strict';

document.addEventListener('submit', event => {
  const mensagem = event.target.dataset.confirm;
  if (mensagem && !window.confirm(mensagem)) event.preventDefault();
});

document.addEventListener('submit', event => {
  const form = event.target;
  if (!form.matches('[data-modalidade-form]') || event.defaultPrevented) return;
  if (form.hasAttribute('aria-busy')) event.preventDefault();
  else form.setAttribute('aria-busy', 'true');
});

document.addEventListener('submit', event => {
  const form = event.target;
  if (!form.matches('[data-consultar-pagamento]') || event.defaultPrevented) return;
  if (form.hasAttribute('data-consultando')) {
    event.preventDefault();
    return;
  }
  form.setAttribute('data-consultando', '');
  const button = form.querySelector('button');
  button.disabled = true;
  button.title = 'Consultando pagamento…';
  button.setAttribute('aria-label', button.title);
  form.querySelector('[role="status"]').textContent = button.title;
});

window.addEventListener('pageshow', event => {
  if (!event.persisted && performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') return;
  document.querySelectorAll('[data-modalidade-form][aria-busy]').forEach(form => form.removeAttribute('aria-busy'));
  document.querySelectorAll('[data-consultar-pagamento][data-consultando]').forEach(form => {
    form.removeAttribute('data-consultando');
    const button = form.querySelector('button');
    button.disabled = false;
    button.title = 'Consultar pagamento';
    button.setAttribute('aria-label', button.title);
    form.querySelector('[role="status"]').textContent = '';
  });
});

document.addEventListener('DOMContentLoaded', () => {
  const nav = document.querySelector('.admin-nav');
  const toggle = document.querySelector('.admin-menu-toggle');
  const sidebarToggle = document.querySelector('#adminSidebarToggle');
  const links = document.querySelectorAll('#admin-nav-links a');
  if (!nav || !toggle) return;

  const desktop = window.matchMedia('(min-width: 761px)');
  const applySidebarState = collapsed => {
    const effective = desktop.matches && collapsed;
    document.body.classList.toggle('admin-sidebar-collapsed', effective);
    if (sidebarToggle) {
      sidebarToggle.setAttribute('aria-expanded', String(!effective));
      sidebarToggle.setAttribute('aria-label', effective ? 'Expandir sidebar' : 'Recolher sidebar');
      sidebarToggle.title = effective ? 'Expandir sidebar' : 'Recolher sidebar';
    }
    links.forEach(link => {
      const label = link.querySelector('span')?.textContent.trim();
      if (label) { link.title = effective ? label : ''; link.setAttribute('aria-label', label); }
    });
  };
  let savedCollapsed = false;
  try { savedCollapsed = window.localStorage.getItem('admin-sidebar-collapsed') === '1'; } catch (_) { /* preferência opcional */ }
  applySidebarState(savedCollapsed);
  sidebarToggle?.addEventListener('click', () => {
    const collapsed = !document.body.classList.contains('admin-sidebar-collapsed');
    savedCollapsed = collapsed;
    applySidebarState(collapsed);
    try { window.localStorage.setItem('admin-sidebar-collapsed', collapsed ? '1' : '0'); } catch (_) { /* preferência opcional */ }
  });
  desktop.addEventListener?.('change', () => applySidebarState(savedCollapsed));

  const closeMenu = () => {
    nav.classList.remove('admin-nav--open');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Abrir navegação');
  };
  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('admin-nav--open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Fechar navegação' : 'Abrir navegação');
    if (open) links[0]?.focus();
  });
  links.forEach(link => link.addEventListener('click', closeMenu));
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const detalhes = event.target.closest('.acao-detalhes[open]');
    if (detalhes) {
      detalhes.open = false;
      detalhes.querySelector('summary')?.focus();
    } else if (nav.classList.contains('admin-nav--open')) {
      closeMenu();
      toggle.focus();
    }
  });

  const settingsTabs = document.querySelector('.admin-settings-tabs');
  const settingsForm = settingsTabs?.closest('form');
  if (settingsTabs && settingsForm) {
    const aba = settingsForm.elements.namedItem('_aba');
    const salvarGeral = settingsForm.querySelector('[data-settings-save-main]');
    const panels = Array.from(settingsForm.querySelectorAll(':scope > .form-card'));
    const visual = document.getElementById('visual-central');
    if (visual) panels[7] = visual;
    document.querySelectorAll('[data-settings-panel]').forEach(panel => {
      panels[Number(panel.dataset.settingsPanel)] = panel;
    });
    panels.forEach((panel, index) => {
      panel.classList.add('settings-panel');
      panel.id = `settings-panel-${index}`;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', `settings-tab-${index}`);
    });
    settingsTabs.querySelectorAll('[data-settings-tab]').forEach(button => {
      const index = Number(button.dataset.settingsTab);
      button.id = `settings-tab-${index}`;
      button.setAttribute('aria-controls', `settings-panel-${index}`);
      button.addEventListener('click', () => {
        aba.value = String(index);
        salvarGeral.classList.toggle('settings-save-hidden', [7, 8, 10].includes(index));
        settingsTabs.querySelectorAll('[data-settings-tab]').forEach(tab => tab.setAttribute('aria-selected', String(tab === button)));
        panels.forEach((panel, panelIndex) => { panel.hidden = panelIndex !== index; });
      });
      button.addEventListener('keydown', event => {
        if (!['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
        const tabs = Array.from(settingsTabs.querySelectorAll('[data-settings-tab]'));
        const nextIndex = (tabs.indexOf(button) + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        tabs[nextIndex].focus();
        tabs[nextIndex].click();
      });
    });
    settingsTabs.querySelector(`[data-settings-tab="${settingsTabs.dataset.settingsCurrent === '6' ? '7' : settingsTabs.dataset.settingsCurrent || '0'}"]`)?.click();
    if (location.hash === '#google-calendar') settingsTabs.querySelector('[data-settings-tab="8"]')?.click();
    if (location.hash === '#whatsapp') {
      const index = panels.findIndex(panel => panel.dataset.settingsAnchor === 'whatsapp');
      settingsTabs.querySelector('[data-settings-tab="' + index + '"]')?.click();
    }
    settingsForm.addEventListener('invalid', event => {
      const panel = event.target.closest('.settings-panel');
      if (panel?.hidden) settingsTabs.querySelector(`[data-settings-tab="${panels.indexOf(panel)}"]`)?.click();
    }, true);
  }
});
