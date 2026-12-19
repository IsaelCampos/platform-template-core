'use strict';

// ── Editor ────────────────────────────────────────────────────────────────────
const editor  = document.getElementById('editorArea');
const hidden  = document.getElementById('conteudoHidden');
const contagem= document.getElementById('editorContagem');

function fmt(cmd, value) {
  document.execCommand(cmd, false, value || null);
  editor.focus();
  atualizarContagem();
}

function inserirCitacao() {
  const sel = window.getSelection();
  const bloco = document.createElement('blockquote');
  bloco.textContent = sel.toString() || 'Citação aqui';
  document.execCommand('insertHTML', false, bloco.outerHTML + '<p><br></p>');
  editor.focus();
}

function inserirCodigo() {
  const sel = window.getSelection();
  const bloco = document.createElement('pre');
  bloco.textContent = sel.toString() || 'código aqui';
  document.execCommand('insertHTML', false, bloco.outerHTML + '<p><br></p>');
  editor.focus();
}

function inserirDivisor() {
  document.execCommand('insertHTML', false, '<hr><p><br></p>');
  editor.focus();
}

function inserirLink() {
  const url = prompt('URL do link:');
  if (!url) return;
  let destino;
  try { destino = new URL(url, location.origin); } catch (_) { return; }
  if (!['http:', 'https:', 'mailto:'].includes(destino.protocol)) return;
  const link = document.createElement('a');
  link.href = destino.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = window.getSelection().toString() || url;
  document.execCommand('insertHTML', false, link.outerHTML);
  editor.focus();
}

function inserirImagem() {
  const url = prompt('URL da imagem:');
  if (!url) return;
  let origem;
  try { origem = new URL(url, location.origin); } catch (_) { return; }
  if (origem.protocol !== 'https:' && origem.origin !== location.origin) return;
  const alt = prompt('Descreva a imagem. Deixe em branco apenas se ela for decorativa:', '');
  if (alt === null) return;
  const imagem = document.createElement('img');
  imagem.src = origem.href;
  imagem.alt = alt.trim();
  imagem.style.maxWidth = '100%';
  document.execCommand('insertHTML', false, imagem.outerHTML + '<p><br></p>');
  editor.focus();
}

function atualizarContagem() {
  const n = editor.innerText.length;
  contagem.textContent = n + ' caracteres';
}

// ── Tipo de artigo ─────────────────────────────────────────────────────────────
const radios = document.querySelectorAll('input[name="tipo"]');
const campos  = { editor:'campo-editor', html:'campo-html', iframe:'campo-iframe' };
const labels  = { editor:'label-editor', html:'label-html', iframe:'label-iframe' };

radios.forEach(r => r.addEventListener('change', trocarTipo));
trocarTipo();

function trocarTipo() {
  const tipo = document.querySelector('input[name="tipo"]:checked').value;
  Object.keys(campos).forEach(t => {
    document.getElementById(campos[t]).style.display = t === tipo ? 'block' : 'none';
    document.getElementById(labels[t]).classList.toggle('tipo-selecionado', t === tipo);
  });
}
document.getElementById('label-editor').classList.add('tipo-selecionado');

// ── Upload drag&drop ──────────────────────────────────────────────────────────
const uploadArea = document.getElementById('upload-area');
const inputArq   = document.getElementById('arquivo');
if (uploadArea && inputArq) {
  inputArq.addEventListener('change', () => {
    if (inputArq.files[0]) {
      document.getElementById('upload-placeholder').style.display = 'none';
      const n = document.getElementById('upload-nome');
      n.style.display = 'block';
      n.textContent = '✅ ' + inputArq.files[0].name;
    }
  });
  ['dragover','dragenter'].forEach(ev => uploadArea.addEventListener(ev, e => { e.preventDefault(); uploadArea.classList.add('drag-over'); }));
  ['dragleave','drop'].forEach(ev => uploadArea.addEventListener(ev, () => uploadArea.classList.remove('drag-over')));
  uploadArea.addEventListener('drop', e => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) { const dt=new DataTransfer(); dt.items.add(f); inputArq.files=dt.files; inputArq.dispatchEvent(new Event('change')); }
  });
}

// ── iFrame: detecta URL ────────────────────────────────────────────────────────
const iframeField = document.getElementById('iframe_code');
if (iframeField) {
  iframeField.addEventListener('input', () => {
    const m = iframeField.value.match(/src=["']([^"']+)["']/i);
    const prev = document.getElementById('preview-iframe');
    if (m) { document.getElementById('iframe-url-detectada').textContent = m[1]; prev.style.display = 'block'; }
    else prev.style.display = 'none';
  });
}

// ── Garante que o HTML do editor vai no hidden antes de submeter ─────────────
document.getElementById('formArtigo').addEventListener('submit', e => {
  const tipo = document.querySelector('input[name="tipo"]:checked').value;
  if (tipo === 'editor') {
    const html = editor.innerHTML.trim();
    if (!html || html === '<br>') {
      e.preventDefault();
      alert('⚠️ O conteúdo do artigo está vazio. Escreva algo antes de publicar.');
      return;
    }
    hidden.value = html;
  }
});

const ferramentas = { inserirCitacao, inserirCodigo, inserirDivisor, inserirLink, inserirImagem };
document.getElementById('toolbar').addEventListener('click', event => {
  const btn = event.target.closest('button');
  if (!btn) return;
  if (btn.dataset.comando) fmt(btn.dataset.comando, btn.dataset.valor);
  else if (Object.hasOwn(ferramentas, btn.dataset.ferramenta)) ferramentas[btn.dataset.ferramenta]();
  atualizarContagem();
});
editor.addEventListener('input', atualizarContagem);
