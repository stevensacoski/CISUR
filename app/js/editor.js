// Editor de formas sobre el mapa (funciona con el dedo y con el mouse).
//
// - Editar: arrastrar puntos; arrastrar un punto chico (mitad de un lado) agrega un punto;
//   tocar un punto lo elige y "Quitar punto" lo borra.
// - Dibujar: cada toque en el mapa agrega un punto (polígono o línea).
// - Rectángulo: 3 toques (dos esquinas de un lado y el fondo). Ideal para casas.
// Siempre se puede "Deshacer". El resultado se devuelve como geometría GeoJSON.

import { esc } from './ui.js';
import { rectangulo as calcRect, armarPoligonal } from './geometria.js';

const COLOR = '#ffeb3b';

// Pasa una geometría a "anillos" editables (sin el punto de cierre).
function aAnillos(geom) {
  const out = [];
  const add = (pts, parte, anillo, abierto) => out.push({
    parte, anillo, abierto, pts: abierto ? pts.map((p) => [...p]) : pts.slice(0, -1).map((p) => [...p]),
  });
  switch (geom.type) {
    case 'Polygon': geom.coordinates.forEach((r, j) => add(r, 0, j, false)); break;
    case 'MultiPolygon': geom.coordinates.forEach((p, i) => p.forEach((r, j) => add(r, i, j, false))); break;
    case 'LineString': add(geom.coordinates, 0, 0, true); break;
    case 'MultiLineString': geom.coordinates.forEach((l, i) => add(l, i, 0, true)); break;
    default: break;
  }
  return out;
}

function aGeometria(anillos, tipo) {
  if (tipo === 'LineString') return { type: 'LineString', coordinates: anillos[0].pts };
  if (tipo === 'MultiLineString') return { type: 'MultiLineString', coordinates: anillos.map((a) => a.pts) };
  const partes = [];
  for (const a of anillos) {
    if (!partes[a.parte]) partes[a.parte] = [];
    partes[a.parte][a.anillo] = [...a.pts, a.pts[0]];
  }
  return armarPoligonal(partes.filter(Boolean), tipo === 'Polygon' ? 'Polygon' : 'MultiPolygon');
}

const copia = (anillos) => anillos.map((a) => ({ ...a, pts: a.pts.map((p) => [...p]) }));

