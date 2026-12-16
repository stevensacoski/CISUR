// Pantallas: inicio (barrios cargados), estado general del barrio y mapa.
// Navegación por "#/": #/ · #/barrio/1409 · #/mapa/1409

import {
  listarBarrios, obtenerBarrio, obtenerCapa, obtenerTabla, obtenerFamilias, borrarBarrio,
  pedirPersistencia, espacio, listarCambios, todasLasFeatures, actualizarBarrio,
} from './db.js';
import { cambiarValidacion } from './edicion.js';
import { estadoFamilia, ESTADOS } from './familias.js';
import { importarBarrio } from './importar.js';
import { esValidado, CAPAS, titulo, NOMBRES_CAMPO } from './modelo.js';
import { esc, toast, ocultarToast, bytesLegibles, fechaLegible, confirmar, elegir } from './ui.js';
import { ES_PRUEBA } from './config.js';
import {
  HAY_SERVIDOR, sesion, ingresar, salir, listarBarriosServidor, descargarBarrio, sincronizar, publicarBarrio,
} from './sync.js';
import { abrirMapa, cerrarMapa } from './mapa.js';

const app = document.getElementById('app');
const ES_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
// Barrio de ejemplo para practicar: cartografía real de Salas con familias INVENTADAS.
const RUTA_EJEMPLO = 'ejemplo/salas_ejemplo.zip';

// ---------- Modo: usuario (con Supabase) o invitado (solo práctica, sin sincronizar) ----------

const ID_EJEMPLO = 1409;
const modo = () => (sesion() ? 'usuario' : localStorage.getItem('pc-modo') === 'invitado' ? 'invitado' : null);

// ---------- Pantalla de entrada ----------

function pantallaEntrada({ conFormulario = false } = {}) {
  const prueba = ES_PRUEBA ? '<span class="estado-chip mod">servidor de prueba</span>' : '';
  app.innerHTML = `
    <main class="entrada">
      <div class="entrada-marca">
        <img class="entrada-logo" src="icons/logo.svg" alt="">
        <h1>PC Carto</h1>
        <p class="entrada-lema">Cartografía de barrios populares,<br>desde el territorio</p>
        ${prueba}
      </div>
      <div class="entrada-acciones">
        ${conFormulario ? `
          <form id="ingreso" class="form" autocomplete="on">
            <label class="campo"><span class="campo-et">Correo</span>
              <input id="ing-email" type="email" autocomplete="username" required></label>
            <label class="campo"><span class="campo-et">Contraseña</span>
              <input id="ing-clave" type="password" autocomplete="current-password" required></label>
            <button class="btn btn-pri btn-bloque btn-grande" type="submit">Ingresar</button>
          </form>
          <button id="ent-volver" class="btn btn-texto btn-bloque">← Volver</button>`
        : `
          <button id="ent-usuario" class="btn btn-pri btn-bloque btn-grande" ${HAY_SERVIDOR ? '' : 'disabled'}>Entrar con usuario</button>
          <button id="ent-invitado" class="btn btn-sec btn-bloque btn-grande">Entrar como invitado</button>
          <p class="ayuda centrado">Como invitado podés practicar con un barrio de ejemplo.<br>Lo que hagas queda solo en este teléfono.</p>`}
      </div>
      <p class="entrada-pie">CISUR · Precisión Cartográfica</p>
    </main>`;

  document.getElementById('ent-usuario')?.addEventListener('click', () => pantallaEntrada({ conFormulario: true }));
  document.getElementById('ent-volver')?.addEventListener('click', () => pantallaEntrada());
  document.getElementById('ent-invitado')?.addEventListener('click', () => {
    localStorage.setItem('pc-modo', 'invitado');
    pantallaInicio();
  });
  const form = document.getElementById('ingreso');
  if (form) {
    document.getElementById('ing-email').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        toast('Ingresando…', 0);
        const s = await ingresar(document.getElementById('ing-email').value, document.getElementById('ing-clave').value);
        localStorage.removeItem('pc-modo');
        toast(`Hola, ${s.nombre || s.email}`);
        pantallaInicio();
      } catch (err) {
        toast(err.message, 5000);
        btn.disabled = false;
      }
    });
  }
}

