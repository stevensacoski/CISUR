// Reglas de edición y validación.
//
// - Orden: Barrio → Manzana → Terreno → Edificación. Un elemento se puede validar o editar
//   solo si su "padre" está validado.
// - Validado = "así como está, lo doy por cerrado". Para volver a editarlo hay que desvalidarlo.
// - Desvalidar un padre NO desvalida a sus hijos.
// - Las calles no dependen de nada.
// - Cada cambio queda registrado en el teléfono para mandarlo al sincronizar.

import { guardarCambio } from './db.js';
import { esValidado, titulo, SI, NO } from './modelo.js';

// idx: { barrio, manzanas: Map(id→f), terrenos: Map(id→f) }
export function padreDe(f, idx) {
  switch (f.capa) {
    case 'manzanas': return idx.barrio || null;
    case 'terrenos': return idx.manzanas.get(f.properties.id_manzana) || null;
    case 'edificaciones': return idx.terrenos.get(f.properties.id_terreno) || null;
    default: return null;
  }
}

// Devuelve el padre que falta validar, o null si se puede trabajar sobre f.
export function padreSinValidar(f, idx) {
  const padre = padreDe(f, idx);
  return padre && !esValidado(padre.properties.validado) ? padre : null;
}

export function nombrePadre(padre) {
  return padre.capa === 'barrios' ? 'el barrio' : titulo(padre.capa, padre.properties).toLowerCase();
}

function nuevoUUID() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Respaldo para navegadores viejos.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15);
    return (c === 'x' ? r : (r & 3) | 8).toString(16);
  });
}

async function registrar(f, tipo, cambios) {
  const registro = {
    uuid: nuevoUUID(),
    barrio: f.barrio,
    capa: f.capa,
    id: f.id,
    uid: f.uid,
    tipo,
    cambios,
    fecha: new Date().toISOString(),
    enviado: false,
  };
  await guardarCambio(f, registro);
  return registro;
}

// Valida o desvalida. Devuelve false si no se puede (padre sin validar).
export async function cambiarValidacion(f, validar, idx) {
  if (validar && idx && padreSinValidar(f, idx)) return false;
  const antes = f.properties.validado;
  const despues = validar ? SI : NO;
  if (esValidado(antes) === validar) return true;
  f.properties.validado = despues;
  await registrar(f, validar ? 'validar' : 'desvalidar', { validado: [antes, despues] });
  return true;
}

function marcarModificado(f, cambios) {
  if (!esValidado(f.properties.modificado)) {
    cambios.modificado = [f.properties.modificado ?? null, SI];
    f.properties.modificado = SI;
  }
}

// Cambia la forma. aviso: texto si quedó con superposición (o null).
export async function guardarGeometria(f, geom, aviso = null) {
  const cambios = { geometria: [f.geometry, geom] };
  f.geometry = geom;
  marcarModificado(f, cambios);
  if (aviso) { f.aviso = aviso; cambios.aviso = [null, aviso]; } else delete f.aviso;
  await registrar(f, 'geometria', cambios);
}

// Crea un elemento nuevo. El ID definitivo lo pone el gabinete; mientras tanto "nuevo-xxxxxxxx".
export async function crearElemento({ barrio, capa, campoId, geom, propiedades, aviso = null }) {
  const id = `nuevo-${nuevoUUID().slice(0, 8)}`;
  const f = {
    uid: `${barrio}/${capa}/${id}`, barrio, capa, id, nuevo: true,
    geometry: geom,
    properties: { [campoId]: id, ...propiedades, validado: NO, modificado: SI },
  };
  if (aviso) f.aviso = aviso;
  await registrar(f, 'crear', { geometria: [null, geom], propiedades: [null, f.properties], ...(aviso ? { aviso: [null, aviso] } : {}) });
  return f;
}

// Elimina (se marca como eliminado; el gabinete lo borra de la base).
export async function eliminar(f, motivo = 'eliminado') {
  f.eliminado = true;
  await registrar(f, 'eliminar', { eliminado: [false, true], motivo: [null, motivo] });
}

// Cambia el "padre" de un elemento (por ejemplo, edificaciones de terrenos que se unieron).
export async function cambiarPadre(f, campoPadre, nuevoId) {
  const antes = f.properties[campoPadre];
  if (antes === nuevoId) return;
  f.properties[campoPadre] = nuevoId;
  const cambios = { [campoPadre]: [antes, nuevoId] };
  marcarModificado(f, cambios);
  await registrar(f, 'atributos', cambios);
}

// ---------- Familias ----------
// Estados: '' (pendiente) · 'Ubicada' · 'Se mudó' · 'No encontrada'.
// validado = Si cuando la familia quedó resuelta (ubicada, se mudó o no encontrada).

export async function actualizarFamilia(fam, campos, tipo) {
  const cambios = {};
  for (const [k, v] of Object.entries(campos)) {
    const antes = fam.properties[k];
    if (String(antes ?? '') !== String(v ?? '')) { cambios[k] = [antes ?? null, v]; fam.properties[k] = v; }
  }
  if (!Object.keys(cambios).length) return false;
  await registrar(fam, tipo, cambios);
  return true;
}

export async function crearFamilia(barrio, propiedades) {
  const id = `nuevo-${nuevoUUID().slice(0, 8)}`;
  const fam = {
    uid: `${barrio}/familias/${id}`, barrio, capa: 'familias', id, nuevo: true, geometry: null,
    properties: { nro_certificado: '', ...propiedades },
  };
  await registrar(fam, 'crear', { propiedades: [null, fam.properties] });
  return fam;
}

// Guarda los datos del formulario. Marca "modificado" si algo cambió.
export async function guardarAtributos(f, nuevos) {
  // Vacío, null y "-" significan lo mismo ("sin dato"): pasar de uno a otro no es un cambio.
  const norm = (x) => (x === null || x === undefined || x === '-' ? '' : String(x));
  const cambios = {};
  for (const [k, v] of Object.entries(nuevos)) {
    if (k === 'validado' || k === 'modificado') continue;
    const antes = f.properties[k];
    if (norm(antes) !== norm(v)) cambios[k] = [antes ?? null, v];
  }
  if (!Object.keys(cambios).length) return false;
  for (const [k, [, v]] of Object.entries(cambios)) f.properties[k] = v;
  marcarModificado(f, cambios);
  await registrar(f, 'atributos', cambios);
  return true;
}
