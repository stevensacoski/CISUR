// Pantalla de mapa: imagen satelital offline + capas del barrio coloreadas
// según estén validadas (verde), sin validar (rojo) o con aviso (amarillo).
// Desde la ficha de cada elemento se valida, se cargan datos, se edita la forma, se elimina o se une.

import { obtenerBarrio, obtenerCapa, obtenerTabla, obtenerFamilias, listarImagenes } from './db.js';
import { moduloFamilias, esVivienda } from './familias.js';
import {
  CAPAS, CAPAS_MAPA, esValidado, etiqueta, titulo, NOMBRES_CAMPO, CAMPOS_OCULTOS,
  FORMULARIOS, aFormulario, desdeFormulario,
} from './modelo.js';
import {
  padreSinValidar, nombrePadre, cambiarValidacion, guardarAtributos,
  guardarGeometria, crearElemento, eliminar, cambiarPadre, actualizarFamilia,
} from './edicion.js';
import {
  peorSuperposicion, fueraDe, unir, armarPoligonal, centro, contiene, area, metros2,
} from './geometria.js';
import { editor } from './editor.js';
import { abrirMBTiles, cerrarMBTiles, registrarProtocolo } from './mbtiles.js';
import { esc, fechaLegible, toast, confirmar } from './ui.js';

const maplibregl = window.maplibregl;
const ROJO = '#e53935';
const VERDE = '#2fb344';
const AMARILLO = '#ffc400';
const OSCURO = '#111';
const FUENTE = ['Open Sans Semibold'];

// Capas "padre" de cada capa (para contexto y para ajustar puntos al dibujar).
const PADRE = { barrios: null, manzanas: 'barrios', terrenos: 'manzanas', edificaciones: 'terrenos', calles: null };
const HIJA = { barrios: 'manzanas', manzanas: 'terrenos', terrenos: 'edificaciones' };
const CAMPO_PADRE = { manzanas: 'id_renabap', terrenos: 'id_manzana', edificaciones: 'id_terreno' };

let mapa = null;
let imagenAbierta = null;
let estado = null; // datos del barrio abierto
let fam = null; // módulo de familias

// Índices de familias y "punto verde" de las viviendas con familias ubicadas.
function indexarFamilias() {
  estado.familias = estado.familias.filter((f) => !f.eliminado);
  estado.porUidFam = new Map(estado.familias.map((f) => [f.uid, f]));
  estado.familiasPorEdif = new Map();
  for (const f of estado.familias) {
    const k = String(f.properties.id_edificacion || '').trim();
    if (!k) continue;
    if (!estado.familiasPorEdif.has(k)) estado.familiasPorEdif.set(k, []);
    estado.familiasPorEdif.get(k).push(f);
  }
}

function puntosFamilias() {
  const features = [];
  for (const [id, fs] of estado.familiasPorEdif) {
    const edif = estado.porUid.get(`${estado.barrio.id}/edificaciones/${id}`);
    const c = edif && centro(edif.geometry);
    if (c) features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: { n: fs.length } });
  }
  return { type: 'FeatureCollection', features };
}

function refrescarFamilias() {
  indexarFamilias();
  mapa?.getSource('fam-ptos')?.setData(puntosFamilias());
}

export function cerrarMapa() {
  if (mapa) { mapa.remove(); mapa = null; }
  if (imagenAbierta) { cerrarMBTiles(imagenAbierta); imagenAbierta = null; }
  estado = null;
}

function cajaFs(features) {
  let minx = Infinity; let miny = Infinity; let maxx = -Infinity; let maxy = -Infinity;
  const rec = (c) => {
    if (typeof c[0] === 'number') {
      if (c[0] < minx) minx = c[0]; if (c[0] > maxx) maxx = c[0];
      if (c[1] < miny) miny = c[1]; if (c[1] > maxy) maxy = c[1];
    } else c.forEach(rec);
  };
  features.forEach((f) => f.geometry && rec(f.geometry.coordinates));
  return Number.isFinite(minx) ? [[minx, miny], [maxx, maxy]] : null;
}

function coleccion(capa, lista) {
  return {
    type: 'FeatureCollection',
    features: lista.filter((f) => f.geometry && !f.eliminado).map((f) => ({
      type: 'Feature',
      geometry: f.geometry,
      properties: {
        ...f.properties,
        _uid: f.uid,
        _val: esValidado(f.properties.validado),
        _aviso: f.aviso ? 1 : 0,
        _label: etiqueta(capa, f.properties),
      },
    })),
  };
}

function refrescarCapa(capa) {
  mapa.getSource(capa)?.setData(coleccion(capa, estado.listas[capa]));
}

// Rearma los índices (después de crear, eliminar o unir).
function reindexar() {
  const L = estado.listas;
  for (const k of Object.keys(L)) L[k] = L[k].filter((f) => !f.eliminado);
  estado.porUid = new Map(Object.values(L).flat().map((f) => [f.uid, f]));
  estado.idx = {
    barrio: L.barrios[0] || null,
    manzanas: new Map(L.manzanas.map((f) => [f.id, f])),
    terrenos: new Map(L.terrenos.map((f) => [f.id, f])),
  };
  estado.hijos = { terrenos: new Map(), edificaciones: new Map() };
  for (const t of L.terrenos) {
    const k = t.properties.id_manzana;
    if (!estado.hijos.terrenos.has(k)) estado.hijos.terrenos.set(k, []);
    estado.hijos.terrenos.get(k).push(t);
  }
  for (const e of L.edificaciones) {
    const k = e.properties.id_terreno;
    if (!estado.hijos.edificaciones.has(k)) estado.hijos.edificaciones.set(k, []);
    estado.hijos.edificaciones.get(k).push(e);
  }
}

const colorVal = ['case', ['==', ['get', '_aviso'], 1], AMARILLO, ['get', '_val'], VERDE, ROJO];

