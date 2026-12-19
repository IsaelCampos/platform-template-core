'use strict';

// ── Configuração passada pelo servidor ─────────────────────────────────────
const agenda = document.getElementById('agendamentos');
const DIAS_DISPONIVEIS = new Set(JSON.parse(agenda.dataset.dias));
const DATA_HOJE = agenda.dataset.hoje;
const DATA_LIMITE = agenda.dataset.limite;
const PAGAMENTO_PROVIDER = agenda.dataset.provedor;

// ── Estado da aplicação ────────────────────────────────────────────────────
const E = { tipo: null, tipoNome: null, revisao: null, data: null, horario: null, valorSelecionado: null, valor: null };

const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho',
               'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const MESES_CURTOS = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];

let calAno, calMes;
let consultaSlots = 0;

// ── Inicializa calendário no mês atual ─────────────────────────────────────
function initCalendario() {
  const hoje = new Date(DATA_HOJE + 'T00:00:00Z');
  calAno  = hoje.getUTCFullYear();
  calMes  = hoje.getUTCMonth();
  renderCalendario();
}

function mudarMes(delta) {
  calMes += delta;
  if (calMes < 0)  { calMes = 11; calAno--; }
  if (calMes > 11) { calMes = 0;  calAno++; }
  renderCalendario();
  if (document.activeElement === document.body) {
    document.querySelector('#calDias button:not(:disabled), #calPrev:not(:disabled), #calNext:not(:disabled)')?.focus();
  }
}

function renderCalendario() {
  document.getElementById('calMesAno').textContent = `${MESES[calMes]} ${calAno}`;

  // Bloqueia navegar para meses passados
  const mesAtual = `${calAno}-${String(calMes+1).padStart(2,'0')}`;
  document.getElementById('calPrev').disabled = mesAtual <= DATA_HOJE.slice(0, 7);
  document.getElementById('calNext').disabled = !!DATA_LIMITE && mesAtual >= DATA_LIMITE.slice(0, 7);

  const primeiroDia = new Date(Date.UTC(calAno, calMes, 1)).getUTCDay(); // 0=Dom
  const diasNoMes   = new Date(Date.UTC(calAno, calMes+1, 0)).getUTCDate();

  let html = '';
  // Células vazias antes do dia 1
  for (let i=0; i<primeiroDia; i++) html += '<div class="cal-dia vazio"></div>';

  for (let d=1; d<=diasNoMes; d++) {
    const mesStr = String(calMes+1).padStart(2,'0');
    const diaStr = String(d).padStart(2,'0');
    const dataISO = `${calAno}-${mesStr}-${diaStr}`;
    const diaSem  = new Date(dataISO + 'T00:00:00Z').getUTCDay();

    const passado    = dataISO < DATA_HOJE;
    const temSlot    = DIAS_DISPONIVEIS.has(diaSem) && (!DATA_LIMITE || dataISO <= DATA_LIMITE);
    const disponivel = !passado && temSlot;
    const selecionado = dataISO === E.data;

    let cls = 'cal-dia';
    if (passado)    cls += ' passado';
    if (dataISO === DATA_HOJE) cls += ' hoje';
    if (!temSlot)   cls += ' sem-agenda';
    if (disponivel) cls += ' disponivel';
    if (selecionado)cls += ' selecionado';

    const nome = `${d} de ${MESES[calMes]} de ${calAno}`;
    html += `<button type="button" class="${cls}" title="${dataISO}" data-data="${dataISO}"
      aria-label="${nome}" ${dataISO === DATA_HOJE ? 'aria-current="date"' : ''} aria-pressed="${selecionado}" ${disponivel ? '' : 'disabled'}>${d}</button>`;
  }

  document.getElementById('calDias').innerHTML = html;
}

// ── Seleção de data ────────────────────────────────────────────────────────
document.getElementById('calDias').addEventListener('click', event => {
  const dia = event.target.closest('button[data-data]');
  if (dia && !dia.disabled) selecionarData(dia.dataset.data);
});

