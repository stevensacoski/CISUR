// Servidor de PRUEBA que imita lo que la app usa de Supabase, para desarrollar sin internet.
// Corre la misma base (supabase/esquema.sql) en PGlite (Postgres en WebAssembly), en memoria.
//
//   cd pruebas && npm install && node servidor_prueba.mjs        → http://localhost:8790
//
// Abrir la app con ?servidor=http://localhost:8790 para usarlo en lugar del Supabase real.
// Usuarios de prueba (contraseña de todos: prueba123):
//   gabinete@prueba.local (gabinete) · campo1@prueba.local · campo2@prueba.local (campo)
//
// Imita: /auth/v1/token (password y refresh_token), /rest/v1/rpc/<función>,
//        /storage/v1/object/... (subir y bajar archivos).

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const PUERTO = Number(process.env.PUERTO || 8790);
const CLAVE_PRUEBA = 'prueba123';
const DURACION_TOKEN = Number(process.env.DURACION_TOKEN || 3600); // segundos

const db = new PGlite();

// Lo mínimo de Supabase que el esquema necesita: roles, auth.jwt() y storage.
await db.exec(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  end $$;
  create schema if not exists auth;
  create or replace function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.jwt() to anon, authenticated;
  grant usage on schema public to anon, authenticated;
  create schema if not exists storage;
  create table if not exists storage.buckets (id text primary key, name text, public boolean);
  create table if not exists storage.objects (bucket_id text, name text);
  alter table storage.objects enable row level security;
`);
await db.exec(readFileSync(new URL('../supabase/esquema.sql', import.meta.url), 'utf8'));
await db.exec(`
  insert into pc_usuarios (email, nombre, rol) values
    ('gabinete@prueba.local', 'Gabinete Prueba', 'gabinete'),
    ('campo1@prueba.local', 'Campo Uno', 'campo'),
    ('campo2@prueba.local', 'Campo Dos', 'campo')
  on conflict do nothing;
`);

const archivos = new Map(); // storage en memoria: "bucket/ruta" → Buffer

const b64 = (s) => Buffer.from(s).toString('base64url');
const deB64 = (s) => Buffer.from(s, 'base64url').toString();
const nuevoToken = (email) => `tok.${b64(email)}.${Date.now() + DURACION_TOKEN * 1000}`;

function sesion(email) {
  return {
    access_token: nuevoToken(email), token_type: 'bearer', expires_in: DURACION_TOKEN,
    refresh_token: `ref.${b64(email)}`, user: { email },
  };
}

// Devuelve el email del token, null si no hay, o 'vencido'.
function emailDe(req) {
  const m = (req.headers.authorization || '').match(/^Bearer tok\.([^.]+)\.(\d+)$/);
  if (!m) return null;
  if (Date.now() > Number(m[2])) return 'vencido';
  return deB64(m[1]);
}

async function leerCuerpo(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  return Buffer.concat(partes);
}

function responder(res, estado, cuerpo, tipo = 'application/json') {
  res.writeHead(estado, { 'Content-Type': tipo });
  res.end(tipo === 'application/json' ? JSON.stringify(cuerpo) : cuerpo);
}

// Ejecuta como el usuario del token (rol authenticated + claims), igual que PostgREST.
async function comoUsuario(email, fn) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(email ? { email, role: 'authenticated' } : {})]);
    await tx.exec(`set local role ${email ? 'authenticated' : 'anon'}`);
    return fn(tx);
  });
}

const servidor = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'apikey, authorization, content-type, x-upsert, x-client-info');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  if (req.method === 'OPTIONS') return responder(res, 204, '', 'text/plain');

  const url = new URL(req.url, `http://localhost:${PUERTO}`);
  try {
    // ---- Ingreso
    if (url.pathname === '/auth/v1/token' && req.method === 'POST') {
      const datos = JSON.parse((await leerCuerpo(req)).toString() || '{}');
      if (url.searchParams.get('grant_type') === 'password') {
        const email = String(datos.email || '').toLowerCase();
        const existe = (await db.query('select 1 from pc_usuarios where email = $1', [email])).rows.length;
        if (!existe || datos.password !== CLAVE_PRUEBA) {
          return responder(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        }
        return responder(res, 200, sesion(email));
      }
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        const m = String(datos.refresh_token || '').match(/^ref\.(.+)$/);
        if (!m) return responder(res, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
        return responder(res, 200, sesion(deB64(m[1])));
      }
    }

    const email = emailDe(req);
    if (email === 'vencido') return responder(res, 401, { code: 'PGRST301', message: 'JWT expired' });

    // ---- Funciones (PostgREST)
    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (rpc && req.method === 'POST') {
      const args = JSON.parse((await leerCuerpo(req)).toString() || '{}');
      const claves = Object.keys(args);
      const sql = `select public.${rpc[1]}(${claves.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
      const valores = claves.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k]));
      try {
        const r = await comoUsuario(email, (tx) => tx.query(sql, valores));
        return responder(res, 200, r.rows[0].r);
      } catch (e) {
        return responder(res, 400, { code: e.code || 'P0001', message: e.message, hint: e.hint || null, details: e.detail || null });
      }
    }

    // ---- Archivos (Storage)
    const sto = url.pathname.match(/^\/storage\/v1\/object\/(authenticated\/)?([^/]+)\/(.+)$/);
    if (sto) {
      const clave = `${sto[2]}/${decodeURIComponent(sto[3])}`;
      if (req.method === 'GET') {
        const ok = await comoUsuario(email, (tx) => tx.query('select public.pc_es_usuario() as ok'));
        if (!email || !ok.rows[0].ok) return responder(res, 400, { statusCode: '403', error: 'Unauthorized', message: 'sin permiso' });
        if (!archivos.has(clave)) return responder(res, 400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
        return responder(res, 200, archivos.get(clave), 'application/octet-stream');
      }
      if (req.method === 'POST' || req.method === 'PUT') {
        const ok = await comoUsuario(email, (tx) => tx.query('select public.pc_es_gabinete() as ok'));
        if (!email || !ok.rows[0].ok) {
          return responder(res, 400, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
        }
        if (archivos.has(clave) && req.headers['x-upsert'] !== 'true') {
          return responder(res, 400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
        }
        archivos.set(clave, await leerCuerpo(req));
        return responder(res, 200, { Key: clave });
      }
    }

    return responder(res, 404, { message: 'no existe' });
  } catch (e) {
    console.error(e);
    return responder(res, 500, { message: e.message });
  }
});

servidor.listen(PUERTO, '127.0.0.1', () => console.log(`Servidor de prueba en http://localhost:${PUERTO}`));