function estilo(img) {
  const sources = {};
  const layers = [{ id: 'fondo', type: 'background', paint: { 'background-color': '#2b2f33' } }];
  if (img) {
    sources.sat = {
      type: 'raster',
      tiles: [`mbtiles://${encodeURIComponent(img.key)}/{z}/{x}/{y}`],
      tileSize: 256,
      minzoom: img.meta.minzoom,
      maxzoom: img.meta.maxzoom,
      ...(img.meta.bounds ? { bounds: img.meta.bounds } : {}),
    };
    layers.push({ id: 'sat', type: 'raster', source: 'sat' });
  }
  return {
    version: 8,
    // (armado a mano: new URL() codificaría las llaves de {fontstack} y {range})
    glyphs: `${new URL('../fonts/', import.meta.url).href}{fontstack}/{range}.pbf`,
    sources,
    layers,
  };
}

function agregarCapas() {
  for (const capa of CAPAS_MAPA) {
    mapa.addSource(capa, { type: 'geojson', data: coleccion(capa, estado.listas[capa]) });
  }
  const L = (def) => mapa.addLayer(def);

  // Contexto (contornos oscuros de las capas "padre").
  L({ id: 'manzanas-ctx', type: 'line', source: 'manzanas', paint: { 'line-color': OSCURO, 'line-width': 2 } });
  L({ id: 'terrenos-ctx', type: 'line', source: 'terrenos', paint: { 'line-color': OSCURO, 'line-width': 1.2 } });

  // Capas activas (relleno y borde según validación).
  for (const capa of ['barrios', 'manzanas', 'terrenos', 'edificaciones']) {
    L({ id: `${capa}-relleno`, type: 'fill', source: capa, paint: { 'fill-color': colorVal, 'fill-opacity': capa === 'barrios' ? 0.18 : 0.38 } });
    L({ id: `${capa}-borde`, type: 'line', source: capa, paint: { 'line-color': colorVal, 'line-width': capa === 'edificaciones' ? 1.5 : capa === 'barrios' ? 3 : 2.2 } });
  }
  L({
    id: 'calles-linea', type: 'line', source: 'calles',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': colorVal, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 3, 19, 9], 'line-opacity': 0.85 },
  });

  // Contorno del barrio como referencia cuando se trabaja en otras capas.
  L({ id: 'barrio-ctx', type: 'line', source: 'barrios', paint: { 'line-color': '#ffd54f', 'line-width': 2.5, 'line-dasharray': [3, 2] } });

  // Selección.
  for (const capa of CAPAS_MAPA) {
    L({
      id: `${capa}-sel`, type: 'line', source: capa, filter: ['==', ['get', '_uid'], ''],
      paint: { 'line-color': '#00e5ff', 'line-width': capa === 'calles' ? 6 : 4 },
    });
  }

  // Punto verde: viviendas con familias ubicadas (con la cantidad).
  mapa.addSource('fam-ptos', { type: 'geojson', data: puntosFamilias() });
  L({ id: 'fam-ptos', type: 'circle', source: 'fam-ptos', minzoom: 16, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 4, 19, 9], 'circle-color': '#00e676',
    'circle-stroke-color': '#003d1a', 'circle-stroke-width': 1.5 } });
  L({ id: 'fam-txt', type: 'symbol', source: 'fam-ptos', minzoom: 18.5, filter: ['>', ['get', 'n'], 1],
    layout: { 'text-field': ['to-string', ['get', 'n']], 'text-font': FUENTE, 'text-size': 11, 'text-allow-overlap': true },
    paint: { 'text-color': '#003d1a' } });

  // Números / nombres.
  const minZoom = { barrios: 0, manzanas: 15, terrenos: 17.5, edificaciones: 18.5, calles: 16 };
  for (const capa of CAPAS_MAPA) {
    L({
      id: `${capa}-txt`, type: 'symbol', source: capa, minzoom: minZoom[capa],
      layout: {
        'text-field': ['get', '_label'], 'text-font': FUENTE,
        'text-size': capa === 'barrios' ? 20 : capa === 'manzanas' ? 18 : 13,
        ...(capa === 'calles' ? { 'symbol-placement': 'line' } : {}),
        'text-allow-overlap': capa !== 'calles',
      },
      paint: { 'text-color': '#fff', 'text-halo-color': '#000', 'text-halo-width': 1.6 },
    });
  }
}

// Qué se ve según la capa activa: la activa en color, las "padre" como contorno.
const VISIBLES = {
  barrios: ['barrios-relleno', 'barrios-borde', 'barrios-txt', 'barrios-sel', 'manzanas-ctx'],
  manzanas: ['barrio-ctx', 'manzanas-relleno', 'manzanas-borde', 'manzanas-txt', 'manzanas-sel'],
  terrenos: ['barrio-ctx', 'manzanas-ctx', 'terrenos-relleno', 'terrenos-borde', 'terrenos-txt', 'terrenos-sel'],
  edificaciones: ['barrio-ctx', 'manzanas-ctx', 'terrenos-ctx', 'edificaciones-relleno', 'edificaciones-borde', 'edificaciones-txt', 'edificaciones-sel', 'fam-ptos', 'fam-txt'],
  calles: ['barrio-ctx', 'manzanas-ctx', 'calles-linea', 'calles-txt', 'calles-sel'],
};
const TODAS = [...new Set(Object.values(VISIBLES).flat())];

function activarCapa(capa) {
  estado.activa = capa;
  for (const id of TODAS) {
    mapa.setLayoutProperty(id, 'visibility', VISIBLES[capa].includes(id) ? 'visible' : 'none');
  }
  document.querySelectorAll('.chip-capa').forEach((b) => b.classList.toggle('activo', b.dataset.capa === capa));
  document.getElementById('nuevo').hidden = capa === 'barrios';
  document.getElementById('btn-familias').hidden = capa !== 'edificaciones';
  seleccionar(null);
}

function marcarSeleccion(uids) {
  for (const capa of CAPAS_MAPA) {
    mapa.setFilter(`${capa}-sel`, ['in', ['get', '_uid'], ['literal', uids]]);
  }
}

function seleccionar(f, { abierta = false } = {}) {
  estado.seleccion = f;
  marcarSeleccion(f ? [f.uid] : []);
  const hoja = document.getElementById('hoja');
  if (!f) { hoja.hidden = true; hoja.innerHTML = ''; hoja.onclick = null; return; }
  mostrarFicha(f, abierta);
}

