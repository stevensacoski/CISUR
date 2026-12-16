// Almacenamiento local en el teléfono (IndexedDB).
// Todo lo del barrio vive acá para poder trabajar sin internet.
//
// Stores:
//   barrios   key: id (id_renabap)          → datos del barrio + resumen
//   features  key: uid "barrio/capa/id"     → { uid, barrio, capa, id, geometry, properties }
//   tablas    key: "barrio/nombre"          → { key, barrio, nombre, filas: [...] } (familias, integrantes)
//   imagenes  key: "barrio/nombre"          → { key, barrio, nombre, datos: ArrayBuffer, meta }
//   cambios   key: uuid                     → registro de cada cambio hecho en el teléfono,
//             { uuid, barrio, capa, id, uid, tipo, cambios: {campo: [antes, después]}, fecha, enviado }
//             Es lo que se va a mandar al sincronizar (etapa 4). El uuid evita duplicados al reintentar.

const DB_NAME = 'pc';
const DB_VERSION = 2;
let dbPromise = null;

function abrir() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('barrios', { keyPath: 'id' });
        const f = db.createObjectStore('features', { keyPath: 'uid' });
        f.createIndex('barrio_capa', ['barrio', 'capa']);
        f.createIndex('barrio', 'barrio');
        const t = db.createObjectStore('tablas', { keyPath: 'key' });
        t.createIndex('barrio', 'barrio');
        const i = db.createObjectStore('imagenes', { keyPath: 'key' });
        i.createIndex('barrio', 'barrio');
      }
      if (e.oldVersion < 2) {
        const c = db.createObjectStore('cambios', { keyPath: 'uuid' });
        c.createIndex('barrio', 'barrio');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function promesa(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function finTx(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción cancelada'));
  });
}

export async function listarBarrios() {
  const db = await abrir();
  return promesa(db.transaction('barrios').objectStore('barrios').getAll());
}

export async function obtenerBarrio(id) {
  const db = await abrir();
  return promesa(db.transaction('barrios').objectStore('barrios').get(id));
}

// Elementos de una capa (sin los eliminados).
export async function obtenerCapa(barrio, capa) {
  const db = await abrir();
  const idx = db.transaction('features').objectStore('features').index('barrio_capa');
  return (await promesa(idx.getAll([barrio, capa]))).filter((f) => !f.eliminado);
}

// Familias: se guardan como registros editables (capa "familias", sin geometría).
// Barrios cargados con una versión anterior las tienen como tabla: se convierten la primera vez.
export async function obtenerFamilias(barrio) {
  const fs = await obtenerCapa(barrio, 'familias');
  if (fs.length) return fs;
  const filas = await obtenerTabla(barrio, 'familias');
  if (!filas.length) return [];
  const nuevas = familiasDesdeFilas(barrio, filas);
  const db = await abrir();
  const tx = db.transaction(['features', 'tablas'], 'readwrite');
  for (const f of nuevas) tx.objectStore('features').put(f);
  tx.objectStore('tablas').delete(`${barrio}/familias`);
  await finTx(tx);
  return nuevas;
}

export function familiasDesdeFilas(barrio, filas) {
  const usados = new Set();
  return filas.map((p, i) => {
    let id = String(p.nro_certificado || '').trim() || `fam-${i + 1}`;
    if (usados.has(id)) id = `${id}-${i + 1}`;
    usados.add(id);
    return { uid: `${barrio}/familias/${id}`, barrio, capa: 'familias', id, geometry: null, properties: { ...p } };
  });
}

export async function obtenerTabla(barrio, nombre) {
  const db = await abrir();
  const r = await promesa(db.transaction('tablas').objectStore('tablas').get(`${barrio}/${nombre}`));
  return r ? r.filas : [];
}

export async function listarImagenes(barrio) {
  const db = await abrir();
  const idx = db.transaction('imagenes').objectStore('imagenes').index('barrio');
  return promesa(idx.getAll(barrio));
}

