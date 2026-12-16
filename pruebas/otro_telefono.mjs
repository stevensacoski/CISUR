// Simula a otra persona (campo1) trabajando en el barrio 1409 desde otro teléfono.
const URL_BASE = 'http://localhost:8790';
const tok = (await (await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'campo1@prueba.local', password: 'prueba123' }) })).json()).access_token;
const rpc = async (fn, a) => { const r = await fetch(`${URL_BASE}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: 'x', Authorization: `Bearer ${tok}` }, body: JSON.stringify(a) }); return r.json(); };
const d = await rpc('pc_descargar', { p_barrio: 1409 });
const t = d.features.find((f) => f.uid === '1409/terrenos/1199481');
const otro = d.features.find((f) => f.capa === 'terrenos' && f.uid !== t.uid);
const c = (uid, tipo, cambios) => ({ uuid: crypto.randomUUID(), uid, capa: uid.split('/')[1], id: uid.split('/')[2], tipo, cambios, fecha: new Date().toISOString() });
const r = await rpc('pc_sincronizar', { p_barrio: 1409, p_desde: d.version, p_cambios: [
  c(t.uid, 'atributos', { direccion: [t.properties.direccion, 'Belgrano 118'] }),
  c('1409/edificaciones/39765', 'eliminar', { eliminado: [false, true], motivo: [null, 'no existe más'] }),
  c(otro.uid, 'validar', { validado: [otro.properties.validado, 'Si'] }),
] });
console.log('campo1 envió', r.aplicados.length, 'conflictos', r.conflictos.length, 'otro terreno', otro.id);