// Si el elemento quedó tapado por la ficha, mueve el mapa para que se vea.
function asegurarVisible(f) {
  const hoja = document.getElementById('hoja');
  const b = cajaFs([f]);
  if (!b) return;
  const alto = mapa.getContainer().clientHeight;
  const libre = alto - hoja.offsetHeight;
  const c = mapa.project([(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2]);
  if (c.y > libre - 30) mapa.panBy([0, c.y - libre / 2], { duration: 300 });
}

// ---------- Ficha de un elemento (compacta, con "Más") ----------

function filaCampo(k, v) {
  if (CAMPOS_OCULTOS.has(k) || k.startsWith('_')) return '';
  const val = (v === null || v === undefined || v === '') ? '—' : v;
  return `<tr><th>${esc(NOMBRES_CAMPO[k] || k)}</th><td>${esc(val)}</td></tr>`;
}

function ruta(f) {
  const p = f.properties;
  const out = [];
  if (f.capa === 'terrenos' || f.capa === 'edificaciones') {
    const terreno = f.capa === 'edificaciones' ? estado.idx.terrenos.get(p.id_terreno) : f;
    const manzana = terreno ? estado.idx.manzanas.get(terreno.properties.id_manzana) : null;
    if (manzana) out.push(titulo('manzanas', manzana.properties));
    if (f.capa === 'edificaciones' && terreno) out.push(titulo('terrenos', terreno.properties));
  }
  return out.join(' › ');
}

function resumen(f) {
  const p = f.properties;
  if (f.capa === 'barrios') {
    const ms = estado.listas.manzanas;
    return `${ms.filter((m) => esValidado(m.properties.validado)).length}/${ms.length} manzanas validadas`;
  }
  if (f.capa === 'manzanas') {
    const ts = estado.hijos.terrenos.get(p.id_manzana) || [];
    return `${ts.filter((t) => esValidado(t.properties.validado)).length}/${ts.length} terrenos validados`;
  }
  if (f.capa === 'terrenos') {
    const es = estado.hijos.edificaciones.get(p.id_terreno) || [];
    return `${es.filter((e) => esValidado(e.properties.validado)).length}/${es.length} edificaciones validadas`;
  }
  if (f.capa === 'edificaciones') {
    const n = (estado.familiasPorEdif.get(String(p.id_edificacion)) || []).length;
    return `${p.tipo_edificacion && p.tipo_edificacion !== '-' ? p.tipo_edificacion : 'Sin uso'} · ${n} ${n === 1 ? 'familia' : 'familias'}`;
  }
  return '';
}

const editable = (f) => !padreSinValidar(f, estado.idx) && !esValidado(f.properties.validado);

function mostrarFicha(f, abierta) {
  const hoja = document.getElementById('hoja');
  const p = f.properties;
  const val = esValidado(p.validado);
  const bloqueo = padreSinValidar(f, estado.idx);
  const sub = [ruta(f), resumen(f)].filter(Boolean).join(' · ');

  let acciones;
  if (bloqueo) {
    acciones = `
      <div class="candado">🔒 Primero validá ${esc(nombrePadre(bloqueo))}
        <button class="btn btn-chico btn-sec" data-acc="ir-padre">${bloqueo.capa === 'barrios' ? 'Validar barrio' : 'Ir'}</button>
      </div>`;
  } else if (val) {
    acciones = '<div class="acciones"><button class="btn btn-chico btn-sec" data-acc="desvalidar">Desvalidar para editar</button></div>';
  } else {
    acciones = `<div class="acciones">
      <button class="btn btn-chico btn-sec" data-acc="editar">✎ Datos</button>
      <button class="btn btn-chico btn-sec" data-acc="forma">⬠ Forma</button>
      ${f.capa !== 'barrios' ? '<button class="btn btn-chico btn-borrar" data-acc="eliminar">🗑 Eliminar</button>' : ''}
      <button class="btn btn-chico btn-ok" data-acc="validar">✓ Validar</button>
    </div>`;
  }

  let extra = '';
  if (abierta) {
    let familias = '';
    if (f.capa === 'edificaciones') {
      const fs = estado.familiasPorEdif.get(String(p.id_edificacion)) || [];
      familias = `<h3>Familias en esta vivienda</h3>${fs.length
        ? `<ul class="lista-simple">${fs.map((x) => `<li>${esc(x.properties.apellido_nombre_responsable || x.properties.nro_certificado)}<small>${esc(x.properties.nro_certificado || 'Nueva')}</small></li>`).join('')}</ul>`
        : '<p class="vacio-chico">Ninguna asignada.</p>'}`;
    }
    const superficie = f.geometry && f.capa !== 'calles' ? `<tr><th>Superficie</th><td>${metros2(area(f.geometry))}</td></tr>` : '';
    extra = `<div class="hoja-detalle">${familias}
      <h3>Datos</h3>
      <table class="tabla-datos">${superficie}${Object.entries(p).map(([k, v]) => filaCampo(k, v)).join('')}</table></div>`;
  }

  hoja.className = `hoja${abierta ? ' abierta' : ''}`;
  hoja.innerHTML = `
    <div class="hoja-cab">
      <div class="hoja-tit">
        <h2>${esc(titulo(f.capa, p))}</h2>
        <span class="estado-chip ${val ? 'ok' : 'no'}">${val ? 'Validado' : 'Sin validar'}</span>
        ${esValidado(p.modificado) ? '<span class="estado-chip mod">Modificado</span>' : ''}
        ${f.nuevo ? '<span class="estado-chip mod">Nuevo</span>' : ''}
      </div>
      <button class="btn-icono btn-icono-chico" data-acc="cerrar" aria-label="Cerrar">✕</button>
    </div>
    ${sub ? `<div class="hoja-sub">${esc(sub)}</div>` : ''}
    ${f.aviso ? `<div class="hoja-aviso">⚠ ${esc(f.aviso)}</div>` : ''}
    ${acciones}
    ${f.capa === 'edificaciones' && !bloqueo && esVivienda(f) ? `<button class="btn btn-chico btn-sec btn-familias" data-acc="familias">👪 Familias (${(estado.familiasPorEdif.get(String(f.id)) || []).length})</button>` : ''}
    <button class="ver-mas" data-acc="mas">${abierta ? 'Menos ▴' : 'Más ▾'}</button>
    ${extra}`;
  hoja.hidden = false;
  hoja.onclick = (e) => accion(e.target.closest('[data-acc]')?.dataset.acc, f, abierta);
  if (!abierta) asegurarVisible(f);
}

async function accion(acc, f, abierta) {
  if (!acc) return;
  if (acc === 'cerrar') return seleccionar(null);
  if (acc === 'mas') return mostrarFicha(f, !abierta);
  if (acc === 'editar') return mostrarFormulario(f);
  if (acc === 'forma') return editarForma(f);
  if (acc === 'eliminar') return eliminarElemento(f);
  if (acc === 'unir') return iniciarUnion(f);
  if (acc === 'familias') return fam.panelVivienda(f);
  if (acc === 'ir-padre') {
    const padre = padreSinValidar(f, estado.idx);
    if (!padre) return mostrarFicha(f, abierta);
    if (padre.capa === 'barrios') {
      const ok = await confirmar(`¿Validar el barrio ${estado.barrio.nombre}? Confirmá que es el barrio correcto.`, { si: 'Validar barrio' });
      if (!ok) return;
      await cambiarValidacion(padre, true, estado.idx);
      refrescarCapa('barrios');
      toast('Barrio validado');
      return mostrarFicha(f, abierta);
    }
    activarCapa(padre.capa);
    return seleccionar(padre);
  }
  if (acc === 'validar' || acc === 'desvalidar') {
    const validar = acc === 'validar';
    if (!validar) {
      const ok = await confirmar(`¿Desvalidar ${titulo(f.capa, f.properties).toLowerCase()} para volver a editarlo?`, { si: 'Desvalidar' });
      if (!ok) return;
    }
    const hecho = await cambiarValidacion(f, validar, estado.idx);
    if (!hecho) { toast('Primero hay que validar lo que lo contiene'); return; }
    refrescarCapa(f.capa);
    toast(validar ? 'Validado ✓' : 'Desvalidado', 1800);
    return mostrarFicha(f, abierta);
  }
}

// ---------- Formulario de datos ----------

function campoHTML(def, v) {
  const val = v[def.campo] ?? '';
  const id = `c-${def.campo}`;
  if (def.tipo === 'opciones') {
    const opciones = [...def.opciones];
    if (val && val !== '-' && !opciones.includes(val)) opciones.unshift(val); // no perder valores viejos
    const botones = opciones.map((o) => `<button type="button" class="seg${o === val ? ' activo' : ''}" data-valor="${esc(o)}">${esc(o)}</button>`).join('');
    if (def.fila) {
      return `<div class="campo campo-fila" data-campo="${def.campo}"><span class="campo-et">${esc(def.etiqueta)}</span><div class="segmentos">${botones}</div></div>`;
    }
    return `<div class="campo" data-campo="${def.campo}"><span class="campo-et">${esc(def.etiqueta)}</span><div class="segmentos envolver">${botones}</div></div>`;
  }
  const tipo = def.tipo === 'numero' ? 'number' : 'text';
  return `<label class="campo${def.corto ? ' campo-corto' : ''}" data-campo="${def.campo}"><span class="campo-et">${esc(def.etiqueta)}</span>
    <input id="${id}" type="${tipo}" ${tipo === 'number' ? `inputmode="numeric" min="${def.min ?? 0}"` : ''} value="${esc(val)}" autocomplete="off"></label>`;
}

function mostrarFormulario(f) {
  const hoja = document.getElementById('hoja');
  const defs = FORMULARIOS[f.capa];
  const v = aFormulario(f.capa, f.properties);

  const pintar = () => {
    const scroll = hoja.querySelector('.form')?.scrollTop || 0; // no perder la posición al redibujar
    hoja.className = 'hoja abierta hoja-form';
    hoja.innerHTML = `
      <div class="hoja-cab">
        <div class="hoja-tit"><h2>${esc(titulo(f.capa, f.properties))}</h2></div>
        <button class="btn-icono btn-icono-chico" data-acc="cancelar" aria-label="Cancelar">✕</button>
      </div>
      <form class="form" novalidate>
        ${defs.filter((d) => !d.si || d.si(v)).map((d) => campoHTML(d, v)).join('')}
      </form>
      <div class="form-pie">
        <button class="btn btn-sec" data-acc="cancelar">Cancelar</button>
        <button class="btn btn-sec" data-acc="guardar">Guardar</button>
        <button class="btn btn-ok" data-acc="guardar-validar">Guardar y validar</button>
      </div>`;
    hoja.querySelector('.form').scrollTop = scroll;
  };
  const leerInputs = () => {
    hoja.querySelectorAll('input[id^="c-"]').forEach((i) => { v[i.id.slice(2)] = i.value; });
  };
  pintar();
  hoja.hidden = false;

  hoja.onclick = async (e) => {
    const seg = e.target.closest('.seg');
    if (seg) {
      leerInputs();
      const campo = seg.closest('[data-campo]').dataset.campo;
      v[campo] = v[campo] === seg.dataset.valor ? '' : seg.dataset.valor; // tocar de nuevo = borrar
      pintar(); // vuelve a dibujar porque pueden aparecer/desaparecer campos
      return;
    }
    const acc = e.target.closest('[data-acc]')?.dataset.acc;
    if (!acc) return;
    if (acc === 'cancelar') return mostrarFicha(f, false);
    leerInputs();
    const cambio = await guardarAtributos(f, desdeFormulario(f.capa, v));
    if (acc === 'guardar-validar') await cambiarValidacion(f, true, estado.idx);
    refrescarCapa(f.capa);
    toast(acc === 'guardar-validar' ? 'Guardado y validado ✓' : (cambio ? 'Guardado' : 'Listo'), 1800);
    mostrarFicha(f, false);
  };
}

// ---------- Ajuste a puntos cercanos ("snap") ----------

function crearSnap(excluir) {
  const capas = [estado.activa, PADRE[estado.activa], HIJA[estado.activa]].filter(Boolean);
  let cache = null;
  const candidatos = () => {
    const b = mapa.getBounds();
    const clave = b.toArray().flat().join(',');
    if (cache && cache.clave === clave) return cache.puntos;
    const puntos = [];
    const rec = (c) => {
      if (typeof c[0] === 'number') { if (b.contains(c)) puntos.push(c); } else c.forEach(rec);
    };
    for (const capa of capas) {
      for (const f of estado.listas[capa]) if (f !== excluir && f.geometry) rec(f.geometry.coordinates);
    }
    cache = { clave, puntos };
    return puntos;
  };
  return (lngLat) => {
    const p = mapa.project(lngLat);
    let mejor = null; let dMin = 14; // píxeles
    for (const c of candidatos()) {
      const q = mapa.project(c);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < dMin) { dMin = d; mejor = c; }
    }
    return mejor ? [...mejor] : null;
  };
}

