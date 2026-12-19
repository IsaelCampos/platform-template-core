'use strict';

const agenda = document.querySelector('#agendamentos');
if (agenda) {
  const selecionar = agenda.querySelector('[data-avancar="2"]');
  agenda.addEventListener('change', evento => {
    if (evento.target.name === 'modalidade_visual' && selecionar) selecionar.disabled = false;
  });
  const dias = agenda.querySelector('#calDias');
  const horarios = agenda.querySelector('#horariosGrid');
  const etapa = agenda.querySelector('#calMesAno');
  const exemplo = (classe, texto) => {
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = classe;
    botao.textContent = texto;
    return botao;
  };
  etapa.textContent = 'Julho (exemplo)';
  for (let dia = 1; dia <= 14; dia++) {
    const botao = exemplo('cal-dia disponivel', String(dia));
    botao.addEventListener('click', () => {
      dias.querySelector('.selecionado')?.classList.remove('selecionado');
      botao.classList.add('selecionado');
      document.getElementById('horariosSecao').style.display = '';
      horarios.replaceChildren();
      for (const hora of ['09:00', '14:00']) {
        const item = exemplo('horario-btn', hora);
        item.dataset.avancar = '3';
        horarios.append(item);
      }
    });
    dias.append(botao);
  }
  for (const botao of agenda.querySelectorAll('[type="submit"], [type="file"], #calPrev, #calNext')) botao.disabled = true;
  agenda.addEventListener('click', evento => {
    const botao = evento.target.closest('[data-avancar], [data-voltar]');
    if (!botao) return;
    const numero = botao.dataset.avancar || botao.dataset.voltar;
    const alvo = document.getElementById('passo' + numero);
    if (!alvo) return;
    agenda.querySelectorAll('.passo').forEach(passo => passo.classList.toggle('passo-oculto', passo !== alvo));
    for (const etapa of agenda.querySelectorAll('[data-etapa]')) {
      const atual = etapa.dataset.etapa === numero;
      etapa.classList.toggle('atual', atual);
      if (atual) etapa.setAttribute('aria-current', 'step');
      else etapa.removeAttribute('aria-current');
    }
    alvo.scrollIntoView({block: 'start'});
  });
  if (location.pathname.endsWith('/previa') && new URLSearchParams(location.search).get('pagina') === 'agendamento') {
    agenda.scrollIntoView({block: 'start'});
  }
}
document.addEventListener('submit', evento => {
  evento.preventDefault();
  const aviso = document.getElementById('previa-visual');
  aviso.setAttribute('role','status');
  aviso.textContent = 'A ação está desativada no modo de prévia.';
});