function anunciarAgenda(texto) {
  document.getElementById('agendaAviso').textContent = texto;
}

async function selecionarData(dataISO) {
  const consulta = ++consultaSlots;
  const tipo = E.tipo;
  E.data    = dataISO;
  E.horario = null;
  renderCalendario(); // atualiza selecionado
  const diaAtivo = document.querySelector('#calDias .selecionado');
  diaAtivo?.focus({ preventScroll: true });

  const [ano, mes, d] = dataISO.split('-').map(Number);
  const dataFmt = `${String(d).padStart(2,'0')}/${String(mes).padStart(2,'0')}/${ano}`;

  const secao = document.getElementById('horariosSecao');
  const titulo = document.getElementById('horariosTitulo');
  const grid   = document.getElementById('horariosGrid');

  titulo.textContent = `Horários disponíveis — ${dataFmt}`;
  grid.innerHTML = '<div class="horarios-loading"><div class="spinner"></div><p>Buscando horários...</p></div>';
  secao.style.display = 'block';
  anunciarAgenda('Buscando horários.');

  try {
    const resp = await fetch(`/api/slots?${new URLSearchParams({ data: dataISO, tipo, revisao: E.revisao })}`);
    const data = await resp.json();
    if (consulta !== consultaSlots) return;

    if (!data.ok || !data.slots.length) {
      const msg = data.erro || data.aviso || 'Nenhum horário disponível para esta data.';
      const p = document.createElement('p');
      p.className = 'sem-horario';
      p.textContent = msg;
      anunciarAgenda(msg);
      grid.innerHTML = '';
      grid.appendChild(p);
      return;
    }
    grid.innerHTML = '';
    E.valorSelecionado = data.valor;
    data.slots.forEach(h => {
      const btn = document.createElement('button');
      btn.type = 'button';
    btn.className = 'horario-btn';
    btn.setAttribute('aria-pressed', 'false');
      btn.dataset.hora = h;
      btn.textContent = h;
      btn.addEventListener('click', (evt) => {
        if (consulta === consultaSlots) selecionarHorario(h, evt);
      });
      grid.appendChild(btn);
    });
    anunciarAgenda(`${data.slots.length} horários disponíveis.`);
    if (document.activeElement === diaAtivo) grid.querySelector('button')?.focus();
  } catch(err) {
    if (consulta !== consultaSlots) return;
    grid.innerHTML = '<p class="sem-horario">Erro ao buscar horários. Tente novamente.</p>';
    anunciarAgenda('Erro ao buscar horários. Tente novamente.');
  }
}

// ── Seleção de horário ─────────────────────────────────────────────────────
function selecionarHorario(hora, evt) {
  document.querySelectorAll('.horario-btn').forEach(b => { b.classList.remove('selecionado'); b.setAttribute('aria-pressed', 'false'); });
  if (evt) { evt.currentTarget.classList.add('selecionado'); evt.currentTarget.setAttribute('aria-pressed', 'true'); }
  E.horario = hora;
  // Pequeno delay para o clique ser visível
  const consulta = consultaSlots;
  setTimeout(() => {
    if (consulta !== consultaSlots || E.horario !== hora || document.getElementById('passo2').classList.contains('passo-oculto')) return;
    carregarPix();
    avancarPasso(3);
  }, 200);
}

// ── Tipo de atendimento ────────────────────────────────────────────────────
function selecionarTipo(radio) {
  consultaSlots++;
  E.data = null;
  E.horario = null;
  document.getElementById('horariosSecao').style.display = 'none';
  E.tipo = radio.value;
  E.tipoNome = radio.closest('label').querySelector('strong').textContent;
  E.valorSelecionado = null;
  E.revisao = radio.dataset.revisao;
  document.querySelector('[data-avancar="2"]').disabled = false;
}