// ---------- Controles de superposición (25%) ----------

function controlar(capa, geom, excluir, padre) {
  if (capa === 'calles' || capa === 'barrios') return null;
  const msgs = [];
  const vecinos = estado.listas[capa].filter((x) => x !== excluir && x.geometry).map((x) => ({ f: x, geom: x.geometry }));
  const peor = peorSuperposicion(geom, vecinos);
  if (peor) msgs.push(`Se pisa un ${Math.round(peor.pct * 100)}% con ${titulo(capa, peor.f.properties).toLowerCase()}.`);
  if (padre && padre.capa !== 'barrios') {
    const fuera = fueraDe(geom, padre.geometry);
    if (fuera) msgs.push(`Queda un ${Math.round(fuera.pct * 100)}% fuera de ${titulo(padre.capa, padre.properties).toLowerCase()}.`);
  }
  return msgs.length ? msgs.join(' ') : null;
}

// Pide confirmación para guardar una forma: si hay superposición, cartel "Corregir / Guardar igual";
// si no, doble validación normal. Devuelve { ok, aviso }.
async function confirmarForma(capa, geom, excluir, padre, pregunta) {
  const problema = controlar(capa, geom, excluir, padre);
  if (problema) {
    const igual = await confirmar(`⚠ ${problema} Revisalo antes de guardar.`, { si: 'Guardar igual', no: 'Corregir', alerta: true });
    return { ok: igual, aviso: igual ? problema : null };
  }
  return { ok: await confirmar(pregunta, { si: 'Guardar', no: 'Seguir editando' }), aviso: null };
}

