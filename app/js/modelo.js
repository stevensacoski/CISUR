// Definición de las capas y su jerarquía.
// Respeta el formato de la base central (mismos nombres de campo e IDs).

export const CAPAS = {
  barrios: {
    nombre: 'Barrio', plural: 'Barrios', archivo: 'barrios.geojson',
    campoId: 'id_renabap', padre: null,
  },
  manzanas: {
    nombre: 'Manzana', plural: 'Manzanas', archivo: 'manzanas.geojson',
    campoId: 'id_manzana', padre: 'barrios', campoPadre: 'id_renabap',
  },
  terrenos: {
    nombre: 'Terreno', plural: 'Terrenos', archivo: 'terrenos.geojson',
    campoId: 'id_terreno', padre: 'manzanas', campoPadre: 'id_manzana',
  },
  edificaciones: {
    nombre: 'Edificación', plural: 'Edificaciones', archivo: 'edificaciones.geojson',
    campoId: 'id_edificacion', padre: 'terrenos', campoPadre: 'id_terreno',
  },
  calles: {
    nombre: 'Calle', plural: 'Calles', archivo: 'calles.geojson',
    campoId: 'id', padre: null,
  },
};

// Capas que se editan en el mapa, en el orden de la jerarquía.
export const CAPAS_MAPA = ['barrios', 'manzanas', 'terrenos', 'edificaciones', 'calles'];

// "Si", "Sí", "si", "S", true → validado.
export function esValidado(valor) {
  if (valor === true || valor === 1) return true;
  if (typeof valor !== 'string') return false;
  return /^s/i.test(valor.trim());
}

function vacio(v) {
  return v === null || v === undefined || v === '' || v === '-';
}

function conLetra(numero, letra) {
  if (vacio(numero)) return '';
  return vacio(letra) ? String(numero) : `${numero}${letra}`;
}

// Texto corto para mostrar en el mapa.
export function etiqueta(capa, p) {
  switch (capa) {
    case 'manzanas': return conLetra(p.manzana, p.letra_manzana);
    case 'terrenos': return conLetra(p.terreno, p.letra_terreno);
    case 'edificaciones': return vacio(p.nro_edificacion) ? '' : String(p.nro_edificacion);
    case 'calles': return (p.nombre && !/sin completar/i.test(p.nombre)) ? p.nombre : '';
    case 'barrios': return p.nombre_barrio || '';
    default: return '';
  }
}

// Título para la ficha de un elemento.
export function titulo(capa, p) {
  const e = etiqueta(capa, p);
  switch (capa) {
    case 'barrios': return p.nombre_barrio || 'Barrio';
    case 'manzanas': return `Manzana ${e || 's/n'}`;
    case 'terrenos': return `Terreno ${e || 's/n'}`;
    case 'edificaciones': return `Edificación ${e || 's/n'}`;
    case 'calles': return e || 'Calle sin nombre';
    default: return CAPAS[capa]?.nombre || capa;
  }
}

// Nombres legibles de los campos para la ficha.
export const NOMBRES_CAMPO = {
  id_renabap: 'ID RENABAP', nombre_barrio: 'Nombre', provincia: 'Provincia',
  departamento: 'Departamento', localidad: 'Localidad',
  id_manzana: 'ID manzana', manzana: 'Número', letra_manzana: 'Letra',
  id_terreno: 'ID terreno', terreno: 'Número', letra_terreno: 'Letra',
  direccion: 'Dirección', tipo_terreno: 'Tipo de terreno', tipo_no_edificado: 'Tipo no edificado',
  id_edificacion: 'ID edificación', nro_edificacion: 'Número',
  tipo_edificacion: 'Tipo de edificación', nro_total_viviendas: 'Cantidad de viviendas',
  letra_nro_vivienda: 'Letra / nro. de vivienda', tipo_no_vivienda: 'Tipo no vivienda',
  tipo_construccion: 'Estado de la construcción', alias: 'Alias',
  id: 'ID', nombre: 'Nombre',
  validado: 'Validado', modificado: 'Modificado',
};

