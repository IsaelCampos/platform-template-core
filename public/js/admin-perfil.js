'use strict';

    // Preview da foto antes do upload
    function previewFoto(input) {
      if (input.files && input.files[0]) {
        const reader = new FileReader();
        reader.onload = (e) => {
          const preview = document.getElementById('foto-preview');
          // Cria ou atualiza a tag img
          if (preview.tagName === 'IMG') {
            preview.src = e.target.result;
          } else {
            const img = document.createElement('img');
            img.src = e.target.result;
            img.className = 'foto-preview';
            img.id = 'foto-preview';
            preview.replaceWith(img);
          }
        };
        reader.readAsDataURL(input.files[0]);
      }
    }

    // Contador de caracteres da bio
    const bioTextarea = document.getElementById('bio');
    const bioCount = document.getElementById('bio-count');
    bioTextarea.addEventListener('input', () => {
      bioCount.textContent = bioTextarea.value.length;
    });

document.querySelector('[data-preview-perfil]').addEventListener('change', event => previewFoto(event.target));