function padreDeElemento(f) {
  if (f.capa === 'manzanas') return estado.idx.barrio;
  if (f.capa === 'terrenos') return estado.idx.manzanas.get(f.properties.id_manzana) || null;
  if (f.capa === 'edificaciones') return estado.idx.terrenos.get(f.properties.id_terreno) || null;
  return null;
}

// ---------- Editar forma ----------

function empezarEdicion() {
  estado.modo = 'editar';
  const hoja = document.getElementById('hoja');
  hoja.onclick = null;
  hoja.className = 'hoja hoja-editor';
  hoja.hidden = false;
  document.getElementById('nuevo').hidden = true;
  document.getElementById('btn-familias').hidden = true;
  return hoja;
}
function terminarEdicion() {
  estado.modo = null;
  document.getElementById('nuevo').hidden = estado.activa === 'barrios';
  document.getElementById('btn-familias').hidden = estado.activa !== 'edificaciones';
}

async function editarForma(f) {
  const hoja = empezarEdicion();
  const nombre = titulo(f.capa, f.properties);
  let geom = f.geometry;
  // "Unir con otros" se ofrece dentro de Forma (no para barrio ni calles).
  const extras = ['manzanas', 'terrenos', 'edificaciones'].includes(f.capa) ? [{ id: 'unir', texto: '⧉ Unir con otros' }] : [];
  for (;;) {
    geom = await editor(mapa, {
      barra: hoja, geom, modo: 'editar', tipo: f.geometry.type, snap: crearSnap(f), titulo: `Forma de ${nombre.toLowerCase()}`, extras,
    });
    if (geom && geom.extra === 'unir') { terminarEdicion(); return iniciarUnion(f); }
    if (!geom) { terminarEdicion(); return mostrarFicha(f, false); }
    const r = await confirmarForma(f.capa, geom, f, padreDeElemento(f), `¿Guardar la nueva forma de ${nombre.toLowerCase()}?`);
    if (!r.ok) continue; // vuelve a editar desde donde quedó
    await guardarGeometria(f, geom, r.aviso);
    refrescarCapa(f.capa);
    if (f.capa === 'edificaciones') refrescarFamilias(); // el punto verde sigue a la vivienda
    terminarEdicion();
    toast(r.aviso ? 'Guardado con aviso' : 'Forma guardada', 1800);
    return mostrarFicha(f, false);
  }
}

// ---------- Dibujar nuevo ----------

function buscarPadre(capa, geom) {
  if (capa === 'manzanas') return estado.idx.barrio;
  const c = centro(geom);
  if (!c) return null;
  if (capa === 'terrenos') return estado.listas.manzanas.find((m) => contiene(m.geometry, c)) || null;
  if (capa === 'edificaciones') return estado.listas.terrenos.find((t) => contiene(t.geometry, c)) || null;
  return null;
}

function propiedadesNuevas(capa, padre) {
  const b = estado.barrio.id;
  switch (capa) {
    case 'manzanas': return { id_renabap: b, manzana: null, letra_manzana: '-' };
    case 'terrenos': return { id_manzana: padre.id, terreno: null, letra_terreno: '-', direccion: '-', tipo_terreno: 'Edificado', tipo_no_edificado: '-' };
    case 'edificaciones': {
      const hermanas = estado.hijos.edificaciones.get(padre.id) || [];
      const max = Math.max(0, ...hermanas.map((e) => Number(e.properties.nro_edificacion) || 0));
      return {
        id_terreno: padre.id, nro_edificacion: max + 1, tipo_edificacion: 'Vivienda', nro_total_viviendas: 1,
        letra_nro_vivienda: '-', tipo_no_vivienda: '-', tipo_construccion: '-', alias: '-',
      };
    }
    case 'calles': return { id_renabap: b, nombre: 'Sin completar dato' };
    default: return {};
  }
}

