// Familias: buscar en el listado, ubicarlas en una vivienda, cargar familias nuevas,
// marcar "se mudó" o "no encontrada".
//
// Una familia se puede ubicar en una edificación de uso Vivienda o Mixto cuyo terreno esté validado.
// Varias familias pueden compartir una vivienda. En un "edificio" se puede indicar en cuál de sus viviendas.

import { actualizarFamilia, crearFamilia, padreSinValidar } from './edicion.js';
import { titulo, SI, NO } from './modelo.js';
import { esc, toast, confirmar, elegir, normalizar } from './ui.js';

export const ESTADOS = { UBICADA: 'Ubicada', MUDO: 'Se mudó', NO_ENC: 'No encontrada' };

export const esVivienda = (edif) => ['Vivienda', 'Mixto'].includes(edif?.properties.tipo_edificacion);

export function nombreFamilia(fam) {
  return fam.properties.apellido_nombre_responsable || 'Familia sin nombre';
}

export function estadoFamilia(fam) {
  const p = fam.properties;
  if (String(p.id_edificacion || '').trim()) return ESTADOS.UBICADA;
  if (p.estado_familia === ESTADOS.MUDO || p.estado_familia === ESTADOS.NO_ENC) return p.estado_familia;
  return 'Pendiente';
}

