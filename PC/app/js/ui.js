// Pequeñas utilidades de interfaz.

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

let toastTimer = null;
export function toast(texto, ms = 3000) {
  const el = document.getElementById('toast');
  el.textContent = texto;
  el.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
export function ocultarToast() {
  document.getElementById('toast').hidden = true;
}

export function bytesLegibles(n) {
  if (!n) return '0 MB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function fechaLegible(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return d.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// Diálogo con varias opciones. opciones: [{ id, texto, peligro }]. Devuelve el id elegido o null.
export function elegir(texto, opciones, { sinCancelar = false } = {}) {
  return new Promise((resolve) => {
    const fondo = document.createElement('div');
    fondo.className = 'dialogo-fondo';
    fondo.innerHTML = `
      <div class="dialogo" role="dialog" aria-modal="true">
        <p>${esc(texto)}</p>
        <div class="dialogo-opciones">
          ${opciones.map((o) => `<button class="btn ${o.peligro ? 'btn-peligro' : o.principal ? 'btn-pri' : 'btn-sec'}" data-id="${esc(o.id)}">${esc(o.texto)}</button>`).join('')}
          ${sinCancelar ? '' : '<button class="btn btn-texto" data-id="">Cancelar</button>'}
        </div>
      </div>`;
    fondo.addEventListener('click', (e) => {
      const b = e.target.closest('[data-id]');
      if (!b && e.target !== fondo) return;
      fondo.remove();
      resolve(b ? (b.dataset.id || null) : null);
    });
    document.body.appendChild(fondo);
  });
}

// Normaliza texto para buscar: sin acentos, minúsculas.
export function normalizar(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// Diálogo simple de confirmación con estilo propio.
export function confirmar(texto, { si = 'Aceptar', no = 'Cancelar', peligro = false } = {}) {
  return new Promise((resolve) => {
    const fondo = document.createElement('div');
    fondo.className = 'dialogo-fondo';
    fondo.innerHTML = `
      <div class="dialogo" role="dialog" aria-modal="true">
        <p>${esc(texto)}</p>
        <div class="dialogo-botones">
          <button class="btn btn-sec" data-r="no">${esc(no)}</button>
          <button class="btn ${peligro ? 'btn-peligro' : 'btn-pri'}" data-r="si">${esc(si)}</button>
        </div>
      </div>`;
    fondo.addEventListener('click', (e) => {
      const r = e.target.closest('[data-r]')?.dataset.r;
      if (!r && e.target !== fondo) return;
      fondo.remove();
      resolve(r === 'si');
    });
    document.body.appendChild(fondo);
  });
}
