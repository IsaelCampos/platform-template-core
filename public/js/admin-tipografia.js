'use strict';

(() => {
  const painel = document.querySelector('#tipografia');
  if (!painel) return;
  const fontes = JSON.parse(painel.dataset.fontes);
  const amostra = painel.querySelector('.tipografia-amostra');
  const selects = Object.fromEntries([...painel.querySelectorAll('select')].map(select =>
    [select.name.replace('tipografia_', ''), select]));

  function atualizar() {
    for (const select of painel.querySelectorAll('[data-fonte]')) {
      const { min, max } = fontes[selects[select.dataset.fonte].value];
      const peso = select.value;
      select.replaceChildren(new Option('Original por componente', 'original'));
      for (let valor = min; valor <= max; valor += 100) select.add(new Option(valor, valor));
      select.value = Number(peso) >= min && Number(peso) <= max ? peso : 'original';
    }
    const valor = nome => selects[nome].value;
    const original = (nome, padrao) => valor(nome) === 'original' ? padrao : valor(nome);
    const familia = campo => {
      const { nome, fallback } = fontes[valor(campo)];
      return `'Preview ${nome}', ${fallback}`;
    };
    const tokens = {
      'fonte-serif': familia('fonte_titulo'),
      fonte: familia('fonte_texto'),
      'peso-titulo': original('peso_titulo', '700'),
      'peso-texto': original('peso_texto', '400'),
      'peso-botao': original('peso_botao', '700'),
      'escala-titulo': Number(valor('escala_titulo')) / 100,
      'escala-texto': Number(valor('escala_texto')) / 100,
      'altura-texto': Number(original('altura_linha', '170')) / 100,
      'espaco-titulo': valor('espaco_titulo') === 'original' ? '-.025em' : Number(valor('espaco_titulo')) / 1000 + 'em',
    };
    for (const [nome, valorToken] of Object.entries(tokens)) amostra.style.setProperty('--' + nome, valorToken);
  }
  painel.addEventListener('change', event => { if (event.target.matches('select')) atualizar(); });
  const aba = document.querySelector('[data-settings-tab="7"]');
  aba?.addEventListener('click', atualizar);
  if (aba?.closest('[data-settings-current]')?.dataset.settingsCurrent === '7') atualizar();
})();