// opciones:
//   barra: elemento donde se dibujan los botones
//   geom: geometría a editar (null para dibujar)
//   modo: 'editar' | 'poligono' | 'linea' | 'rectangulo'
//   tipo: tipo GeoJSON del resultado ('MultiPolygon', 'LineString', ...)
//   snap(lngLat): devuelve [lon, lat] ajustado a un punto cercano, o null
//   titulo: texto de la barra
//   extras: [{ id, texto }] botones adicionales; al tocarlos se cancela la edición y se devuelve { extra: id }
export function editor(mapa, { barra, geom = null, modo = 'editar', tipo = 'MultiPolygon', snap = () => null, titulo = '', extras = [] }) {
  return new Promise((resolve) => {
    let anillos = geom ? aAnillos(geom) : [{ parte: 0, anillo: 0, abierto: modo === 'linea', pts: [] }];
    const historial = [];
    let sel = null; // { a: índice de anillo, i: índice de punto }
    let arrastre = null;
    let rect = []; // toques del rectángulo
    const dibujando = () => modo !== 'editar' && !(modo === 'rectangulo' && rect.length >= 3);
    const minimo = (a) => (a.abierto ? 2 : 3);

    // ----- capas temporales -----
    const vacio = { type: 'FeatureCollection', features: [] };
    mapa.addSource('ed-forma', { type: 'geojson', data: vacio });
    mapa.addSource('ed-puntos', { type: 'geojson', data: vacio });
    mapa.addLayer({ id: 'ed-relleno', type: 'fill', source: 'ed-forma', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': COLOR, 'fill-opacity': 0.25 } });
    mapa.addLayer({ id: 'ed-linea', type: 'line', source: 'ed-forma', paint: { 'line-color': COLOR, 'line-width': 2.5 } });
    mapa.addLayer({ id: 'ed-mitad', type: 'circle', source: 'ed-puntos', filter: ['==', ['get', 't'], 'm'], paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-opacity': 0.8, 'circle-stroke-color': '#333', 'circle-stroke-width': 1 } });
    mapa.addLayer({ id: 'ed-vertice', type: 'circle', source: 'ed-puntos', filter: ['==', ['get', 't'], 'v'], paint: {
      'circle-radius': ['case', ['get', 's'], 10, 7], 'circle-color': ['case', ['get', 's'], '#ff3d00', COLOR],
      'circle-stroke-color': '#000', 'circle-stroke-width': 1.5 } });
    // Zona de toque más grande que el punto visible (para el dedo).
    mapa.addLayer({ id: 'ed-toque', type: 'circle', source: 'ed-puntos', paint: { 'circle-radius': 18, 'circle-opacity': 0 } });

    function pintar() {
      const formas = [];
      const g = geomActual(true);
      if (g) formas.push({ type: 'Feature', geometry: g, properties: {} });
      const puntos = [];
      anillos.forEach((a, ai) => {
        a.pts.forEach((p, i) => {
          puntos.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: { t: 'v', a: ai, i, s: !!(sel && sel.a === ai && sel.i === i) } });
          const n = a.pts.length;
          const sig = i + 1 < n ? i + 1 : (a.abierto ? null : 0);
          if (sig !== null && n >= 2 && !dibujando()) {
            const q = a.pts[sig];
            puntos.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] }, properties: { t: 'm', a: ai, i } });
          }
        });
      });
      mapa.getSource('ed-forma').setData({ type: 'FeatureCollection', features: formas });
      mapa.getSource('ed-puntos').setData({ type: 'FeatureCollection', features: puntos });
      pintarBarra();
    }

    // Geometría para mostrar (parcial) o para devolver.
    function geomActual(parcial = false) {
      if (parcial) {
        const a = anillos[0];
        if (anillos.length === 1 && a.pts.length < minimo(a)) {
          return a.pts.length === 2 ? { type: 'LineString', coordinates: a.pts } : null;
        }
        if (dibujando() && !a.abierto) return { type: 'LineString', coordinates: [...a.pts, a.pts[0]] };
      }
      if (anillos.some((a) => a.pts.length < minimo(a))) return null;
      return aGeometria(anillos, tipo);
    }

    function guardarHistorial() { historial.push(copia(anillos)); if (historial.length > 50) historial.shift(); }

    function ayuda() {
      if (modo === 'rectangulo' && rect.length < 3) {
        return ['Tocá una esquina de la casa', 'Tocá la otra esquina del mismo lado', 'Tocá hasta dónde llega el fondo'][rect.length];
      }
      if (dibujando()) return modo === 'linea' ? 'Tocá el mapa para marcar el recorrido' : 'Tocá el mapa para marcar cada esquina';
      return sel ? 'Punto elegido: podés quitarlo' : 'Arrastrá los puntos · el punto blanco agrega uno';
    }

    function pintarBarra() {
      const g = geomActual();
      barra.innerHTML = `
        <div class="ed-cab"><span class="ed-tit">${esc(titulo)}</span>
          ${extras.map((x) => `<button class="btn btn-chico btn-sec ed-extra" data-extra="${esc(x.id)}">${esc(x.texto)}</button>`).join('')}</div>
        <div class="ed-ayuda">${esc(ayuda())}</div>
        <div class="ed-botones">
          <button class="btn btn-chico btn-sec" data-ed="deshacer" ${historial.length ? '' : 'disabled'} title="Deshacer">↶</button>
          ${!dibujando() ? `<button class="btn btn-chico btn-sec" data-ed="quitar" ${sel ? '' : 'disabled'}>Quitar punto</button>` : ''}
          <button class="btn btn-chico btn-sec" data-ed="cancelar">Cancelar</button>
          <button class="btn btn-chico btn-ok" data-ed="listo" ${g ? '' : 'disabled'}>${geom ? 'Guardar' : 'Terminar'}</button>
        </div>`;
    }

    // ----- interacción -----
    const elegirPunto = (e) => {
      const fs = mapa.queryRenderedFeatures(e.point, { layers: ['ed-toque'] });
      // Preferimos vértices sobre puntos de mitad.
      return fs.find((f) => f.properties.t === 'v') || fs[0] || null;
    };
    const ajustar = (lngLat) => snap(lngLat) || [lngLat.lng, lngLat.lat];

    function alBajar(e) {
      if (e.originalEvent && e.originalEvent.touches && e.originalEvent.touches.length > 1) return; // pellizco = zoom
      const f = elegirPunto(e);
      if (!f) return;
      e.preventDefault(); // que el mapa no se mueva
      const { t, a, i } = f.properties;
      guardarHistorial();
      if (t === 'm') {
        anillos[a].pts.splice(i + 1, 0, [e.lngLat.lng, e.lngLat.lat]);
        arrastre = { a, i: i + 1, movio: true };
      } else {
        arrastre = { a, i, movio: false };
      }
      mapa.getCanvas().style.cursor = 'grabbing';
    }
    function alMover(e) {
      if (!arrastre) return;
      arrastre.movio = true;
      anillos[arrastre.a].pts[arrastre.i] = ajustar(e.lngLat);
      pintar();
    }
    function alSoltar() {
      if (!arrastre) return;
      if (!arrastre.movio) {
        historial.pop(); // fue un toque, no un arrastre
        sel = sel && sel.a === arrastre.a && sel.i === arrastre.i ? null : { a: arrastre.a, i: arrastre.i };
      } else sel = null;
      arrastre = null;
      mapa.getCanvas().style.cursor = '';
      pintar();
    }
    function alTocar(e) {
      if (!dibujando()) return;
      if (elegirPunto(e)) return; // tocar un punto existente no agrega otro
      guardarHistorial();
      const p = ajustar(e.lngLat);
      if (modo === 'rectangulo') {
        rect.push(p);
        if (rect.length === 3) anillos[0].pts = calcRect(rect[0], rect[1], rect[2]).slice(0, 4);
        else anillos[0].pts = [...rect];
      } else {
        anillos[0].pts.push(p);
      }
      pintar();
    }

    const onClickBarra = (e) => {
      const extra = e.target.closest('[data-extra]')?.dataset.extra;
      if (extra) return terminar({ extra });
      const acc = e.target.closest('[data-ed]')?.dataset.ed;
      if (!acc) return;
      if (acc === 'deshacer' && historial.length) {
        anillos = historial.pop();
        if (modo === 'rectangulo') rect = rect.slice(0, Math.max(0, rect.length - 1));
        sel = null;
        return pintar();
      }
      if (acc === 'quitar' && sel) {
        const a = anillos[sel.a];
        if (a.pts.length <= minimo(a)) { barra.querySelector('.ed-ayuda').textContent = 'No se puede: quedarían muy pocos puntos.'; return; }
        guardarHistorial();
        a.pts.splice(sel.i, 1);
        sel = null;
        return pintar();
      }
      if (acc === 'cancelar') return terminar(null);
      if (acc === 'listo') return terminar(geomActual());
    };

    mapa.on('mousedown', 'ed-toque', alBajar);
    mapa.on('touchstart', 'ed-toque', alBajar);
    mapa.on('mousemove', alMover);
    mapa.on('touchmove', alMover);
    mapa.on('mouseup', alSoltar);
    mapa.on('touchend', alSoltar);
    mapa.on('click', alTocar);
    barra.addEventListener('click', onClickBarra);
    mapa.doubleClickZoom.disable();

    function terminar(resultado) {
      mapa.off('mousedown', 'ed-toque', alBajar);
      mapa.off('touchstart', 'ed-toque', alBajar);
      mapa.off('mousemove', alMover);
      mapa.off('touchmove', alMover);
      mapa.off('mouseup', alSoltar);
      mapa.off('touchend', alSoltar);
      mapa.off('click', alTocar);
      barra.removeEventListener('click', onClickBarra);
      mapa.doubleClickZoom.enable();
      for (const id of ['ed-toque', 'ed-vertice', 'ed-mitad', 'ed-linea', 'ed-relleno']) mapa.removeLayer(id);
      mapa.removeSource('ed-puntos');
      mapa.removeSource('ed-forma');
      resolve(resultado);
    }

    pintar();
  });
}