Object.assign(NOMBRES_CAMPO, {
  otros_nombres: 'Otros nombres', cant_viviendas_estimada: 'Viviendas (estimado)',
  cant_familias_estimada: 'Familias (estimado)', observaciones: 'Observaciones',
  serv_agua: 'Agua', serv_luz: 'Luz', serv_gas: 'Gas', serv_cloaca: 'Cloaca',
  serv_alumbrado: 'Alumbrado', serv_veredas: 'Veredas', calzada: 'Calzada',
});

// Campos que no se muestran en la ficha (internos o repetidos).
export const CAMPOS_OCULTOS = new Set(['id_prov', 'id_dpto', 'id_localidad']);

// Valores que se escriben en los campos validado / modificado (mismo formato que la base central).
export const SI = 'Si';
export const NO = 'No';
export const SIN_DATO = '-';

// ---------- Catálogos (propuesta, a ajustar con el equipo) ----------

export const CATALOGOS = {
  tipo_terreno: ['Edificado', 'No edificado'],
  tipo_no_edificado: ['Baldío', 'Espacio verde / plaza', 'Cancha / espacio deportivo', 'Huerta', 'Basural', 'Otro'],
  tipo_edificacion: ['Vivienda', 'No vivienda', 'Mixto'],
  tipo_vivienda: ['Casa', 'Edificio'],
  tipo_no_vivienda: ['Comercio', 'Comedor / merendero', 'Espacio comunitario', 'Culto', 'Educación',
    'Salud', 'Unidad complementaria', 'Taller / productivo', 'Equipamiento urbano', 'Otro'],
  tipo_construccion: ['Habitada', 'En construcción', 'Deshabitada', 'Derrumbe / ruina'],
  servicio: ['Sí', 'No', 'Sin dato'],
  calzada: ['Asfalto', 'Hormigón', 'Mejorado', 'Tierra', 'Sin dato'],
};

const esVivienda = (p) => ['Vivienda', 'Mixto'].includes(p.tipo_edificacion);
const esNoVivienda = (p) => ['No vivienda', 'Mixto'].includes(p.tipo_edificacion);

