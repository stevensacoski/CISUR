// Sincronización con el servidor (Supabase), sin librerías: llamadas HTTP directas.
//
// - Ingreso con correo y contraseña. La sesión queda guardada: se ingresa una vez por teléfono.
// - Bajar barrio: trae capas, familias, integrantes e imágenes satelitales.
// - Sincronizar: manda los cambios pendientes (cada uno con su uuid: si se corta, se reintenta sin
//   duplicar) y trae lo que cambiaron los demás. Se puede hacer en cualquier momento.
// - Publicar (solo gabinete): sube un barrio cargado desde el .zip.

import { SERVIDOR, HAY_SERVIDOR } from './config.js';
import {
  obtenerBarrio, listarCambios, guardarBarrio, actualizarBarrio, aplicarSincronizacion,
  todasLasFeatures, listarTablas, listarImagenes, obtenerImagen,
} from './db.js';
import { CAPAS } from './modelo.js';
import { leerMetadatos } from './mbtiles.js';
import { peorSuperposicion, esLinea } from './geometria.js';

const CLAVE_SESION = 'pc-sesion';
const LOTE_CAMBIOS = 200;
const LOTE_PUBLICAR = 400;

export { HAY_SERVIDOR };

// ---------- Errores en castellano ----------

const MENSAJES = {
  sin_permiso: 'Tu usuario no está habilitado en PC. Pedile al gabinete que te agregue.',
  barrio_inexistente: 'Este barrio no está en el servidor. El gabinete tiene que publicarlo primero.',
  solo_gabinete: 'Solo el gabinete puede publicar barrios.',
  ya_existe: 'Ese barrio ya está publicado.',
  invalid_credentials: 'Correo o contraseña incorrectos.',
  sin_sesion: 'Tenés que ingresar con tu usuario.',
};

class ErrorServidor extends Error {
  constructor(codigo, texto) {
    super(MENSAJES[codigo] || texto || codigo);
    this.codigo = codigo;
  }
}

function errorDeRed(e) {
  return new ErrorServidor('sin_conexion', navigator.onLine === false
    ? 'No hay internet. Probá de nuevo cuando tengas señal; los cambios siguen guardados en el teléfono.'
    : `No se pudo conectar con el servidor (${e.message}). Los cambios siguen guardados en el teléfono.`);
}

// ---------- Sesión ----------

export function sesion() {
  return JSON.parse(localStorage.getItem(CLAVE_SESION) || 'null');
}

function guardarSesion(d, anterior = {}) {
  const s = {
    ...anterior,
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expira: Date.now() + (d.expires_in || 3600) * 1000,
    email: d.user?.email || anterior.email,
  };
  localStorage.setItem(CLAVE_SESION, JSON.stringify(s));
  return s;
}