// ── Navegação de passos ────────────────────────────────────────────────────
function avancarPasso(num) {
  if (num === 2 && !E.tipo) return;
  if (num === 3 && (!E.tipo || !E.data || !E.horario)) return;
  if (num === 4) {
    if (!E.tipo || !E.data || !E.horario) return;
    document.getElementById('hiddenTipo').value    = E.tipo;
    document.getElementById('modalidadeRevisao').value = E.revisao;
    document.getElementById('hiddenData').value    = E.data;
    document.getElementById('hiddenHorario').value = E.horario;
    // Resumo final
    document.getElementById('resumoFinalData').textContent  = formatarDataBR(E.data);
    document.getElementById('resumoFinalHora').textContent  = E.horario;
    document.getElementById('resumoFinalValor').textContent = 'R$ ' + (E.valor || '—');
  }
  mostrarPasso(num);
  if (num === 2) initCalendario();
}
function voltarPasso(num) {
  mostrarPasso(num);
}
function mostrarPasso(num) {
  document.querySelectorAll('.passo').forEach(p => p.classList.add('passo-oculto'));
  const passo = document.getElementById('passo' + num);
  if (!passo) return;
  passo.classList.remove('passo-oculto');
  document.querySelectorAll('.agenda-etapa').forEach(etapa => {
    const etapaNum = Number(etapa.dataset.etapa);
    etapa.classList.toggle('atual', etapaNum === num);
    etapa.classList.toggle('concluida', etapaNum < num);
    if (etapaNum === num) etapa.setAttribute('aria-current', 'step');
    else etapa.removeAttribute('aria-current');
  });
  const titulo = passo.querySelector('h3');
  titulo.tabIndex = -1;
  titulo.focus({ preventScroll: true });
  passo.scrollIntoView({ block:'start' });
}