// Campos de cada formulario.
//   tipo: numero | texto | opciones (botones o lista)
//   si(p): el campo se muestra solo si se cumple; si no, se guarda "-".
export const FORMULARIOS = {
  barrios: [
    { campo: 'nombre_barrio', tipo: 'texto', etiqueta: 'Nombre del barrio' },
    { campo: 'otros_nombres', tipo: 'texto', etiqueta: 'Otros nombres con que se lo conoce' },
    { campo: 'cant_viviendas_estimada', tipo: 'numero', etiqueta: 'Cantidad de viviendas (estimado)' },
    { campo: 'cant_familias_estimada', tipo: 'numero', etiqueta: 'Cantidad de familias (estimado)' },
    { campo: 'observaciones', tipo: 'texto', etiqueta: 'Observaciones' },
  ],
  manzanas: [
    { campo: 'manzana', tipo: 'numero', etiqueta: 'Número de manzana' },
    { campo: 'letra_manzana', tipo: 'texto', etiqueta: 'Letra (si tiene)', corto: true },
  ],
  terrenos: [
    { campo: 'terreno', tipo: 'numero', etiqueta: 'Número de terreno' },
    { campo: 'letra_terreno', tipo: 'texto', etiqueta: 'Letra (si tiene)', corto: true },
    { campo: 'direccion', tipo: 'texto', etiqueta: 'Dirección' },
    { campo: 'tipo_terreno', tipo: 'opciones', etiqueta: 'Tipo de terreno', opciones: CATALOGOS.tipo_terreno },
    { campo: 'tipo_no_edificado', tipo: 'opciones', etiqueta: '¿Qué hay?', opciones: CATALOGOS.tipo_no_edificado,
      si: (p) => p.tipo_terreno === 'No edificado' },
  ],
  edificaciones: [
    { campo: 'nro_edificacion', tipo: 'numero', etiqueta: 'Número (de adelante hacia atrás)' },
    { campo: 'tipo_edificacion', tipo: 'opciones', etiqueta: 'Uso', opciones: CATALOGOS.tipo_edificacion },
    // "Casa" = 1 vivienda; "Edificio" = varias viviendas que no se distinguen en la imagen.
    // No es un campo de la base: se guarda en nro_total_viviendas.
    { campo: '_tipo_vivienda', tipo: 'opciones', etiqueta: 'Tipo de vivienda', opciones: CATALOGOS.tipo_vivienda, si: esVivienda },
    { campo: 'nro_total_viviendas', tipo: 'numero', etiqueta: 'Cantidad de viviendas', min: 2,
      si: (p) => esVivienda(p) && p._tipo_vivienda === 'Edificio' },
    { campo: 'letra_nro_vivienda', tipo: 'texto', etiqueta: 'Letras / números de las viviendas', corto: false,
      si: (p) => esVivienda(p) && p._tipo_vivienda === 'Edificio' },
    { campo: 'tipo_no_vivienda', tipo: 'opciones', etiqueta: 'Uso no vivienda', opciones: CATALOGOS.tipo_no_vivienda, si: esNoVivienda },
    { campo: 'tipo_construccion', tipo: 'opciones', etiqueta: 'Estado', opciones: CATALOGOS.tipo_construccion },
    { campo: 'alias', tipo: 'texto', etiqueta: 'Nombre o referencia (ej: "Comedor Los Pibes")' },
  ],
  calles: [
    { campo: 'nombre', tipo: 'texto', etiqueta: 'Nombre de la calle o pasillo' },
    { campo: 'calzada', tipo: 'opciones', etiqueta: 'Calzada', opciones: CATALOGOS.calzada },
    ...['agua', 'luz', 'gas', 'cloaca', 'alumbrado', 'veredas'].map((s) => ({
      campo: `serv_${s}`, tipo: 'opciones', etiqueta: NOMBRES_CAMPO[`serv_${s}`], opciones: CATALOGOS.servicio, fila: true,
    })),
  ],
};

// Prepara las propiedades para el formulario (campos derivados).
export function aFormulario(capa, p) {
  const v = { ...p };
  for (const def of FORMULARIOS[capa]) {
    if ((def.tipo === 'texto' || def.tipo === 'numero') && (v[def.campo] === SIN_DATO || v[def.campo] == null)) v[def.campo] = '';
  }
  if (capa === 'edificaciones') {
    v._tipo_vivienda = Number(p.nro_total_viviendas) > 1 ? 'Edificio' : 'Casa';
  }
  if (capa === 'calles' && /sin completar/i.test(v.nombre || '')) v.nombre = '';
  return v;
}

// Convierte lo cargado en el formulario al formato de la base central.
export function desdeFormulario(capa, v) {
  const out = { ...v };
  for (const def of FORMULARIOS[capa]) {
    if (def.si && !def.si(v)) out[def.campo] = SIN_DATO;
    if (def.tipo === 'numero' && out[def.campo] !== SIN_DATO) {
      const n = Number(out[def.campo]);
      out[def.campo] = out[def.campo] === '' || !Number.isFinite(n) ? null : n;
    }
    if (def.tipo === 'texto' && typeof out[def.campo] === 'string') {
      out[def.campo] = out[def.campo].trim() || SIN_DATO;
    }
  }
  if (capa === 'edificaciones') {
    if (esVivienda(v) && v._tipo_vivienda === 'Casa') {
      out.nro_total_viviendas = 1;
      out.letra_nro_vivienda = SIN_DATO;
    }
    if (!esVivienda(v)) out.nro_total_viviendas = 0;
    delete out._tipo_vivienda;
  }
  if (capa === 'calles' && !out.nombre) out.nombre = 'Sin completar dato';
  return out;
}