async function borrarPorIndice(tx, store, barrio) {
  const idx = tx.objectStore(store).index('barrio');
  const keys = await promesa(idx.getAllKeys(barrio));
  for (const k of keys) tx.objectStore(store).delete(k);
}

export async function borrarBarrio(id) {
  const db = await abrir();
  const tx = db.transaction(['barrios', 'features', 'tablas', 'imagenes', 'cambios'], 'readwrite');
  tx.objectStore('barrios').delete(id);
  await borrarPorIndice(tx, 'features', id);
  await borrarPorIndice(tx, 'tablas', id);
  await borrarPorIndice(tx, 'imagenes', id);
  await borrarPorIndice(tx, 'cambios', id);
  await finTx(tx);
}

// Guarda un elemento modificado y el registro del cambio, juntos (o se guardan los dos o ninguno).
export async function guardarCambio(feature, cambio) {
  const db = await abrir();
  const tx = db.transaction(['features', 'cambios'], 'readwrite');
  tx.objectStore('features').put(feature);
  tx.objectStore('cambios').put(cambio);
  await finTx(tx);
}

export async function listarCambios(barrio) {
  const db = await abrir();
  const idx = db.transaction('cambios').objectStore('cambios').index('barrio');
  return promesa(idx.getAll(barrio));
}

// ---------- Sincronización ----------

export async function actualizarBarrio(barrio) {
  const db = await abrir();
  const tx = db.transaction('barrios', 'readwrite');
  tx.objectStore('barrios').put(barrio);
  await finTx(tx);
}

// Todos los elementos del barrio, incluidos los eliminados (para publicar).
export async function todasLasFeatures(barrio) {
  const db = await abrir();
  return promesa(db.transaction('features').objectStore('features').index('barrio').getAll(barrio));
}

export async function listarTablas(barrio) {
  const db = await abrir();
  return promesa(db.transaction('tablas').objectStore('tablas').index('barrio').getAll(barrio));
}

export async function obtenerImagen(key) {
  const db = await abrir();
  return promesa(db.transaction('imagenes').objectStore('imagenes').get(key));
}

// Marca cambios como enviados y guarda lo que llegó del servidor, en una sola transacción.
// No pisa los elementos que tienen cambios hechos mientras se sincronizaba (se mandan la próxima vez).
export async function aplicarSincronizacion(barrioId, enviados, features) {
  const db = await abrir();
  const tx = db.transaction(['features', 'cambios'], 'readwrite');
  const cs = tx.objectStore('cambios');
  const enviadosSet = new Set(enviados);
  const todos = await promesa(cs.index('barrio').getAll(barrioId));
  const conPendientes = new Set();
  for (const c of todos) {
    if (enviadosSet.has(c.uuid)) { c.enviado = true; cs.put(c); }
    else if (!c.enviado) conPendientes.add(c.uid);
  }
  const fs = tx.objectStore('features');
  for (const f of features) if (!conPendientes.has(f.uid)) fs.put(f);
  await finTx(tx);
}

// Guarda un barrio completo (reemplaza lo que hubiera de ese barrio).
export async function guardarBarrio({ barrio, features, tablas, imagenes }) {
  await borrarBarrio(barrio.id);
  const db = await abrir();
  const tx = db.transaction(['barrios', 'features', 'tablas', 'imagenes'], 'readwrite');
  tx.objectStore('barrios').put(barrio);
  const fs = tx.objectStore('features');
  for (const f of features) fs.put(f);
  const ts = tx.objectStore('tablas');
  for (const t of tablas) ts.put(t);
  const is = tx.objectStore('imagenes');
  for (const i of imagenes) is.put(i);
  await finTx(tx);
}

// Pide al navegador que no borre los datos aunque falte espacio.
export async function pedirPersistencia() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch (e) { /* sin soporte */ }
  return false;
}

export async function espacio() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      const persistente = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      return { usado: e.usage || 0, cuota: e.quota || 0, persistente };
    }
  } catch (e) { /* sin soporte */ }
  return null;
}
