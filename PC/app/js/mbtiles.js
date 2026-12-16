// Lectura de imágenes satelitales en formato MBTiles (las que se generan en QGIS),
// directamente desde el teléfono, sin internet.

let sqlPromise = null;
function sql() {
  if (!sqlPromise) {
    // initSqlJs viene de vendor/sql-wasm.js (cargado en index.html).
    sqlPromise = window.initSqlJs({ locateFile: (f) => new URL(`../vendor/${f}`, import.meta.url).href });
  }
  return sqlPromise;
}

const abiertos = new Map(); // clave → Database

export async function leerMetadatos(bytes) {
  const SQL = await sql();
  const db = new SQL.Database(bytes);
  try {
    const meta = {};
    const r = db.exec('SELECT name, value FROM metadata');
    if (r.length) for (const [k, v] of r[0].values) meta[k] = v;
    const out = {
      formato: meta.format || 'jpg',
      minzoom: Number(meta.minzoom ?? 0),
      maxzoom: Number(meta.maxzoom ?? 19),
    };
    if (meta.bounds) {
      const b = meta.bounds.split(',').map(Number);
      if (b.length === 4 && b.every(Number.isFinite)) out.bounds = b;
    }
    if (!meta.minzoom || !meta.maxzoom) {
      const z = db.exec('SELECT MIN(zoom_level), MAX(zoom_level) FROM tiles');
      if (z.length) { out.minzoom = z[0].values[0][0]; out.maxzoom = z[0].values[0][1]; }
    }
    return out;
  } finally {
    db.close();
  }
}

export async function abrirMBTiles(clave, arrayBuffer) {
  if (abiertos.has(clave)) return;
  const SQL = await sql();
  abiertos.set(clave, new SQL.Database(new Uint8Array(arrayBuffer)));
}

export function cerrarMBTiles(clave) {
  const db = abiertos.get(clave);
  if (db) { db.close(); abiertos.delete(clave); }
}

// PNG transparente de 1x1 para cuando no hay imagen en ese lugar.
const VACIO = Uint8Array.from(atob(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
), (c) => c.charCodeAt(0)).buffer;

// Protocolo "mbtiles://clave/z/x/y" para MapLibre.
let registrado = false;
export function registrarProtocolo(maplibregl) {
  if (registrado) return;
  registrado = true;
  maplibregl.addProtocol('mbtiles', async (params) => {
    const m = params.url.match(/^mbtiles:\/\/(.+)\/(\d+)\/(\d+)\/(\d+)$/);
    if (!m) return { data: VACIO };
    const [, clave, zs, xs, ys] = m;
    const db = abiertos.get(decodeURIComponent(clave));
    if (!db) return { data: VACIO };
    const z = Number(zs); const x = Number(xs); const y = Number(ys);
    const fila = (1 << z) - 1 - y; // MBTiles numera las filas de abajo hacia arriba (TMS)
    const st = db.prepare('SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?');
    try {
      st.bind([z, x, fila]);
      if (st.step()) {
        const datos = st.get()[0];
        return { data: datos.buffer.slice(datos.byteOffset, datos.byteOffset + datos.byteLength) };
      }
      return { data: VACIO };
    } finally {
      st.free();
    }
  });
}