async function pedirToken(tipo, cuerpo) {
  let r;
  try {
    r = await fetch(`${SERVIDOR.url}/auth/v1/token?grant_type=${tipo}`, {
      method: 'POST',
      headers: { apikey: SERVIDOR.clave, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
  } catch (e) { throw errorDeRed(e); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const cod = d.error_code || d.error || '';
    throw new ErrorServidor(cod === 'invalid_grant' ? 'invalid_credentials' : cod, d.msg || d.error_description || 'No se pudo ingresar.');
  }
  return d;
}

export async function ingresar(email, password) {
  const d = await pedirToken('password', { email: email.trim().toLowerCase(), password });
  const s = guardarSesion(d);
  try {
    const yo = await rpc('pc_quien_soy');
    return guardarSesion(d, { ...s, nombre: yo.nombre, rol: yo.rol });
  } catch (e) {
    localStorage.removeItem(CLAVE_SESION);
    throw e;
  }
}

export function salir() {
  localStorage.removeItem(CLAVE_SESION);
}

async function token({ forzar = false } = {}) {
  const s = sesion();
  if (!s) throw new ErrorServidor('sin_sesion');
  if (!forzar && s.expira - Date.now() > 60_000) return s.access_token;
  try {
    return guardarSesion(await pedirToken('refresh_token', { refresh_token: s.refresh_token }), s).access_token;
  } catch (e) {
    if (e.codigo === 'sin_conexion') throw e;
    salir(); // el refresh ya no sirve: hay que volver a ingresar
    throw new ErrorServidor('sin_sesion');
  }
}

async function pedir(ruta, opciones = {}, reintento = true) {
  const t = await token();
  let r;
  try {
    r = await fetch(`${SERVIDOR.url}${ruta}`, {
      ...opciones,
      headers: { apikey: SERVIDOR.clave, Authorization: `Bearer ${t}`, ...(opciones.headers || {}) },
    });
  } catch (e) { throw errorDeRed(e); }
  if (r.status === 401 && reintento) { await token({ forzar: true }); return pedir(ruta, opciones, false); }
  return r;
}

async function rpc(fn, args = {}) {
  const r = await pedir(`/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok) {
    const m = String(d?.message || '');
    if (/JWT/i.test(m)) throw new ErrorServidor('sin_sesion');
    throw new ErrorServidor(m, d?.hint || m || `Error del servidor (${r.status})`);
  }
  return d;
}

// ---------- Formatos ----------

// Del servidor al formato del teléfono (respeta el tipo del id, número o texto, como en el .zip).
function aLocal(f) {
  const campoId = CAPAS[f.capa]?.campoId;
  const id = (campoId && f.properties?.[campoId] != null) ? f.properties[campoId] : f.id;
  const out = {
    uid: f.uid, barrio: f.barrio, capa: f.capa, id, geometry: f.geometry, properties: f.properties || {},
    version: f.version, actualizado_por: f.actualizado_por,
  };
  if (f.nuevo) out.nuevo = true;
  if (f.eliminado) out.eliminado = true;
  if (f.aviso) out.aviso = f.aviso;
  return out;
}

// ---------- Barrios del servidor ----------

export const listarBarriosServidor = () => rpc('pc_listar_barrios');

export async function descargarBarrio(id, avisar = () => {}) {
  avisar('Bajando capas y familias…');
  const d = await rpc('pc_descargar', { p_barrio: id });
  const imagenes = [];
  for (const [i, img] of (d.barrio.imagenes || []).entries()) {
    avisar(`Bajando imagen satelital ${i + 1} de ${d.barrio.imagenes.length}…`);
    const r = await pedir(`/storage/v1/object/authenticated/imagenes/${encodeURIComponent(img.ruta).replace(/%2F/g, '/')}`);
    if (!r.ok) throw new ErrorServidor('imagen', `No se pudo bajar la imagen ${img.nombre}.`);
    const datos = await r.arrayBuffer();
    const meta = { ...(await leerMetadatos(new Uint8Array(datos))), fecha: img.fecha, fuente: img.fuente };
    imagenes.push({ key: `${id}/${img.nombre}`, barrio: id, nombre: img.nombre, datos, meta, tamano: datos.byteLength });
  }
  const barrio = {
    id: d.barrio.id,
    nombre: d.barrio.nombre,
    propiedades: d.barrio.propiedades || {},
    resumen: d.barrio.resumen || {},
    cargado: new Date().toISOString(),
    origen: 'servidor',
    version: d.version,
    ultimaSync: new Date().toISOString(),
    imagenes: imagenes.map((x) => ({ nombre: x.nombre, ...x.meta, tamano: x.tamano })),
  };
  avisar('Guardando en el teléfono…');
  await guardarBarrio({
    barrio,
    features: d.features.map(aLocal),
    tablas: d.tablas.map((t) => ({ key: `${id}/${t.nombre}`, barrio: id, nombre: t.nombre, filas: t.filas })),
    imagenes,
  });
  return barrio;
}

// ---------- Sincronizar ----------

// Devuelve { enviados, recibidos, conflictos: [{uid, campo, detalle, otro_usuario}], superposiciones: [...] }
export async function sincronizar(barrioId, avisar = () => {}) {
  const b = await obtenerBarrio(barrioId);
  const yo = sesion()?.email;
  const pendientes = (await listarCambios(barrioId)).filter((c) => !c.enviado)
    .sort((a, b2) => a.fecha.localeCompare(b2.fecha));
  let desde = b.version || 0;
  let enviados = 0;
  const recibidos = new Map();
  const conflictos = [];

  // Si no hay pendientes, igual se llama una vez para traer lo de los demás.
  const lotes = [];
  for (let i = 0; i < pendientes.length; i += LOTE_CAMBIOS) lotes.push(pendientes.slice(i, i + LOTE_CAMBIOS));
  if (!lotes.length) lotes.push([]);

  for (const [i, lote] of lotes.entries()) {
    avisar(lotes.length > 1 ? `Sincronizando (${i + 1} de ${lotes.length})…` : 'Sincronizando…');
    const r = await rpc('pc_sincronizar', {
      p_barrio: barrioId,
      p_cambios: lote.map(({ uuid, uid, capa, id, tipo, cambios, fecha }) => ({ uuid, uid, capa, id: String(id), tipo, cambios, fecha })),
      p_desde: desde,
    });
    const features = r.features.map(aLocal);
    await aplicarSincronizacion(barrioId, r.aplicados, features);
    for (const f of features) recibidos.set(f.uid, f);
    conflictos.push(...r.conflictos);
    enviados += r.aplicados.length;
    desde = r.version;
    // Se guarda el avance de a un lote: si se corta, lo enviado no se vuelve a mandar.
    await actualizarBarrio({ ...(await obtenerBarrio(barrioId)), version: desde, ultimaSync: new Date().toISOString() });
  }

  // Superposición de lo que dibujé con lo que dibujaron otras personas al mismo tiempo.
  const superposiciones = [];
  const mios = new Set(pendientes.filter((c) => c.tipo === 'geometria' || c.tipo === 'crear').map((c) => c.uid));
  if (mios.size) {
    const todas = (await todasLasFeatures(barrioId)).filter((f) => !f.eliminado && f.geometry && !esLinea(f.geometry));
    for (const uid of mios) {
      const f = todas.find((x) => x.uid === uid);
      if (!f) continue;
      // Solo contra lo que otras personas cambiaron desde la última sincronización.
      const vecinos = todas.filter((x) => x.capa === f.capa && x.uid !== uid && recibidos.has(x.uid) && x.actualizado_por !== yo)
        .map((x) => ({ f: x, geom: x.geometry }));
      const p = peorSuperposicion(f.geometry, vecinos);
      if (p) superposiciones.push({ uid, con: p.f.uid, pct: p.pct, otro_usuario: p.f.actualizado_por });
    }
  }

  return { enviados, recibidos: [...recibidos.values()].filter((f) => f.actualizado_por !== yo).length, conflictos, superposiciones };
}

// ---------- Publicar (gabinete) ----------

export async function publicarBarrio(barrioId, reemplazar, avisar = () => {}) {
  const b = await obtenerBarrio(barrioId);
  const imgs = await listarImagenes(barrioId);
  const meta = [];
  for (const [i, img] of imgs.entries()) {
    avisar(`Subiendo imagen satelital ${i + 1} de ${imgs.length}…`);
    const completa = await obtenerImagen(img.key);
    const ruta = `${barrioId}/${img.nombre}`;
    const r = await pedir(`/storage/v1/object/imagenes/${encodeURIComponent(ruta).replace(/%2F/g, '/')}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' }, body: completa.datos,
    });
    if (!r.ok) {
      const d = await r.json().catch(() => ({}));
      throw new ErrorServidor('imagen', `No se pudo subir ${img.nombre}: ${d.message || r.status}`);
    }
    meta.push({ nombre: img.nombre, ruta, ...img.meta, tamano: img.tamano });
  }

  avisar('Publicando barrio…');
  await rpc('pc_publicar_inicio', {
    p_barrio: { id: b.id, nombre: b.nombre, propiedades: b.propiedades, resumen: b.resumen, imagenes: meta },
    p_reemplazar: reemplazar,
  });
  const features = (await todasLasFeatures(barrioId)).map((f) => ({
    uid: f.uid, capa: f.capa, id: String(f.id), geometry: f.geometry ?? null, properties: f.properties,
    nuevo: !!f.nuevo, eliminado: !!f.eliminado, aviso: f.aviso || null,
  }));
  const tablas = (await listarTablas(barrioId)).map((t) => ({ nombre: t.nombre, filas: t.filas }));
  for (let i = 0; i < features.length; i += LOTE_PUBLICAR) {
    avisar(`Publicando elementos ${Math.min(i + LOTE_PUBLICAR, features.length)} de ${features.length}…`);
    await rpc('pc_publicar_lote', {
      p_barrio: barrioId, p_features: features.slice(i, i + LOTE_PUBLICAR), p_tablas: i === 0 ? tablas : [],
    });
  }
  // Lo de este teléfono pasa a ser la versión del servidor.
  const d = await rpc('pc_descargar', { p_barrio: barrioId });
  await aplicarSincronizacion(barrioId, (await listarCambios(barrioId)).map((c) => c.uuid), d.features.map(aLocal));
  await actualizarBarrio({ ...b, origen: 'servidor', version: d.version, ultimaSync: new Date().toISOString() });
}