// ---------- Inicio ----------

async function pantallaInicio() {
  const m = modo();
  if (!m) return pantallaEntrada();
  const s = sesion();
  const barrios = await listarBarrios();
  const esp = await espacio();
  const gabinete = s?.rol === 'gabinete';
  const tieneEjemplo = barrios.some((b) => b.id === ID_EJEMPLO);
  app.innerHTML = `
    <header class="barra">
      <img class="barra-logo" src="icons/logo.svg" alt="">
      <div class="barra-titulo"><strong>PC Carto</strong>
        <span>${m === 'usuario' ? `👤 ${esc(s.nombre || s.email)}${gabinete ? ' · gabinete' : ''}` : '👤 Invitado (prueba)'}${ES_PRUEBA ? ' · servidor de prueba' : ''}</span></div>
      <button id="salir" class="btn btn-chico btn-sec">Salir</button>
    </header>
    <main class="contenido">
      <h2 class="seccion">Barrios en este teléfono</h2>
      ${barrios.length ? '' : `<p class="vacio">${m === 'usuario'
        ? 'Todavía no bajaste ningún barrio.<br>Bajalo con internet, antes de salir al territorio.'
        : 'Para practicar, usá el barrio de ejemplo.'}</p>`}
      <ul class="lista-barrios">
        ${barrios.map((b) => `
          <li><a class="tarjeta" href="#/barrio/${b.id}">
            <span class="tarjeta-titulo">${esc(b.nombre)}${b.origen === 'ejemplo' ? ' <span class="estado-chip mod">práctica</span>' : ''}</span>
            <span class="tarjeta-sub">${esc(b.propiedades.localidad || '')}${b.propiedades.departamento ? `, ${esc(b.propiedades.departamento)}` : ''} · RENABAP ${b.id}</span>
            <span class="tarjeta-sub">${b.ultimaSync ? `Sincronizado el ${fechaLegible(b.ultimaSync)}` : `Cargado el ${fechaLegible(b.cargado)}`}</span>
          </a></li>`).join('')}
      </ul>
      ${m === 'usuario' ? '<a class="btn btn-pri btn-bloque btn-grande" href="#/servidor">⬇ Bajar barrio del servidor</a>' : ''}
      ${tieneEjemplo ? '' : `<button id="ejemplo" class="btn ${m === 'usuario' ? 'btn-sec' : 'btn-pri btn-grande'} btn-bloque">Usar barrio de ejemplo</button>`}
      ${gabinete ? `
        <h2 class="seccion">Gabinete</h2>
        <label class="btn btn-sec btn-bloque">Cargar barrio desde .zip (para publicarlo)
          <input id="archivo" type="file" accept=".zip,.geojson,.json,.csv,.mbtiles" multiple hidden></label>` : ''}
      ${esp ? `<p class="ayuda pie">Espacio usado: ${bytesLegibles(esp.usado)}
        ${esp.persistente ? '· Datos protegidos ✓' : ''}</p>` : ''}
    </main>`;

  document.getElementById('archivo')?.addEventListener('change', (e) => cargar([...e.target.files]));
  document.getElementById('salir').addEventListener('click', async () => {
    const txt = m === 'usuario'
      ? '¿Salir de tu usuario en este teléfono? Los barrios y los cambios quedan guardados.'
      : '¿Salir del modo invitado?';
    if (!(await confirmar(txt, { si: 'Salir' }))) return;
    salir();
    localStorage.removeItem('pc-modo');
    pantallaEntrada();
  });
  document.getElementById('ejemplo')?.addEventListener('click', async () => {
    try {
      toast('Preparando el barrio de ejemplo…', 0);
      const r = await fetch(RUTA_EJEMPLO);
      if (!r.ok) throw new Error('No encontré el barrio de ejemplo.');
      const blob = await r.blob();
      const b = await importarBarrio([new File([blob], 'salas_ejemplo.zip')], (t) => toast(t, 0));
      await actualizarBarrio({ ...b, origen: 'ejemplo' });
      await pedirPersistencia();
      ocultarToast();
      location.hash = `#/barrio/${b.id}`;
    } catch (err) {
      console.error(err);
      toast(err.message, 5000);
    }
  });
}