async function elegirModoDibujo(capa) {
  if (capa === 'calles') return 'linea';
  const hoja = document.getElementById('hoja');
  hoja.className = 'hoja';
  hoja.hidden = false;
  hoja.innerHTML = `
    <div class="hoja-cab"><div class="hoja-tit"><h2>Nueva ${esc(CAPAS[capa].nombre.toLowerCase())}</h2></div>
      <button class="btn-icono btn-icono-chico" data-m="" aria-label="Cancelar">✕</button></div>
    <div class="acciones">
      <button class="btn btn-chico btn-sec" data-m="rectangulo">▭ Rectángulo (3 toques)</button>
      <button class="btn btn-chico btn-sec" data-m="poligono">⬠ Libre</button>
    </div>`;
  return new Promise((resolve) => {
    hoja.onclick = (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      hoja.onclick = null;
      resolve(b.dataset.m || null);
    };
  });
}

async function dibujarNuevo() {
  const capa = estado.activa;
  if (capa === 'barrios' || estado.modo) return;
  seleccionar(null);
  const modo = await elegirModoDibujo(capa);
  if (!modo) return seleccionar(null);
  const hoja = empezarEdicion();
  const nombre = CAPAS[capa].nombre.toLowerCase();
  let geom = null;
  let modoActual = modo;
  for (;;) {
    geom = await editor(mapa, {
      barra: hoja, geom, modo: geom ? 'editar' : modoActual,
      tipo: capa === 'calles' ? 'LineString' : 'MultiPolygon', snap: crearSnap(null), titulo: `Nueva ${nombre}`,
    });
    if (!geom) { terminarEdicion(); return seleccionar(null); }
    modoActual = 'editar';

    const padre = buscarPadre(capa, geom);
    if (CAMPO_PADRE[capa] && !padre) {
      const corregir = await confirmar(`La nueva ${nombre} no cae dentro de ${capa === 'edificaciones' ? 'ningún terreno' : 'ninguna manzana'}.`, { si: 'Corregir', no: 'Descartar' });
      if (corregir) continue;
      terminarEdicion(); return seleccionar(null);
    }
    if (padre && !esValidado(padre.properties.validado)) {
      const corregir = await confirmar(`Cae dentro de ${nombrePadre(padre)}, que todavía no está validad${padre.capa === 'barrios' ? 'o' : 'a'}. Validá${padre.capa === 'terrenos' ? 'lo' : 'la'} primero.`, { si: 'Corregir', no: 'Descartar' });
      if (corregir) continue;
      terminarEdicion(); return seleccionar(null);
    }
    const r = await confirmarForma(capa, geom, null, padre, `¿Guardar la nueva ${nombre}?`);
    if (!r.ok) continue;

    const f = await crearElemento({
      barrio: estado.barrio.id, capa, campoId: CAPAS[capa].campoId, geom, propiedades: propiedadesNuevas(capa, padre), aviso: r.aviso,
    });
    estado.listas[capa].push(f);
    reindexar();
    refrescarCapa(capa);
    terminarEdicion();
    toast(`Nueva ${nombre} creada. Completá sus datos.`, 2200);
    estado.seleccion = f;
    marcarSeleccion([f.uid]);
    return mostrarFormulario(f);
  }
}

// ---------- Ubicar una familia tocando la vivienda en el mapa ----------

function ubicarEnMapa(familia) {
  if (estado.activa !== 'edificaciones') activarCapa('edificaciones');
  estado.modo = 'ubicar';
  estado.ubicando = familia;
  marcarSeleccion([]);
  document.getElementById('nuevo').hidden = true;
  document.getElementById('btn-familias').hidden = true;
  const hoja = document.getElementById('hoja');
  hoja.className = 'hoja';
  hoja.hidden = false;
  hoja.innerHTML = `
    <div class="hoja-cab"><div class="hoja-tit"><h2>📍 ${esc(familia.properties.apellido_nombre_responsable || 'Familia')}</h2></div></div>
    <div class="hoja-sub">Tocá en el mapa la vivienda donde vive esta familia.</div>
    <div class="acciones"><button class="btn btn-chico btn-sec" data-u="cancelar">Cancelar</button></div>`;
  hoja.onclick = (e) => {
    if (e.target.closest('[data-u]')) { terminarUbicar(); seleccionar(null); }
  };
}

function terminarUbicar() {
  estado.ubicando = null;
  terminarEdicion();
}

async function tocarEnUbicar(edif) {
  if (!edif) return;
  const ok = await fam.ubicar(estado.ubicando, edif);
  if (!ok) return;
  terminarUbicar();
  estado.seleccion = edif;
  marcarSeleccion([edif.uid]);
  fam.panelVivienda(edif);
}

function irA(edif) {
  if (estado.activa !== 'edificaciones') activarCapa('edificaciones');
  const c = centro(edif.geometry);
  if (c) mapa.flyTo({ center: c, zoom: Math.max(mapa.getZoom(), 19), duration: 600 });
  seleccionar(edif);
}

// Si se elimina una vivienda, sus familias vuelven a quedar pendientes de ubicar.
async function liberarFamilias(edifs, motivo) {
  for (const e of edifs) {
    for (const f of estado.familiasPorEdif.get(String(e.id)) || []) {
      await actualizarFamilia(f, { id_edificacion: '', estado_familia: '', nro_vivienda: '-', validado: 'No' }, `desubicar (${motivo})`);
    }
  }
}

// ---------- Eliminar (doble confirmación) ----------

function descendientes(f) {
  if (f.capa === 'manzanas') {
    const ts = estado.hijos.terrenos.get(f.id) || [];
    return { terrenos: ts, edificaciones: ts.flatMap((t) => estado.hijos.edificaciones.get(t.id) || []) };
  }
  if (f.capa === 'terrenos') return { terrenos: [], edificaciones: estado.hijos.edificaciones.get(f.id) || [] };
  return { terrenos: [], edificaciones: [] };
}

