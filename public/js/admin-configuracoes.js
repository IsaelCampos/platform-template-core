'use strict';

function syncHex(colorInput, hexId) {
  document.getElementById(hexId).value = colorInput.value;
}
function syncColor(hexInput, colorId) {
  if (/^#[0-9a-fA-F]{6}$/.test(hexInput.value)) {
    document.getElementById(colorId).value = hexInput.value;
  }
}
function aplicarPaleta(primaria, navy, fundo, texto) {
  const pares = [
    ['cor_primaria','hex_primaria', primaria],
    ['cor_navy',    'hex_navy',    navy   ],
    ['cor_fundo',   'hex_fundo',   fundo  ],
    ['cor_texto',   'hex_texto',   texto  ],
  ];
  pares.forEach(([colorId, hexId, val]) => {
    document.getElementById(colorId).value = val;
    document.getElementById(hexId).value   = val;
  });
}
function previewImg(input, targetId) {
  if (input.files && input.files[0]) {
    const r = new FileReader();
    r.onload = e => {
      const el = document.getElementById(targetId);
      if (el.tagName === 'IMG') { el.src = e.target.result; }
      else {
        const img = document.createElement('img');
        img.src = e.target.result; img.className = 'foto-preview'; img.id = targetId;
        el.replaceWith(img);
      }
    };
    r.readAsDataURL(input.files[0]);
  }
}

document.querySelectorAll('[data-hex]').forEach(campo => campo.addEventListener('input', () => syncHex(campo, campo.dataset.hex)));
document.querySelectorAll('[data-cor]').forEach(campo => campo.addEventListener('input', () => syncColor(campo, campo.dataset.cor)));
document.querySelectorAll('[data-paleta]').forEach(btn => btn.addEventListener('click', () => aplicarPaleta(...btn.dataset.paleta.split(','))));
document.querySelectorAll('[data-preview]').forEach(campo => campo.addEventListener('change', () => previewImg(campo, campo.dataset.preview)));