// ── Carrega QR Code PIX ────────────────────────────────────────────────────
async function carregarPix() {
  const consulta = consultaSlots;
  const horario = E.horario;
  const dataFmt = formatarDataBR(E.data);
  document.getElementById('resumoTipo').textContent    = E.tipoNome;
  document.getElementById('resumoData').textContent    = dataFmt;
  document.getElementById('resumoHorario').textContent = E.horario;

  // Lateral
  document.getElementById('resumoLateral').style.display = 'block';
  document.getElementById('rlTipo').textContent    = E.tipoNome;
  document.getElementById('rlData').textContent    = dataFmt;
  document.getElementById('rlHorario').textContent = E.horario;

  const qrcodeLoading = document.getElementById('qrcodeLoading');
  const qrcodeArea = document.getElementById('qrcodeArea');
  const pixAviso = document.getElementById('pixAviso');
  E.valor = E.valorSelecionado || '—';
  document.getElementById('resumoValor').textContent = 'R$ ' + E.valor;
  document.getElementById('rlValor').textContent = 'R$ ' + E.valor;
  if (PAGAMENTO_PROVIDER !== 'pix_manual' || !qrcodeArea) return;

  const payload = document.getElementById('pixPayload');
  const copiar = document.getElementById('btnCopiar');
  const instrucao = document.getElementById('instrValor');
  payload.value = '';
  copiar.disabled = true;
  instrucao.textContent = 'R$ ' + E.valor;
  if (pixAviso) pixAviso.textContent = '';
  if (qrcodeLoading) qrcodeLoading.style.display = 'flex';
  if (qrcodeArea) qrcodeArea.style.display = 'none';

  try {
    const resp = await fetch('/api/pix-qrcode?' + new URLSearchParams({ tipo: E.tipo, revisao: E.revisao }));
    const data = await resp.json();
    if (consulta !== consultaSlots || horario !== E.horario) return;
    if (data.ok) {
      E.valor = data.valor;
      document.getElementById('resumoValor').textContent  = 'R$ ' + data.valor;
      instrucao.textContent                              = 'R$ ' + data.valor;
      document.getElementById('rlValor').textContent      = 'R$ ' + data.valor;
      document.getElementById('qrcodeImg').src            = data.qrcode;
      payload.value = data.payload;
      copiar.disabled = false;
      if (qrcodeLoading) qrcodeLoading.style.display = 'none';
      if (qrcodeArea) qrcodeArea.style.display = 'block';
      if (pixAviso) pixAviso.textContent = 'QR Code PIX pronto.';
    } else {
      if (qrcodeLoading) qrcodeLoading.textContent = data.erro || 'Erro ao gerar QR Code.';
    }
  } catch(e) {
    if (consulta !== consultaSlots || horario !== E.horario) return;
    if (qrcodeLoading) qrcodeLoading.textContent = 'Erro ao gerar QR Code.';
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────
function formatarDataBR(iso) {
  if (!iso) return '—';
  const [a,m,d] = iso.split('-');
  return `${d}/${m}/${a}`;
}

async function copiarPix() {
  const campo = document.getElementById('pixPayload');
  const aviso = document.getElementById('pixAviso');
  try {
    await navigator.clipboard.writeText(campo.value);
    aviso.textContent = 'Código PIX copiado.';
    document.getElementById('btnCopiar').textContent = 'Copiado';
  } catch (_) {
    campo.focus();
    campo.select();
    aviso.textContent = 'Não foi possível copiar automaticamente. Selecione e copie o código manualmente.';
  }
}

agenda.querySelectorAll('[data-tipo]').forEach(radio => {
  radio.addEventListener('change', () => selecionarTipo(radio));
  if (radio.checked) selecionarTipo(radio);
});
agenda.querySelectorAll('[data-voltar]').forEach(btn => btn.addEventListener('click', () => voltarPasso(Number(btn.dataset.voltar))));
agenda.querySelectorAll('[data-avancar]').forEach(btn => btn.addEventListener('click', () => avancarPasso(Number(btn.dataset.avancar))));
document.getElementById('calPrev').addEventListener('click', () => mudarMes(-1));
document.getElementById('calNext').addEventListener('click', () => mudarMes(1));
document.getElementById('btnCopiar')?.addEventListener('click', copiarPix);

const formularioAgendamento = agenda.querySelector('.agend-form');
const botaoEnvio = formularioAgendamento.querySelector('.btn-agendar-form');
const opcoesPagamento = agenda.querySelectorAll('[data-pagamento-acao]');
function atualizarRotuloPagamento() {
  const meio = agenda.querySelector('[data-pagamento-acao]:checked');
  if (meio) botaoEnvio.textContent = meio.dataset.pagamentoAcao;
}
opcoesPagamento.forEach(opcao => opcao.addEventListener('change', atualizarRotuloPagamento));
atualizarRotuloPagamento();
formularioAgendamento.addEventListener('submit', event => {
  if (formularioAgendamento.dataset.enviando === 'true') {
    event.preventDefault();
    return;
  }
  formularioAgendamento.dataset.enviando = 'true';
  formularioAgendamento.setAttribute('aria-busy', 'true');
  botaoEnvio.disabled = true;
  botaoEnvio.setAttribute('aria-busy', 'true');
  const mensagem = PAGAMENTO_PROVIDER === 'pix_manual' ? 'Enviando agendamento...' : 'Redirecionando para pagamento...';
  botaoEnvio.textContent = mensagem;
  anunciarAgenda(mensagem);
});
window.addEventListener('pageshow', event => {
  const navegacao = performance.getEntriesByType('navigation')[0];
  if (!event.persisted && navegacao?.type !== 'back_forward') return;
  if (formularioAgendamento.dataset.enviando === 'true') {
    formularioAgendamento.querySelector('[data-novo-agendamento]').hidden = false;
  }
  delete formularioAgendamento.dataset.enviando;
  formularioAgendamento.removeAttribute('aria-busy');
  botaoEnvio.disabled = !opcoesPagamento.length;
  botaoEnvio.removeAttribute('aria-busy');
  atualizarRotuloPagamento();
  anunciarAgenda('');
});

formularioAgendamento.querySelector('[data-novo-agendamento]')?.addEventListener('click', () => {
  // Só uma decisão explícita inicia outra operação; voltar e reenviar preserva o token.
  location.replace('/?novo_agendamento=' + Date.now() + '#agendamentos');
});