// ctx: { estado(), hoja(), volverFicha(edif), irA(edif), refrescar(), ubicarEnMapa(fam) }
export function moduloFamilias(ctx) {
  const E = () => ctx.estado();

  function cantIntegrantes(fam) {
    const n = Number(fam.properties.cant_integrantes);
    if (n > 0) return n;
    const lista = E().integrantes.get(String(fam.properties.nro_certificado || '')) || [];
    return lista.length || null;
  }

  function dondeEsta(fam) {
    const edif = E().porUid.get(`${E().barrio.id}/edificaciones/${fam.properties.id_edificacion}`);
    if (!edif) return '';
    const terreno = E().idx.terrenos.get(edif.properties.id_terreno);
    const manzana = terreno && E().idx.manzanas.get(terreno.properties.id_manzana);
    return [manzana && `Mz ${titulo('manzanas', manzana.properties).replace('Manzana ', '')}`,
      terreno && `T ${titulo('terrenos', terreno.properties).replace('Terreno ', '')}`,
      `Edif ${edif.properties.nro_edificacion ?? ''}`].filter(Boolean).join(' › ');
  }

  function lineaFamilia(fam, { conEstado = true } = {}) {
    const p = fam.properties;
    const n = cantIntegrantes(fam);
    const est = estadoFamilia(fam);
    const partes = [
      p.nro_certificado || (fam.nuevo ? 'Nueva' : ''),
      n ? `${n} ${n === 1 ? 'integrante' : 'integrantes'}` : '',
      p.nro_vivienda && p.nro_vivienda !== '-' ? `Viv. ${p.nro_vivienda}` : '',
      conEstado ? (est === ESTADOS.UBICADA ? `Ubicada: ${dondeEsta(fam)}` : est) : '',
    ].filter(Boolean);
    return `<span class="fam-nombre">${esc(nombreFamilia(fam))}</span><small>${esc(partes.join(' · '))}</small>`;
  }

  // ---------- Acciones ----------

  async function elegirVivienda(edif) {
    const n = Number(edif.properties.nro_total_viviendas) || 1;
    if (n <= 1) return '-';
    const letras = String(edif.properties.letra_nro_vivienda || '').split(/[,;\s]+/).filter((x) => x && x !== '-');
    const opciones = (letras.length === n ? letras : Array.from({ length: n }, (_, i) => String(i + 1)))
      .map((v) => ({ id: v, texto: v }));
    opciones.push({ id: '-', texto: 'No sé' });
    return elegir(`Es un edificio con ${n} viviendas. ¿En cuál vive?`, opciones);
  }

  async function ubicar(fam, edif) {
    if (!esVivienda(edif)) { toast('Esa edificación no es vivienda. Cambiá su uso en Datos.', 2800); return false; }
    if (padreSinValidar(edif, E().idx)) { toast('Primero validá el terreno de esa vivienda', 2500); return false; }
    const actual = String(fam.properties.id_edificacion || '').trim();
    if (actual && actual !== String(edif.id)) {
      const ok = await confirmar(`${nombreFamilia(fam)} ya está ubicada en ${dondeEsta(fam)}. ¿Moverla a esta vivienda?`, { si: 'Mover' });
      if (!ok) return false;
    }
    const viv = await elegirVivienda(edif);
    if (viv === null) return false;
    await actualizarFamilia(fam, {
      id_edificacion: edif.id, estado_familia: ESTADOS.UBICADA, nro_vivienda: viv, validado: SI,
    }, 'ubicar');
    ctx.refrescar();
    toast(`${nombreFamilia(fam)} ubicada ✓`, 1800);
    return true;
  }

  async function quitar(fam) {
    const r = await elegir(`¿Por qué sacás a ${nombreFamilia(fam)} de esta vivienda?`, [
      { id: 'mudo', texto: 'Se mudó / ya no vive acá' },
      { id: 'error', texto: 'Estaba mal ubicada' },
    ]);
    if (!r) return false;
    await actualizarFamilia(fam, r === 'mudo'
      ? { id_edificacion: '', estado_familia: ESTADOS.MUDO, nro_vivienda: '-', validado: SI }
      : { id_edificacion: '', estado_familia: '', nro_vivienda: '-', validado: NO }, r === 'mudo' ? 'se_mudo' : 'desubicar');
    ctx.refrescar();
    return true;
  }

  async function marcar(fam, estadoNuevo) {
    const campos = estadoNuevo
      ? { id_edificacion: '', estado_familia: estadoNuevo, nro_vivienda: '-', validado: SI }
      : { estado_familia: '', validado: NO };
    await actualizarFamilia(fam, campos, estadoNuevo ? 'estado' : 'pendiente');
    ctx.refrescar();
  }

  // ---------- Panel: familias de una vivienda ----------

  function panelVivienda(edif) {
    const hoja = ctx.hoja();
    const fs = E().familiasPorEdif.get(String(edif.id)) || [];
    const abiertos = new Set();
    const n = Number(edif.properties.nro_total_viviendas) || 1;

    const pintar = () => {
      hoja.className = 'hoja abierta';
      hoja.hidden = false;
      hoja.innerHTML = `
        <div class="hoja-cab">
          <div class="hoja-tit"><h2>👪 Familias · ${esc(titulo('edificaciones', edif.properties))}</h2></div>
          <button class="btn-icono btn-icono-chico" data-f="volver" aria-label="Volver">✕</button>
        </div>
        <div class="hoja-sub">${n > 1 ? `Edificio con ${n} viviendas · ` : 'Casa · '}${fs.length} ${fs.length === 1 ? 'familia' : 'familias'}${fs.length > 1 ? ' (comparten la vivienda)' : ''}</div>
        <ul class="lista-fam">
          ${fs.map((f) => {
            const integ = E().integrantes.get(String(f.properties.nro_certificado || '')) || [];
            return `<li>
              <button class="fam-info" data-f="ver" data-uid="${esc(f.uid)}">${lineaFamilia(f, { conEstado: false })}</button>
              <button class="btn btn-chico btn-borrar" data-f="quitar" data-uid="${esc(f.uid)}">Quitar</button>
              ${abiertos.has(f.uid) && integ.length ? `<div class="fam-integ">${integ.map(esc).join('<br>')}</div>` : ''}
            </li>`;
          }).join('') || '<li class="vacio-chico">Todavía no hay familias en esta vivienda.</li>'}
        </ul>
        <div class="acciones">
          ${E().familias.length ? '<button class="btn btn-chico btn-sec" data-f="listado">🔍 Del listado</button>' : ''}
          <button class="btn btn-chico btn-sec" data-f="nueva">＋ Familia nueva</button>
        </div>`;
    };
    pintar();

    hoja.onclick = async (e) => {
      const b = e.target.closest('[data-f]');
      if (!b) return;
      const fam = b.dataset.uid ? E().porUidFam.get(b.dataset.uid) : null;
      switch (b.dataset.f) {
        case 'volver': return ctx.volverFicha(edif);
        case 'ver': abiertos.has(fam.uid) ? abiertos.delete(fam.uid) : abiertos.add(fam.uid); return pintar();
        case 'quitar': if (await quitar(fam)) panelVivienda(edif); return undefined;
        case 'listado':
          return panelBuscar({
            titulo: `Ubicar en ${titulo('edificaciones', edif.properties).toLowerCase()}`,
            alElegir: async (f) => { if (await ubicar(f, edif)) panelVivienda(edif); },
            alCerrar: () => panelVivienda(edif),
          });
        case 'nueva': return formNueva(edif);
        default: return undefined;
      }
    };
  }

  // ---------- Panel: buscar en el listado ----------

  // alElegir(fam): qué hacer al tocar una familia. Sin alElegir se abre su ficha.
  function panelBuscar({ titulo: tit = 'Familias', alElegir = null, alCerrar = null, filtro = 'pendientes', texto = '' } = {}) {
    const hoja = ctx.hoja();
    let f = filtro;
    let q = texto;
    const total = E().familias;

    const resultados = () => {
      const tokens = normalizar(q).split(/\s+/).filter(Boolean);
      return total.filter((fam) => {
        if (f === 'pendientes' && estadoFamilia(fam) !== 'Pendiente') return false;
        if (!tokens.length) return true;
        const t = normalizar(`${fam.properties.apellido_nombre_responsable} ${fam.properties.nro_certificado}`);
        return tokens.every((k) => t.includes(k));
      });
    };

    const pintarLista = () => {
      const rs = resultados();
      hoja.querySelector('.lista-fam').innerHTML = rs.slice(0, 40).map((fam) => `
        <li><button class="fam-info" data-b="elegir" data-uid="${esc(fam.uid)}">${lineaFamilia(fam)}</button></li>`).join('')
        + (rs.length > 40 ? `<li class="vacio-chico">…y ${rs.length - 40} más. Escribí para filtrar.</li>` : '')
        + (!rs.length ? '<li class="vacio-chico">No hay coincidencias.</li>' : '');
    };

    const pendientes = total.filter((x) => estadoFamilia(x) === 'Pendiente').length;
    hoja.className = 'hoja abierta hoja-buscar';
    hoja.hidden = false;
    hoja.innerHTML = `
      <div class="hoja-cab">
        <div class="hoja-tit"><h2>${esc(tit)}</h2></div>
        <button class="btn-icono btn-icono-chico" data-b="cerrar" aria-label="Cerrar">✕</button>
      </div>
      <input class="buscador" type="search" placeholder="Apellido, nombre o nº de certificado" value="${esc(q)}" autocomplete="off">
      <div class="segmentos filtro">
        <button class="seg ${f === 'pendientes' ? 'activo' : ''}" data-b="pendientes">Pendientes (${pendientes})</button>
        <button class="seg ${f === 'todas' ? 'activo' : ''}" data-b="todas">Todas (${total.length})</button>
      </div>
      <ul class="lista-fam"></ul>`;
    pintarLista();
    const input = hoja.querySelector('.buscador');
    input.addEventListener('input', () => { q = input.value; pintarLista(); });

    hoja.onclick = (e) => {
      const b = e.target.closest('[data-b]');
      if (!b) return;
      if (b.dataset.b === 'cerrar') return alCerrar ? alCerrar() : ctx.cerrar();
      if (b.dataset.b === 'pendientes' || b.dataset.b === 'todas') {
        f = b.dataset.b;
        hoja.querySelectorAll('.filtro .seg').forEach((s) => s.classList.toggle('activo', s.dataset.b === f));
        return pintarLista();
      }
      if (b.dataset.b === 'elegir') {
        const fam = E().porUidFam.get(b.dataset.uid);
        const volver = () => panelBuscar({ titulo: tit, alElegir, alCerrar, filtro: f, texto: q });
        return alElegir ? alElegir(fam) : fichaFamilia(fam, volver);
      }
      return undefined;
    };
  }

  // ---------- Ficha de una familia (desde el listado general) ----------

  function fichaFamilia(fam, volver) {
    const hoja = ctx.hoja();
    const est = estadoFamilia(fam);
    const integ = E().integrantes.get(String(fam.properties.nro_certificado || '')) || [];
    hoja.className = 'hoja abierta';
    hoja.innerHTML = `
      <div class="hoja-cab">
        <div class="hoja-tit"><h2>${esc(nombreFamilia(fam))}</h2>
          <span class="estado-chip ${est === 'Pendiente' ? 'no' : 'ok'}">${esc(est)}</span></div>
        <button class="btn-icono btn-icono-chico" data-x="volver" aria-label="Volver">✕</button>
      </div>
      <div class="hoja-sub">${esc([fam.properties.nro_certificado, est === ESTADOS.UBICADA ? dondeEsta(fam) : ''].filter(Boolean).join(' · '))}</div>
      <div class="acciones">
        ${est === ESTADOS.UBICADA
          ? '<button class="btn btn-chico btn-sec" data-x="ver">📍 Ver en el mapa</button>'
          : '<button class="btn btn-chico btn-ok" data-x="ubicar">📍 Ubicar en el mapa</button>'}
        ${est === 'Pendiente' ? `
          <button class="btn btn-chico btn-sec" data-x="mudo">Se mudó</button>
          <button class="btn btn-chico btn-sec" data-x="noenc">No encontrada</button>`
          : est !== ESTADOS.UBICADA ? '<button class="btn btn-chico btn-sec" data-x="pendiente">Volver a pendiente</button>' : ''}
      </div>
      ${integ.length ? `<h3>Integrantes (${integ.length})</h3><div class="fam-integ">${integ.map(esc).join('<br>')}</div>` : ''}`;
    hoja.onclick = async (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (!x) return;
      if (x === 'volver') return volver();
      if (x === 'ubicar') return ctx.ubicarEnMapa(fam);
      if (x === 'ver') {
        const edif = E().porUid.get(`${E().barrio.id}/edificaciones/${fam.properties.id_edificacion}`);
        return edif ? ctx.irA(edif) : toast('No encontré la vivienda en el mapa');
      }
      if (x === 'mudo') await marcar(fam, ESTADOS.MUDO);
      if (x === 'noenc') await marcar(fam, ESTADOS.NO_ENC);
      if (x === 'pendiente') await marcar(fam, '');
      return fichaFamilia(fam, volver);
    };
  }

  // ---------- Familia nueva (no está en el listado) ----------

  function formNueva(edif) {
    const hoja = ctx.hoja();
    const n = Number(edif.properties.nro_total_viviendas) || 1;
    hoja.className = 'hoja abierta hoja-form';
    hoja.innerHTML = `
      <div class="hoja-cab"><div class="hoja-tit"><h2>Familia nueva</h2></div>
        <button class="btn-icono btn-icono-chico" data-n="cancelar" aria-label="Cancelar">✕</button></div>
      <form class="form" novalidate>
        <label class="campo"><span class="campo-et">Apellido y nombre de la persona responsable</span>
          <input id="n-nombre" type="text" autocomplete="off"></label>
        <label class="campo campo-corto"><span class="campo-et">Cantidad de integrantes</span>
          <input id="n-cant" type="number" inputmode="numeric" min="1"></label>
        ${n > 1 ? `<label class="campo campo-corto"><span class="campo-et">Vivienda (de ${n})</span>
          <input id="n-viv" type="text" autocomplete="off"></label>` : ''}
        <label class="campo"><span class="campo-et">Observaciones</span>
          <input id="n-obs" type="text" autocomplete="off"></label>
        <p class="ayuda">Cargá solo lo necesario: no hace falta DNI ni teléfono.</p>
      </form>
      <div class="form-pie">
        <button class="btn btn-sec" data-n="cancelar">Cancelar</button>
        <button class="btn btn-ok" data-n="guardar">Guardar</button>
      </div>`;
    hoja.querySelector('#n-nombre').focus();
    hoja.onclick = async (e) => {
      const acc = e.target.closest('[data-n]')?.dataset.n;
      if (acc === 'cancelar') return panelVivienda(edif);
      if (acc !== 'guardar') return undefined;
      const nombre = hoja.querySelector('#n-nombre').value.trim();
      if (!nombre) { toast('Falta el nombre de la persona responsable'); return undefined; }
      const fam = await crearFamilia(E().barrio.id, {
        apellido_nombre_responsable: nombre,
        cant_integrantes: Number(hoja.querySelector('#n-cant').value) || null,
        nro_vivienda: hoja.querySelector('#n-viv')?.value.trim() || '-',
        observaciones: hoja.querySelector('#n-obs').value.trim() || '-',
        id_edificacion: edif.id,
        estado_familia: ESTADOS.UBICADA,
        origen: 'Nueva (relevada en territorio)',
        validado: SI,
      });
      E().familias.push(fam);
      ctx.refrescar();
      toast('Familia nueva guardada ✓', 1800);
      return panelVivienda(edif);
    };
  }

  return { panelVivienda, panelBuscar, ubicar, estadoFamilia, nombreFamilia };
}
