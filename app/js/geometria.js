// Cálculos geométricos: áreas, superposición, unión, rectángulos.
// Para medir se pasan las coordenadas (grados) a metros con una proyección local simple,
// suficiente para el tamaño de un barrio.

const pc = () => window.polygonClipping; // vendor/polygon-clipping.umd.min.js

// ---------- Normalización ----------

// Devuelve la geometría como lista de polígonos: [ [anillo, ...], ... ]
export function poligonos(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}

export function esLinea(geom) {
  return geom && (geom.type === 'LineString' || geom.type === 'MultiLineString');
}

// Cierra un anillo (primer punto = último).
export function cerrar(anillo) {
  const a = anillo[0]; const b = anillo[anillo.length - 1];
  return a[0] === b[0] && a[1] === b[1] ? anillo : [...anillo, a];
}

// Arma una geometría a partir de la lista de polígonos, conservando el tipo original.
export function armarPoligonal(polis, tipoOriginal = 'MultiPolygon') {
  const limpios = polis.map((p) => p.map(cerrar));
  if (tipoOriginal === 'Polygon' && limpios.length === 1) return { type: 'Polygon', coordinates: limpios[0] };
  return { type: 'MultiPolygon', coordinates: limpios };
}

// ---------- Medidas ----------

function factores(lat) {
  const r = (lat * Math.PI) / 180;
  return { kx: 111320 * Math.cos(r), ky: 110540 };
}

function areaAnillo(anillo, kx, ky) {
  let s = 0;
  for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
    s += (anillo[j][0] * kx) * (anillo[i][1] * ky) - (anillo[i][0] * kx) * (anillo[j][1] * ky);
  }
  return Math.abs(s) / 2;
}

// Área en m² de una lista de polígonos (descuenta los huecos).
export function areaPolis(polis) {
  if (!polis.length || !polis[0].length) return 0;
  const { kx, ky } = factores(polis[0][0][0][1]);
  let total = 0;
  for (const p of polis) {
    p.forEach((anillo, i) => { total += (i === 0 ? 1 : -1) * areaAnillo(anillo, kx, ky); });
  }
  return total;
}

export function area(geom) { return areaPolis(poligonos(geom)); }

export function caja(geom) {
  let minx = Infinity; let miny = Infinity; let maxx = -Infinity; let maxy = -Infinity;
  const rec = (c) => {
    if (typeof c[0] === 'number') {
      if (c[0] < minx) minx = c[0]; if (c[0] > maxx) maxx = c[0];
      if (c[1] < miny) miny = c[1]; if (c[1] > maxy) maxy = c[1];
    } else c.forEach(rec);
  };
  if (geom) rec(geom.coordinates);
  return [minx, miny, maxx, maxy];
}

function cajasSeTocan(a, b) {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

// Punto representativo (centro del área del anillo exterior más grande).
export function centro(geom) {
  if (esLinea(geom)) {
    const ls = geom.type === 'LineString' ? geom.coordinates : geom.coordinates[0];
    return ls[Math.floor(ls.length / 2)];
  }
  const polis = poligonos(geom);
  let mejor = null; let max = -1;
  for (const p of polis) {
    const a = areaPolis([p]);
    if (a > max) { max = a; mejor = p[0]; }
  }
  if (!mejor) return null;
  // Se calcula relativo al primer punto para no perder precisión con coordenadas grandes.
  const [ox, oy] = mejor[0];
  const r = mejor.map((p) => [p[0] - ox, p[1] - oy]);
  let x = 0; let y = 0; let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    x += (r[j][0] + r[i][0]) * f; y += (r[j][1] + r[i][1]) * f; a += f;
  }
  if (Math.abs(a) < 1e-20) return mejor[0];
  const c = [ox + x / (3 * a), oy + y / (3 * a)];
  return contiene(geom, c) ? c : mejor[0];
}

export function contiene(geom, pt) {
  for (const p of poligonos(geom)) {
    let dentro = false;
    p.forEach((anillo, k) => {
      let c = false;
      for (let i = 0, j = anillo.length - 1; i < anillo.length; j = i++) {
        const [xi, yi] = anillo[i]; const [xj, yj] = anillo[j];
        if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
      }
      if (k === 0) dentro = c; else if (c) dentro = false;
    });
    if (dentro) return true;
  }
  return false;
}

// ---------- Operaciones ----------

export function unir(geoms) {
  const polis = geoms.map(poligonos);
  return pc().union(...polis);
}

function interseccion(a, b) {
  try { return pc().intersection(poligonos(a), poligonos(b)); } catch { return []; }
}

function diferencia(a, b) {
  try { return pc().difference(poligonos(a), poligonos(b)); } catch { return poligonos(a); }
}

// ---------- Controles de superposición ----------

export const UMBRAL = 0.25; // 25% (configurable)

// Compara g con los vecinos de la misma capa.
// vecinos: [{ f, geom }]. Devuelve la peor superposición si supera el umbral.
export function peorSuperposicion(g, vecinos, umbral = UMBRAL) {
  const cg = caja(g); const ag = area(g);
  let peor = null;
  for (const v of vecinos) {
    if (!cajasSeTocan(cg, caja(v.geom))) continue;
    const ai = areaPolis(interseccion(g, v.geom));
    if (ai <= 0) continue;
    const pct = ai / Math.max(1e-9, Math.min(ag, area(v.geom)));
    if (pct >= umbral && (!peor || pct > peor.pct)) peor = { f: v.f, pct };
  }
  return peor;
}

// Qué parte de g queda fuera de su contenedor (terreno o manzana).
export function fueraDe(g, contenedor, umbral = UMBRAL) {
  if (!contenedor) return null;
  const ag = area(g);
  if (ag <= 0) return null;
  const pct = areaPolis(diferencia(g, contenedor)) / ag;
  return pct >= umbral ? { pct } : null;
}

// ---------- Rectángulo en 3 toques ----------
// a, b: un lado (dos esquinas). c: punto que marca el fondo.
export function rectangulo(a, b, c) {
  const { kx, ky } = factores(a[1]);
  const A = [a[0] * kx, a[1] * ky]; const B = [b[0] * kx, b[1] * ky]; const C = [c[0] * kx, c[1] * ky];
  const ux = B[0] - A[0]; const uy = B[1] - A[1];
  const largo = Math.hypot(ux, uy) || 1;
  const nx = -uy / largo; const ny = ux / largo; // perpendicular
  const fondo = (C[0] - A[0]) * nx + (C[1] - A[1]) * ny;
  const D = [B[0] + nx * fondo, B[1] + ny * fondo];
  const E = [A[0] + nx * fondo, A[1] + ny * fondo];
  const g = (p) => [p[0] / kx, p[1] / ky];
  return [a, b, g(D), g(E), a];
}

export function metros2(m2) {
  return m2 >= 10000 ? `${(m2 / 10000).toFixed(2)} ha` : `${Math.round(m2)} m²`;
}