async function pantallaServidor() {
  app.innerHTML = `
    <header class="barra">
      <a class="btn-icono" href="#/" aria-label="Volver">←</a>
      <div class="barra-titulo"><strong>Barrios del servidor</strong><span>Elegí cuál bajar al teléfono</span></div>
    </header>
    <main class="contenido"><p class="vacio">Buscando barrios…</p></main>`;
  const main = app.querySelector('main');
  let lista;
  try {
    lista = await listarBarriosServidor();
  } catch (err) {
    main.innerHTML = `<p class="vacio">${esc(err.message)}</p><a class="btn btn-sec btn-bloque" href="#/">Volver</a>`;
    return;
  }
  const locales = new Map((await listarBarrios()).map((b) => [b.id, b]));
  main.innerHTML = lista.length ? `<ul class="lista-barrios">${lista.map((b) => {
    const p = b.propiedades || {};
    const pesa = (b.imagenes || []).reduce((t, i) => t + (i.tamano || 0), 0);
    return `<li><div class="tarjeta">
      <span class="tarjeta-titulo">${esc(b.nombre)}</span>
      <span class="tarjeta-sub">${esc(p.localidad || '')}${p.departamento ? `, ${esc(p.departamento)}` : ''} · RENABAP ${b.id}</span>
      <span class="tarjeta-sub">${b.ultimo_cambio ? `Último cambio: ${fechaLegible(b.ultimo_cambio)}` : `Publicado el ${fechaLegible(b.publicado_en)}`}${pesa ? ` · ${bytesLegibles(pesa)}` : ''}</span>
      <button class="btn btn-chico ${locales.has(b.id) ? 'btn-sec' : 'btn-pri'}" data-bajar="${b.id}">${locales.has(b.id) ? 'Ya está en el teléfono · Bajar de nuevo' : '⬇ Bajar'}</button>
    </div></li>`;
  }).join('')}</ul>` : '<p class="vacio">Todavía no hay barrios publicados. El gabinete los publica desde su teléfono o PC.</p>';

  main.addEventListener('click', async (e) => {
    const id = Number(e.target.closest('[data-bajar]')?.dataset.bajar);
    if (!id) return;
    if (locales.has(id)) {
      const pend = (await listarCambios(id)).filter((c) => !c.enviado).length;
      if (pend) { toast(`Primero sincronizá: hay ${pend} cambios de este barrio sin enviar.`, 4000); return; }
      if (!(await confirmar('¿Bajar de nuevo este barrio? Se reemplaza lo que hay en el teléfono.', { si: 'Bajar' }))) return;
    }
    try {
      const b = await descargarBarrio(id, (t) => toast(t, 0));
      await pedirPersistencia();
      toast(`Barrio ${b.nombre} listo para trabajar sin internet.`);
      location.hash = `#/barrio/${id}`;
    } catch (err) {
      console.error(err);
      toast(err.message, 6000);
    }
  });
}