async function eliminarElemento(f) {
  const nombre = titulo(f.capa, f.properties);
  const d = descendientes(f);
  const extra = [d.terrenos.length && `${d.terrenos.length} terrenos`, d.edificaciones.length && `${d.edificaciones.length} edificaciones`].filter(Boolean).join(' y ');
  const edifs = f.capa === 'edificaciones' ? [f] : d.edificaciones;
  const nFam = edifs.reduce((s, e) => s + (estado.familiasPorEdif.get(String(e.id)) || []).length, 0);
  const avisoFam = nFam ? ` ${nFam === 1 ? 'La familia ubicada' : `Las ${nFam} familias ubicadas`} ahí ${nFam === 1 ? 'vuelve' : 'vuelven'} a quedar pendiente${nFam === 1 ? '' : 's'}.` : '';
  const ok1 = await confirmar(`¿Eliminar ${nombre.toLowerCase()}?${extra ? ` También se eliminan ${extra} que tiene adentro.` : ''}${avisoFam}`, { si: 'Eliminar', peligro: true });
  if (!ok1) return;
  const ok2 = await confirmar(`Confirmá otra vez: ¿seguro que querés eliminar ${nombre.toLowerCase()}?`, { si: 'Sí, eliminar', peligro: true });
  if (!ok2) return;
  await liberarFamilias(edifs, `se eliminó la edificación`);
  for (const x of [...d.edificaciones, ...d.terrenos]) await eliminar(x, `eliminado junto con ${f.capa} ${f.id}`);
  await eliminar(f);
  reindexar();
  refrescarFamilias();
  for (const c of ['manzanas', 'terrenos', 'edificaciones', 'calles']) refrescarCapa(c);
  seleccionar(null);
  toast(`${nombre} eliminado`, 1800);
}

// ---------- Unir varios en uno (doble confirmación) ----------

function iniciarUnion(f) {
  estado.modo = 'union';
  estado.union = [f];
  document.getElementById('nuevo').hidden = true;
  pintarUnion();
}

function pintarUnion() {
  const hoja = document.getElementById('hoja');
  const [base] = estado.union;
  const n = estado.union.length;
  marcarSeleccion(estado.union.map((x) => x.uid));
  hoja.className = 'hoja';
  hoja.hidden = false;
  hoja.innerHTML = `
    <div class="hoja-cab"><div class="hoja-tit"><h2>Unir ${esc(CAPAS[base.capa].plural.toLowerCase())}</h2></div></div>
    <div class="hoja-sub">Tocá en el mapa los que querés unir a ${esc(titulo(base.capa, base.properties).toLowerCase())}. Elegidos: ${n}</div>
    <div class="acciones">
      <button class="btn btn-chico btn-sec" data-u="cancelar">Cancelar</button>
      <button class="btn btn-chico btn-ok" data-u="unir" ${n < 2 ? 'disabled' : ''}>Unir (${n})</button>
    </div>`;
  hoja.onclick = async (e) => {
    const u = e.target.closest('[data-u]')?.dataset.u;
    if (u === 'cancelar') { terminarEdicion(); seleccionar(base); }
    if (u === 'unir') await hacerUnion();
  };
}

function tocarEnUnion(f) {
  const [base] = estado.union;
  if (!f || f.capa !== base.capa) return;
  const i = estado.union.indexOf(f);
  if (i === 0) return;
  if (i > 0) { estado.union.splice(i, 1); return pintarUnion(); }
  if (!editable(f)) { toast(`${titulo(f.capa, f.properties)} no se puede editar (está validado o falta validar lo que lo contiene)`, 2500); return; }
  estado.union.push(f);
  pintarUnion();
}

async function hacerUnion() {
  const [base, ...otros] = estado.union;
  const plural = CAPAS[base.capa].plural.toLowerCase();
  let polis;
  try { polis = unir(estado.union.map((x) => x.geometry)); } catch (err) { toast('No se pudieron unir las formas'); return; }
  const separados = polis.length > 1 ? ' Ojo: no se tocan entre sí, va a quedar en partes separadas.' : '';
  const enUno = base.capa === 'terrenos' ? 'en uno solo' : 'en una sola';
  const ok1 = await confirmar(`¿Unir ${estado.union.length} ${plural} ${enUno}? Queda ${titulo(base.capa, base.properties).toLowerCase()}.${separados}`, { si: 'Unir' });
  if (!ok1) return;
  const ok2 = await confirmar('Confirmá otra vez la unión.', { si: 'Sí, unir' });
  if (!ok2) return;

  await guardarGeometria(base, armarPoligonal(polis, base.geometry.type), null);
  const hija = HIJA[base.capa];
  for (const o of otros) {
    if (hija && hija !== 'manzanas') {
      const hijos = (estado.hijos[hija].get(o.id) || []);
      for (const h of hijos) await cambiarPadre(h, CAMPO_PADRE[hija], base.id);
    }
    // Las familias de las viviendas que se unen pasan a la que queda.
    if (base.capa === 'edificaciones') {
      for (const f of estado.familiasPorEdif.get(String(o.id)) || []) {
        await actualizarFamilia(f, { id_edificacion: base.id }, 'ubicar');
      }
    }
    await eliminar(o, `unido a ${base.capa} ${base.id}`);
  }
  reindexar();
  refrescarFamilias();
  for (const c of ['manzanas', 'terrenos', 'edificaciones']) refrescarCapa(c);
  terminarEdicion();
  toast(`Unidos en ${titulo(base.capa, base.properties).toLowerCase()}`, 2000);
  seleccionar(base);
}

// ---------- Pantalla ----------

