// Carga de un barrio a partir del .zip que arma el gabinete
// (o de los archivos sueltos: *.geojson, familias.csv, integrantes.csv, *.mbtiles).

import { unzipSync } from '../vendor/fflate.js';
import { CAPAS } from './modelo.js';
import { leerMetadatos } from './mbtiles.js';
import { guardarBarrio, obtenerBarrio, listarCambios, familiasDesdeFilas } from './db.js';

const nombreBase = (ruta) => ruta.split(/[\\/]/).pop().toLowerCase();

// Decodifica texto: primero UTF-8; si falla, Windows-1252 (CSV exportados desde Excel).
function decodificar(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

// CSV con separador ; o , y comillas opcionales.
export function leerCSV(texto) {
  const lineas = texto.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lineas.length) return [];
  const sep = (lineas[0].match(/;/g) || []).length >= (lineas[0].match(/,/g) || []).length ? ';' : ',';
  const partir = (linea) => {
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < linea.length; i++) {
      const c = linea[i];
      if (q) {
        if (c === '"' && linea[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === sep) { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  };
  const cab = partir(lineas[0]);
  return lineas.slice(1).map((l) => {
    const v = partir(l); const o = {};
    cab.forEach((k, i) => { o[k] = v[i] ?? ''; });
    return o;
  });
}

// Junta todos los archivos (abriendo los .zip) en { nombre: Uint8Array }.
async function juntarArchivos(files) {
  const out = {};
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (nombreBase(file.name).endsWith('.zip')) {
      const dentro = unzipSync(bytes);
      for (const [ruta, datos] of Object.entries(dentro)) {
        if (ruta.endsWith('/') || ruta.startsWith('__MACOSX')) continue;
        out[nombreBase(ruta)] = datos;
      }
    } else {
      out[nombreBase(file.name)] = bytes;
    }
  }
  return out;
}

// "1409_gs_20190705.mbtiles" → { fuente: 'gs', fecha: '2019-07-05' }
function datosDelNombre(nombre) {
  const m = nombre.match(/_([a-z]+)_(\d{4})(\d{2})(\d{2})/i);
  return m ? { fuente: m[1], fecha: `${m[2]}-${m[3]}-${m[4]}` } : {};
}

// files: lista de File. avisar(texto): para mostrar el progreso.
// confirmarReemplazo(nombre): devuelve true si se puede pisar un barrio ya cargado.
export async function importarBarrio(files, avisar = () => {}, confirmarReemplazo = async () => true) {
  avisar('Leyendo archivos…');
  const archivos = await juntarArchivos(files);

  const capas = {};
  for (const [capa, def] of Object.entries(CAPAS)) {
    const datos = archivos[def.archivo];
    if (!datos) continue;
    const gj = JSON.parse(decodificar(datos));
    capas[capa] = gj.features || [];
  }
  if (!capas.barrios || !capas.barrios.length) {
    throw new Error('No encontré barrios.geojson. El barrio tiene que venir con su polígono.');
  }

  const pBarrio = capas.barrios[0].properties || {};
  const id = Number(pBarrio.id_renabap ?? pBarrio.id);
  if (!Number.isFinite(id)) throw new Error('barrios.geojson no tiene id_renabap.');

  const existente = await obtenerBarrio(id);
  if (existente) {
    const pendientes = (await listarCambios(id)).filter((c) => !c.enviado).length;
    if (!(await confirmarReemplazo(existente.nombre, pendientes))) throw new Error('Carga cancelada.');
  }

  avisar('Preparando capas…');
  const features = [];
  const resumen = {};
  for (const [capa, lista] of Object.entries(capas)) {
    const campoId = CAPAS[capa].campoId;
    lista.forEach((f, i) => {
      const props = f.properties || {};
      const fid = props[campoId] ?? `sinid-${i}`;
      features.push({
        uid: `${id}/${capa}/${fid}`, barrio: id, capa, id: fid,
        geometry: f.geometry, properties: props,
      });
    });
    resumen[capa] = lista.length;
  }

  const tablas = [];
  if (archivos['familias.csv']) {
    const filas = leerCSV(decodificar(archivos['familias.csv']));
    features.push(...familiasDesdeFilas(id, filas));
    resumen.familias = filas.length;
  }
  if (archivos['integrantes.csv']) {
    const filas = leerCSV(decodificar(archivos['integrantes.csv']));
    tablas.push({ key: `${id}/integrantes`, barrio: id, nombre: 'integrantes', filas });
    resumen.integrantes = filas.length;
  }

  avisar('Revisando imágenes satelitales…');
  const imagenes = [];
  for (const [nombre, datos] of Object.entries(archivos)) {
    if (!nombre.endsWith('.mbtiles')) continue;
    const meta = { ...(await leerMetadatos(datos)), ...datosDelNombre(nombre) };
    // Guardamos una copia exacta del archivo (ArrayBuffer propio).
    const copia = datos.buffer.slice(datos.byteOffset, datos.byteOffset + datos.byteLength);
    imagenes.push({ key: `${id}/${nombre}`, barrio: id, nombre, datos: copia, meta, tamano: datos.byteLength });
  }
  imagenes.sort((a, b) => (b.meta.fecha || '').localeCompare(a.meta.fecha || ''));

  const barrio = {
    id,
    nombre: pBarrio.nombre_barrio || `Barrio ${id}`,
    propiedades: pBarrio,
    cargado: new Date().toISOString(),
    resumen,
    imagenes: imagenes.map((i) => ({ nombre: i.nombre, ...i.meta, tamano: i.tamano })),
  };

  avisar('Guardando en el teléfono…');
  await guardarBarrio({ barrio, features, tablas, imagenes });
  return barrio;
}