// Texto para contarle a la persona qué pasó al sincronizar.
async function contarResultado(barrioId, r) {
  const todas = new Map((await todasLasFeatures(barrioId)).map((x) => [x.uid, x]));
  const nombre = async (uid) => {
    const [, capa, id] = uid.split('/');
    const f = todas.get(uid);
    if (capa === 'familias') return `la familia ${f?.properties.apellido_nombre_responsable || id}`;
    return f ? titulo(capa, f.properties).toLowerCase() : `${CAPAS[capa]?.nombre?.toLowerCase() || capa} ${id}`;
  };
  const quien = (e) => (e ? e.split('@')[0] : 'otra persona');
  const lineas = [];
  for (const c of r.conflictos) {
    const n = await nombre(c.uid);
    if (c.detalle === 'eliminado') lineas.push(`• ${n}: lo había eliminado ${quien(c.otro_usuario)}; tu cambio no se aplicó.`);
    else if (c.detalle === 'no_existe') lineas.push(`• ${n}: ya no existe en el servidor.`);
    else lineas.push(`• ${n}: ${quien(c.otro_usuario)} también cambió ${c.campo === 'geometria' ? 'la forma' : `"${(NOMBRES_CAMPO[c.campo] || c.campo).toLowerCase()}"`}. Quedó lo tuyo.`);
  }
  for (const s of r.superposiciones) {
    lineas.push(`• ${await nombre(s.uid)} se pisa un ${Math.round(s.pct * 100)}% con ${await nombre(s.con)}, que dibujó ${quien(s.otro_usuario)}. Pónganse de acuerdo y corríjanlo.`);
  }
  return lineas;
}

async function cargar(files) {
  if (!files.length) return;
  try {
    const b = await importarBarrio(
      files,
      (t) => toast(t, 0),
      (nombre, pendientes) => confirmar(
        `"${nombre}" ya está cargado en este teléfono. ¿Reemplazarlo con estos archivos?`
        + (pendientes ? ` ATENCIÓN: se pierden ${pendientes} cambios que todavía no se sincronizaron.` : ''),
        { si: 'Reemplazar', peligro: true },
      ),
    );
    await pedirPersistencia();
    toast(`Barrio ${b.nombre} cargado.`);
    location.hash = `#/barrio/${b.id}`;
  } catch (err) {
    console.error(err);
    toast(err.message || 'No se pudo cargar el barrio.', 6000);
  }
}

// ---------- Estado general del barrio ----------

async function contar(barrioId) {
  const filas = [];
  const iconos = { manzanas: '▦', terrenos: '▭', edificaciones: '⌂', calles: '〰' };
  for (const capa of ['manzanas', 'terrenos', 'edificaciones']) {
    const fs = await obtenerCapa(barrioId, capa);
    const v = fs.filter((f) => esValidado(f.properties.validado)).length;
    filas.push({ capa, nombre: CAPAS[capa].plural, icono: iconos[capa], v, n: fs.length - v });
  }
  const familias = await obtenerFamilias(barrioId);
  if (familias.length) {
    const est = familias.map(estadoFamilia);
    const cuenta = (e) => est.filter((x) => x === e).length;
    const nuevas = familias.filter((f) => f.nuevo).length;
    const pendientes = cuenta('Pendiente');
    const extra = [
      `${cuenta(ESTADOS.UBICADA)} ubicadas`,
      nuevas && `${nuevas} nuevas`,
      cuenta(ESTADOS.MUDO) && `${cuenta(ESTADOS.MUDO)} se mudaron`,
      cuenta(ESTADOS.NO_ENC) && `${cuenta(ESTADOS.NO_ENC)} no encontradas`,
    ].filter(Boolean).join(' · ');
    filas.push({ capa: 'familias', nombre: 'Familias', icono: '👪', v: familias.length - pendientes, n: pendientes, extra });
  }
  const calles = await obtenerCapa(barrioId, 'calles');
  const vc = calles.filter((f) => esValidado(f.properties.validado)).length;
  filas.push({ capa: 'calles', nombre: 'Calles', icono: iconos.calles, v: vc, n: calles.length - vc });
  return filas;
}