export async function abrirMapa(contenedor, barrioId) {
  const b = await obtenerBarrio(barrioId);
  if (!b) { location.hash = '#/'; return; }

  const listas = {};
  for (const capa of CAPAS_MAPA) listas[capa] = await obtenerCapa(barrioId, capa);
  const familias = await obtenerFamilias(barrioId);
  const integrantes = await obtenerTabla(barrioId, 'integrantes');
  const imagenes = await listarImagenes(barrioId);

  estado = { barrio: b, activa: 'manzanas', seleccion: null, modo: null, union: [], listas, familias, integrantes: new Map() };
  reindexar();
  indexarFamilias();
  for (const i of integrantes) {
    const k = String(i.nro_certificado || '');
    if (!estado.integrantes.has(k)) estado.integrantes.set(k, []);
    estado.integrantes.get(k).push(i.apellido_nombre);
  }
  fam = moduloFamilias({
    estado: () => estado,
    hoja: () => document.getElementById('hoja'),
    volverFicha: (edif) => seleccionar(edif),
    cerrar: () => seleccionar(null),
    irA,
    ubicarEnMapa,
    refrescar: refrescarFamilias,
  });
  const barrioOk = estado.idx.barrio && esValidado(estado.idx.barrio.properties.validado);

  contenedor.innerHTML = `
    <div class="pantalla-mapa">
      <header class="barra">
        <a class="btn-icono" href="#/barrio/${b.id}" aria-label="Volver">←</a>
        <div class="barra-titulo"><strong>${esc(b.nombre)}</strong><span>Mapa</span></div>
        ${imagenes.length > 1 ? `<select id="sel-imagen" class="sel-imagen" aria-label="Imagen satelital">
          ${imagenes.map((i, n) => `<option value="${n}">${i.meta.fecha ? fechaLegible(i.meta.fecha) : esc(i.nombre)}</option>`).join('')}
        </select>` : ''}
      </header>
      <nav class="chips">
        ${CAPAS_MAPA.map((c) => `<button class="chip-capa" data-capa="${c}">${c === 'barrios' ? 'Barrio' : CAPAS[c].plural}</button>`).join('')}
      </nav>
      <div class="mapa-caja">
        <div id="mapa" class="mapa"></div>
        <button id="centrar" class="flotante" aria-label="Ver todo el barrio" title="Ver todo el barrio">⤢</button>
        <button id="nuevo" class="flotante flotante-nuevo" aria-label="Dibujar nuevo" title="Dibujar nuevo">＋</button>
        <button id="btn-familias" class="flotante flotante-familias" aria-label="Familias" title="Buscar familias / pendientes" hidden>👪</button>
        <section id="hoja" class="hoja" hidden></section>
      </div>
    </div>`;

  registrarProtocolo(maplibregl);
  const img = imagenes[0] || null;
  if (img) { await abrirMBTiles(img.key, img.datos); imagenAbierta = img.key; }

  const limites = cajaFs(listas.barrios) || cajaFs(listas.manzanas);
  mapa = new maplibregl.Map({
    container: 'mapa',
    style: estilo(img),
    bounds: limites || undefined,
    fitBoundsOptions: { padding: 30 },
    maxZoom: 22,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  mapa.touchZoomRotate.disableRotation();
  window.pcMapa = mapa; // para depurar desde la consola
  mapa.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
  mapa.addControl(new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showAccuracyCircle: true,
  }), 'top-right');

  let listo = false;
  mapa.on('load', () => {
    agregarCapas();
    // Si el barrio no está validado, se empieza por ahí.
    activarCapa(barrioOk ? 'manzanas' : 'barrios');
    listo = true;
  });

  mapa.on('click', (e) => {
    if (!listo || estado.modo === 'editar') return;
    if (document.querySelector('.hoja-form')) return; // no cerrar un formulario a medio completar
    const capa = estado.activa;
    const ids = capa === 'calles' ? ['calles-linea'] : [`${capa}-relleno`];
    const pad = 8;
    const hits = mapa.queryRenderedFeatures([[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]], { layers: ids });
    const exactos = capa === 'calles' ? [] : mapa.queryRenderedFeatures(e.point, { layers: ids });
    const elegido = exactos[0] || hits[0];
    const f = elegido ? estado.porUid.get(elegido.properties._uid) : null;
    if (estado.modo === 'union') return tocarEnUnion(f);
    if (estado.modo === 'ubicar') return tocarEnUbicar(f);
    seleccionar(f);
  });

  for (const capa of CAPAS_MAPA) {
    const id = capa === 'calles' ? 'calles-linea' : `${capa}-relleno`;
    mapa.on('mouseenter', id, () => { if (!estado.modo) mapa.getCanvas().style.cursor = 'pointer'; });
    mapa.on('mouseleave', id, () => { if (!estado.modo) mapa.getCanvas().style.cursor = ''; });
  }

  document.querySelector('.chips').addEventListener('click', (e) => {
    const c = e.target.closest('.chip-capa')?.dataset.capa;
    if (!c || !listo) return;
    if (estado.modo) { toast('Terminá o cancelá lo que estás haciendo primero', 2000); return; }
    activarCapa(c);
  });
  document.getElementById('centrar').addEventListener('click', () => {
    if (limites) mapa.fitBounds(limites, { padding: 30 });
  });
  document.getElementById('nuevo').addEventListener('click', () => { if (listo) dibujarNuevo(); });
  document.getElementById('btn-familias').addEventListener('click', () => {
    if (!listo || estado.modo) return;
    seleccionar(null);
    if (!estado.familias.length) { toast('Este barrio no tiene listado de familias. Las familias nuevas se cargan desde cada vivienda.', 3500); return; }
    fam.panelBuscar({ titulo: 'Familias del barrio' });
  });
  document.getElementById('sel-imagen')?.addEventListener('change', async (e) => {
    const nueva = imagenes[Number(e.target.value)];
    await abrirMBTiles(nueva.key, nueva.datos);
    const anterior = imagenAbierta;
    imagenAbierta = nueva.key;
    mapa.removeLayer('sat');
    mapa.removeSource('sat');
    mapa.addSource('sat', estilo(nueva).sources.sat);
    mapa.addLayer({ id: 'sat', type: 'raster', source: 'sat' }, mapa.getStyle().layers[1]?.id);
    if (anterior && anterior !== nueva.key) cerrarMBTiles(anterior);
  });
}
