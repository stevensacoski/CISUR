// Prueba automática de las funciones del servidor (contra servidor_prueba.mjs ya corriendo).
//   node probar_servidor.mjs
import assert from 'node:assert/strict';

const URL_BASE = process.env.SERVIDOR || 'http://localhost:8790';
const BARRIO = 999001; // barrio de prueba, se reemplaza en cada corrida

async function ingresar(email, password = 'prueba123') {
  const r = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  return { ok: r.ok, datos: await r.json() };
}

function cliente(token) {
  return async (fn, args = {}) => {
    const r = await fetch(`${URL_BASE}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: 'x', Authorization: `Bearer ${token}` },
      body: JSON.stringify(args),
    });
    const d = await r.json();
    if (!r.ok) { const e = new Error(d.message); e.datos = d; throw e; }
    return d;
  };
}

let n = 0;
const ok = (txt) => console.log(`✓ ${++n}. ${txt}`);
const uuid = () => crypto.randomUUID();
const cambio = (uid, tipo, cambios) => {
  const [, capa, id] = uid.split('/');
  return { uuid: uuid(), uid, capa, id, tipo, cambios, fecha: new Date().toISOString() };
};

// --- Ingreso
assert.equal((await ingresar('gabinete@prueba.local', 'mal')).ok, false);
assert.equal((await ingresar('nadie@prueba.local')).ok, false);
const gab = cliente((await ingresar('gabinete@prueba.local')).datos.access_token);
const c1 = cliente((await ingresar('campo1@prueba.local')).datos.access_token);
const c2 = cliente((await ingresar('campo2@prueba.local')).datos.access_token);
const anon = cliente('');
ok('ingreso: rechaza clave mala y usuario no habilitado');

assert.equal((await c1('pc_quien_soy')).rol, 'campo');
await assert.rejects(anon('pc_quien_soy'), /permission denied|sin_permiso/);
ok('quién soy / sin sesión no entra');

// --- Publicar
const T = (id, extra = {}) => ({
  uid: `${BARRIO}/terrenos/${id}`, capa: 'terrenos', id: String(id),
  geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
  properties: { id_terreno: id, terreno: id, direccion: '-', validado: 'No', modificado: 'No', ...extra },
});
const barrio = { id: BARRIO, nombre: 'Prueba', propiedades: { nombre_barrio: 'Prueba' }, resumen: { terrenos: 3 }, imagenes: [] };
await assert.rejects(c1('pc_publicar_inicio', { p_barrio: barrio, p_reemplazar: true }), /solo_gabinete/);
await gab('pc_publicar_inicio', { p_barrio: barrio, p_reemplazar: true });
await assert.rejects(gab('pc_publicar_inicio', { p_barrio: barrio }), /ya_existe/);
await gab('pc_publicar_inicio', { p_barrio: barrio, p_reemplazar: true });
await gab('pc_publicar_lote', { p_barrio: BARRIO, p_features: [T(1), T(2), T(3)], p_tablas: [{ nombre: 'integrantes', filas: [{ a: 1 }] }] });
ok('publicar: solo gabinete, no pisa sin permiso, reemplaza si se pide');

const lista = await c1('pc_listar_barrios');
assert.ok(lista.some((b) => b.id === BARRIO));
const d1 = await c1('pc_descargar', { p_barrio: BARRIO });
const d2 = await c2('pc_descargar', { p_barrio: BARRIO });
assert.equal(d1.features.length, 3);
assert.equal(d1.tablas[0].nombre, 'integrantes');
ok('listar y descargar barrio');

// --- Sincronizar: cambio simple + reintento idempotente
const u1 = `${BARRIO}/terrenos/1`;
const ca = cambio(u1, 'atributos', { direccion: ['-', 'Calle 1 nº 10'], modificado: ['No', 'Si'] });
const s1 = await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [ca], p_desde: d1.version });
assert.deepEqual(s1.aplicados, [ca.uuid]);
assert.equal(s1.conflictos.length, 0);
assert.equal(s1.features.length, 1);
assert.equal(s1.features[0].properties.direccion, 'Calle 1 nº 10');
const v1 = s1.features[0].version;
const s1b = await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [ca], p_desde: s1.version });
assert.deepEqual(s1b.aplicados, [ca.uuid]);
assert.equal(s1b.features.length, 0, 'el reintento no vuelve a aplicar');
ok('sincronizar un cambio; reintentar no lo duplica');

// --- Otro teléfono recibe el cambio
const s2 = await c2('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [], p_desde: d2.version });
assert.equal(s2.features.length, 1);
assert.equal(s2.features[0].version, v1);
assert.equal(s2.features[0].actualizado_por, 'campo1@prueba.local');
ok('el otro teléfono recibe lo cambiado');

// --- Conflicto: los dos cambian la dirección del terreno 2 sin sincronizar
const u2 = `${BARRIO}/terrenos/2`;
await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u2, 'atributos', { direccion: ['-', 'A'] })], p_desde: 0 });
const s3 = await c2('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u2, 'atributos', { direccion: ['-', 'B'] })], p_desde: 0 });
assert.equal(s3.conflictos.length, 1);
assert.equal(s3.conflictos[0].campo, 'direccion');
assert.equal(s3.conflictos[0].otro_usuario, 'campo1@prueba.local');
assert.equal(s3.features.find((f) => f.uid === u2).properties.direccion, 'B');
ok('conflicto en el mismo dato: queda el último y se avisa');

// --- Mismo valor en los dos: no es conflicto. "Sin dato" ('-', '', null) y 1 vs "1" tampoco.
await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u2, 'validar', { validado: ['No', 'Si'] })] });
const s4 = await c2('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [
  cambio(u2, 'validar', { validado: ['No', 'Si'] }),
  cambio(u2, 'atributos', { terreno: ['2', '20'], letra_terreno: [null, 'A'] }),
] });
assert.equal(s4.conflictos.length, 0);
ok('sin conflictos falsos (mismo valor, sin dato, número vs texto)');

// --- Datos distintos del mismo elemento: no hay conflicto, se combinan
const u3 = `${BARRIO}/terrenos/3`;
await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u3, 'atributos', { direccion: ['-', 'X'] })] });
const s5 = await c2('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u3, 'atributos', { tipo_terreno: [null, 'Edificado'] })] });
assert.equal(s5.conflictos.length, 0);
const t3 = s5.features.find((f) => f.uid === u3).properties;
assert.equal(t3.direccion, 'X');
assert.equal(t3.tipo_terreno, 'Edificado');
ok('cambios en datos distintos se combinan');

// --- Geometría: conflicto si dos cambian la forma
const g0 = T(3).geometry;
const gA = { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 0]]] };
const gB = { type: 'Polygon', coordinates: [[[0, 0], [3, 0], [3, 3], [0, 0]]] };
await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u3, 'geometria', { geometria: [g0, gA] })] });
const s6 = await c2('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u3, 'geometria', { geometria: [g0, gB] })] });
assert.equal(s6.conflictos[0]?.campo, 'geometria');
ok('conflicto de forma detectado');

// --- Crear y eliminar; editar algo que otro eliminó
const nuevo = `${BARRIO}/edificaciones/nuevo-abc12345`;
const s7 = await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(nuevo, 'crear', {
  geometria: [null, gA], propiedades: [null, { id_edificacion: 'nuevo-abc12345', id_terreno: 1, validado: 'No' }],
})] });
const fn = s7.features.find((f) => f.uid === nuevo);
assert.ok(fn && fn.nuevo && fn.properties.id_terreno === 1);
await c1('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u1, 'eliminar', { eliminado: [false, true], motivo: [null, 'x'] })] });
const s8 = await c2('pc_sincronizar', { p_barrio: BARRIO, p_cambios: [cambio(u1, 'atributos', { direccion: ['Calle 1 nº 10', 'Otra'] })] });
assert.equal(s8.conflictos[0]?.detalle, 'eliminado');
const t1 = s8.features.find((f) => f.uid === u1);
assert.equal(t1.eliminado, true);
assert.equal(t1.properties.direccion, 'Calle 1 nº 10', 'no se edita lo eliminado');
ok('crear elemento nuevo; editar algo eliminado por otro avisa y no lo revive');

// --- Descargar no trae los eliminados
const d3 = await c2('pc_descargar', { p_barrio: BARRIO });
assert.ok(!d3.features.some((f) => f.uid === u1));
assert.ok(d3.features.some((f) => f.uid === nuevo));
ok('descargar no trae lo eliminado y sí lo nuevo');

await assert.rejects(c1('pc_sincronizar', { p_barrio: 1, p_cambios: [] }), /barrio_inexistente/);
ok('barrio que no está en el servidor');

console.log(`\nTodo bien: ${n} pruebas.`);