async function pantallaBarrio(id) {
  const b = await obtenerBarrio(id);
  if (!b) { location.hash = '#/'; return; }
  const filas = await contar(id);
  const img = b.imagenes || [];
  const fBarrio = (await obtenerCapa(id, 'barrios'))[0];
  const barrioOk = fBarrio && esValidado(fBarrio.properties.validado);
  const pendientes = (await listarCambios(id)).filter((c) => !c.enviado).length;
  app.innerHTML = `
    <header class="barra">
      <a class="btn-icono" href="#/" aria-label="Volver">←</a>
      <div class="barra-titulo"><strong>${esc(b.nombre)}</strong><span>RENABAP ${b.id} · ${esc(b.propiedades.localidad || '')}</span></div>
    </header>
    <main class="contenido">
      ${fBarrio ? `<div class="barrio-val ${barrioOk ? 'ok' : ''}">
        <div><strong>${barrioOk ? '✓ Barrio validado' : 'Barrio sin validar'}</strong>
          <small>${barrioOk ? 'Ya se pueden trabajar las manzanas.' : 'Confirmá que es el barrio correcto para empezar a trabajar.'}</small></div>
        <button id="val-barrio" class="btn btn-chico ${barrioOk ? 'btn-sec' : 'btn-ok'}">${barrioOk ? 'Desvalidar' : 'Validar'}</button>
      </div>` : ''}
      <div class="estado">
        <div class="estado-cab"><span>Estado general</span><span class="ok">Validadas</span><span class="no">Sin validar</span></div>
        ${filas.map((f) => `
          <div class="estado-fila">
            <span class="estado-nombre"><span class="estado-icono">${f.icono}</span>${esc(f.nombre)}
              ${f.extra ? `<small>${esc(f.extra)}</small>` : ''}</span>
            <span class="ok">${f.v}</span><span class="no">${f.n}</span>
          </div>`).join('')}
      </div>
      <a class="btn btn-pri btn-bloque btn-grande" href="#/mapa/${b.id}">Abrir mapa</a>
      ${b.origen === 'ejemplo' || !sesion()
        ? `<p class="aviso-invitado">${b.origen === 'ejemplo' ? 'Barrio de práctica' : 'Modo invitado'}: lo que hagas queda solo en este teléfono, no se sincroniza.</p>`
        : `<button id="sincronizar" class="btn btn-sec btn-bloque">⇅ Sincronizar${pendientes ? ` (${pendientes})` : ''}</button>`}
      <p class="ayuda centrado">${b.origen === 'ejemplo' || !sesion() ? '' : pendientes
        ? `${pendientes} ${pendientes === 1 ? 'cambio guardado' : 'cambios guardados'} en el teléfono, sin sincronizar.`
        : 'No hay cambios pendientes de sincronizar.'}
        ${b.ultimaSync ? `<br>Última sincronización: ${fechaLegible(b.ultimaSync)} ${new Date(b.ultimaSync).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
      ${HAY_SERVIDOR && sesion()?.rol === 'gabinete' ? `<button id="publicar" class="btn btn-sec btn-bloque">☁ Publicar en el servidor</button>
        <p class="ayuda centrado">Sube este barrio para que los equipos lo bajen.</p>` : ''}
      <h2 class="seccion">Imágenes satelitales</h2>
      ${img.length ? `<ul class="lista-simple">${img.map((i) => `
        <li>${esc(i.nombre)}<small>${i.fecha ? `Fecha: ${fechaLegible(i.fecha)} · ` : ''}zoom ${i.minzoom}–${i.maxzoom} · ${bytesLegibles(i.tamano)}</small></li>`).join('')}</ul>`
        : '<p class="vacio">Este barrio no tiene imagen. El mapa se va a ver sin fondo.</p>'}
      <button id="borrar" class="btn btn-texto-peligro">Quitar este barrio del teléfono</button>
    </main>`;

  document.getElementById('val-barrio')?.addEventListener('click', async () => {
    const msg = barrioOk
      ? `¿Desvalidar el barrio ${b.nombre}? Lo ya validado adentro se mantiene.`
      : `¿Validar el barrio ${b.nombre}? Confirmá que es el barrio correcto.`;
    if (!(await confirmar(msg, { si: barrioOk ? 'Desvalidar' : 'Validar barrio' }))) return;
    await cambiarValidacion(fBarrio, !barrioOk);
    pantallaBarrio(id);
  });

  document.getElementById('sincronizar')?.addEventListener('click', async (e) => {
    if (!sesion()) { toast('Primero ingresá con tu usuario (en la pantalla de inicio).', 4000); return; }
    e.target.disabled = true;
    try {
      const r = await sincronizar(id, (t) => toast(t, 0));
      const lineas = await contarResultado(id, r);
      const resumen = `Listo: ${r.enviados} ${r.enviados === 1 ? 'cambio enviado' : 'cambios enviados'}, `
        + `${r.recibidos} ${r.recibidos === 1 ? 'elemento actualizado' : 'elementos actualizados'} por otras personas.`;
      if (lineas.length) {
        ocultarToast();
        await elegir(`${resumen}\n\nPara revisar:\n${lineas.join('\n')}\n\nQueda anotado para el gabinete.`, [{ id: 'ok', texto: 'Entendido', principal: true }], { sinCancelar: true });
      } else toast(resumen, 3500);
    } catch (err) {
      console.error(err);
      toast(err.message, 6000);
    }
    pantallaBarrio(id);
  });

  document.getElementById('publicar')?.addEventListener('click', async (e) => {
    let reemplazar = false;
    let lista = [];
    try { lista = await listarBarriosServidor(); } catch (err) { toast(err.message, 5000); return; }
    if (lista.some((x) => x.id === id)) {
      const ok1 = await confirmar(`"${b.nombre}" ya está en el servidor. ¿Reemplazarlo con lo de este teléfono? Se pierde todo lo que los equipos sincronizaron de este barrio.`, { si: 'Reemplazar', peligro: true });
      if (!ok1) return;
      const ok2 = await confirmar('Confirmá otra vez: ¿reemplazar el barrio en el servidor?', { si: 'Sí, reemplazar', peligro: true });
      if (!ok2) return;
      reemplazar = true;
    } else if (!(await confirmar(`¿Publicar "${b.nombre}" en el servidor?`, { si: 'Publicar' }))) return;
    e.target.disabled = true;
    try {
      await publicarBarrio(id, reemplazar, (t) => toast(t, 0));
      toast('Barrio publicado ✓. Ya lo pueden bajar los equipos.', 4000);
    } catch (err) {
      console.error(err);
      toast(err.message, 6000);
    }
    pantallaBarrio(id);
  });

  document.getElementById('borrar').addEventListener('click', async () => {
    const ok = await confirmar(`¿Quitar "${b.nombre}" de este teléfono? Se borra todo lo cargado de este barrio`
      + (pendientes ? `, incluidos ${pendientes} cambios sin sincronizar.` : '.'), { si: 'Quitar', peligro: true });
    if (!ok) return;
    await borrarBarrio(id);
    toast('Barrio quitado.');
    location.hash = '#/';
  });
}

// ---------- Navegación ----------

async function enrutar() {
  ocultarToast();
  cerrarMapa();
  const partes = location.hash.replace(/^#\/?/, '').split('/');
  try {
    if (partes[0] === 'barrio' && partes[1]) await pantallaBarrio(Number(partes[1]));
    else if (partes[0] === 'mapa' && partes[1]) await abrirMapa(app, Number(partes[1]));
    else if (partes[0] === 'servidor') await pantallaServidor();
    else await pantallaInicio();
  } catch (err) {
    console.error(err);
    app.innerHTML = `<main class="contenido"><p class="vacio">Algo falló: ${esc(err.message)}</p>
      <a class="btn btn-sec btn-bloque" href="#/">Volver al inicio</a></main>`;
  }
}

window.addEventListener('hashchange', enrutar);
enrutar();

// Modo sin conexión: guarda la app en el teléfono.
// En la PC de desarrollo solo se activa con ?offline, para no quedar viendo versiones viejas.
if ('serviceWorker' in navigator && (!ES_LOCAL || location.search.includes('offline'))) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Sin modo offline:', e));
  });
}
