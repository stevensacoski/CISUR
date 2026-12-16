-- PC · Precisión Cartográfica — base de datos en Supabase.
--
-- Cómo usarlo: en Supabase → SQL Editor → pegar TODO este archivo → Run.
-- Se puede volver a correr: no borra datos (crea lo que falta y reemplaza las funciones).
--
-- Idea general:
--   * Las tablas no se pueden leer ni escribir directamente desde la app (RLS sin políticas).
--     Todo pasa por las funciones pc_* de abajo, que controlan quién es el usuario.
--   * Solo pueden entrar los correos cargados en pc_usuarios (rol 'campo' o 'gabinete').
--   * Cada elemento (manzana, terreno, edificación, calle, barrio, familia) es una fila de pc_features,
--     con su geometría y sus datos tal como vienen de la base central (mismos IDs).
--   * Cada cambio hecho en un teléfono llega con un uuid: si se manda dos veces, se aplica una sola.
--   * Si dos personas cambiaron el mismo dato, queda el último que sincronizó y se anota en
--     pc_conflictos para que el gabinete lo revise.

-- ---------------------------------------------------------------- Tablas

create table if not exists pc_usuarios (
  email   text primary key,               -- en minúsculas
  nombre  text,
  rol     text not null default 'campo' check (rol in ('campo', 'gabinete')),
  activo  boolean not null default true
);

create table if not exists pc_barrios (
  id             bigint primary key,      -- id_renabap
  nombre         text,
  propiedades    jsonb,
  resumen        jsonb,
  imagenes       jsonb not null default '[]',  -- [{nombre, ruta, fecha, minzoom, maxzoom, tamano, ...}]
  publicado_en   timestamptz not null default now(),
  publicado_por  text
);

create sequence if not exists pc_seq;

create table if not exists pc_features (
  uid              text primary key,      -- "barrio/capa/id"
  barrio           bigint not null references pc_barrios (id) on delete cascade,
  capa             text not null,
  id               text not null,
  geometry         jsonb,
  properties       jsonb not null default '{}',
  nuevo            boolean not null default false,
  eliminado        boolean not null default false,
  aviso            text,
  version          bigint not null default nextval('pc_seq'),
  actualizado_por  text,
  actualizado_en   timestamptz not null default now()
);
create index if not exists pc_features_barrio_version on pc_features (barrio, version);

create table if not exists pc_tablas (          -- integrantes de las familias, etc.
  barrio  bigint not null references pc_barrios (id) on delete cascade,
  nombre  text not null,
  filas   jsonb not null default '[]',
  primary key (barrio, nombre)
);

create table if not exists pc_cambios (          -- historial completo de lo hecho en territorio
  uuid       uuid primary key,
  barrio     bigint,
  uid        text,
  capa       text,
  id         text,
  tipo       text,
  cambios    jsonb,
  fecha      timestamptz,                         -- cuándo se hizo en el teléfono
  usuario    text,
  recibido   timestamptz not null default now(),
  conflicto  boolean not null default false
);
create index if not exists pc_cambios_barrio on pc_cambios (barrio, recibido);

create table if not exists pc_conflictos (       -- para revisar en el gabinete
  id              bigserial primary key,
  cambio          uuid,
  barrio          bigint,
  uid             text,
  campo           text,
  valor_servidor  jsonb,     -- lo que había cuando llegó el cambio (lo había puesto otra persona)
  valor_anterior  jsonb,     -- lo que el teléfono creía que había
  valor_nuevo     jsonb,     -- lo que quedó
  usuario         text,
  otro_usuario    text,
  detalle         text,
  fecha           timestamptz not null default now(),
  resuelto        boolean not null default false
);
create index if not exists pc_conflictos_barrio on pc_conflictos (barrio, resuelto);

alter table pc_usuarios   enable row level security;
alter table pc_barrios    enable row level security;
alter table pc_features   enable row level security;
alter table pc_tablas     enable row level security;
alter table pc_cambios    enable row level security;
alter table pc_conflictos enable row level security;

-- ---------------------------------------------------------------- Usuario actual

create or replace function pc_email() returns text
language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create or replace function pc_yo() returns pc_usuarios
language plpgsql stable security definer set search_path = public as $$
declare u pc_usuarios;
begin
  select * into u from pc_usuarios where email = pc_email() and activo;
  if not found then
    raise exception 'sin_permiso' using hint = 'Este usuario no está habilitado en PC.';
  end if;
  return u;
end $$;

create or replace function pc_es_usuario() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from pc_usuarios where email = pc_email() and activo)
$$;

create or replace function pc_es_gabinete() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from pc_usuarios where email = pc_email() and activo and rol = 'gabinete')
$$;

create or replace function pc_quien_soy() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u pc_usuarios := pc_yo();
begin
  return jsonb_build_object('email', u.email, 'nombre', u.nombre, 'rol', u.rol);
end $$;

-- ---------------------------------------------------------------- Bajar

create or replace function pc_listar_barrios() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare u pc_usuarios := pc_yo();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', b.id, 'nombre', b.nombre, 'propiedades', b.propiedades, 'resumen', b.resumen,
      'imagenes', b.imagenes, 'publicado_en', b.publicado_en,
      'ultimo_cambio', (select max(c.recibido) from pc_cambios c where c.barrio = b.id)
    ) order by b.nombre)
    from pc_barrios b), '[]');
end $$;

create or replace function pc_feature_json(f pc_features) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'uid', f.uid, 'barrio', f.barrio, 'capa', f.capa, 'id', f.id,
    'geometry', f.geometry, 'properties', f.properties,
    'nuevo', f.nuevo, 'eliminado', f.eliminado, 'aviso', f.aviso,
    'version', f.version, 'actualizado_por', f.actualizado_por, 'actualizado_en', f.actualizado_en)
$$;

create or replace function pc_descargar(p_barrio bigint) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  u pc_usuarios := pc_yo();
  b pc_barrios;
begin
  perform pg_advisory_xact_lock(p_barrio);   -- foto consistente del barrio
  select * into b from pc_barrios where id = p_barrio;
  if not found then raise exception 'barrio_inexistente'; end if;
  return jsonb_build_object(
    'barrio', jsonb_build_object('id', b.id, 'nombre', b.nombre, 'propiedades', b.propiedades,
                                 'resumen', b.resumen, 'imagenes', b.imagenes),
    'features', coalesce((select jsonb_agg(pc_feature_json(f)) from pc_features f
                          where f.barrio = p_barrio and not f.eliminado), '[]'),
    'tablas', coalesce((select jsonb_agg(jsonb_build_object('nombre', t.nombre, 'filas', t.filas))
                        from pc_tablas t where t.barrio = p_barrio), '[]'),
    'version', coalesce((select max(version) from pc_features where barrio = p_barrio), 0));
end $$;

-- ---------------------------------------------------------------- Sincronizar

-- "Sin dato": null, '' y '-' valen lo mismo. Números y textos se comparan como texto ("1" = 1).
create or replace function pc_norm(j jsonb) returns text
language sql immutable as $$
  select case
    when j is null or j = 'null'::jsonb then ''
    when jsonb_typeof(j) = 'string' then case when j #>> '{}' in ('', '-') then '' else j #>> '{}' end
    else j::text
  end
$$;

-- p_cambios: lista de cambios del teléfono, en el orden en que se hicieron:
--   [{uuid, uid, capa, id, tipo, cambios: {campo: [antes, después]}, fecha}]
-- p_desde: versión hasta la que el teléfono ya tiene los datos.
-- Devuelve: {aplicados: [uuid], conflictos: [...], features: [lo cambiado desde p_desde], version}
create or replace function pc_sincronizar(p_barrio bigint, p_cambios jsonb, p_desde bigint default 0)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  u pc_usuarios := pc_yo();
  c jsonb;
  f pc_features;
  k text;
  antes jsonb; despues jsonb; actual jsonb;
  hubo_conflicto boolean;
  aplicados jsonb := '[]';
  conflictos jsonb := '[]';
  props jsonb;
begin
  perform pg_advisory_xact_lock(p_barrio);   -- un teléfono por vez en cada barrio
  if not exists (select 1 from pc_barrios where id = p_barrio) then
    raise exception 'barrio_inexistente';
  end if;

  for c in select * from jsonb_array_elements(coalesce(p_cambios, '[]')) loop
    -- Ya llegó antes (reintento): no se aplica de nuevo.
    if exists (select 1 from pc_cambios where uuid = (c ->> 'uuid')::uuid) then
      aplicados := aplicados || to_jsonb(c ->> 'uuid');
      continue;
    end if;
    hubo_conflicto := false;

    select * into f from pc_features where uid = c ->> 'uid' for update;

    if c ->> 'tipo' = 'crear' then
      if not found then
        props := coalesce(c #> '{cambios,propiedades,1}', '{}');
        insert into pc_features (uid, barrio, capa, id, geometry, properties, nuevo, aviso, actualizado_por)
        values (c ->> 'uid', p_barrio, c ->> 'capa', c ->> 'id', c #> '{cambios,geometria,1}', props, true,
                c #>> '{cambios,aviso,1}', u.email);
      end if;

    elsif not found then
      hubo_conflicto := true;
      insert into pc_conflictos (cambio, barrio, uid, campo, usuario, detalle)
      values ((c ->> 'uuid')::uuid, p_barrio, c ->> 'uid', null, u.email, 'El elemento no existe en el servidor');
      conflictos := conflictos || jsonb_build_object('uid', c ->> 'uid', 'campo', null,
                                   'detalle', 'no_existe', 'otro_usuario', null);

    else
      -- Otra persona lo eliminó: no se revive, se avisa.
      if f.eliminado and c ->> 'tipo' <> 'eliminar' then
        hubo_conflicto := true;
        insert into pc_conflictos (cambio, barrio, uid, campo, usuario, otro_usuario, detalle, valor_nuevo)
        values ((c ->> 'uuid')::uuid, p_barrio, f.uid, null, u.email, f.actualizado_por,
                'Lo había eliminado otra persona; el cambio no se aplicó', c -> 'cambios');
        conflictos := conflictos || jsonb_build_object('uid', f.uid, 'campo', null,
                                     'detalle', 'eliminado', 'otro_usuario', f.actualizado_por);
      else
        for k in select jsonb_object_keys(c -> 'cambios') loop
          continue when k in ('motivo', 'propiedades');
          antes := c -> 'cambios' -> k -> 0;
          despues := c -> 'cambios' -> k -> 1;
          actual := case k
            when 'geometria' then f.geometry
            when 'eliminado' then to_jsonb(f.eliminado)
            when 'aviso' then to_jsonb(f.aviso)
            else f.properties -> k end;

          -- Conflicto: lo que hay no es lo que el teléfono vio, ni lo que quiere poner.
          if pc_norm(actual) <> pc_norm(antes) and pc_norm(actual) <> pc_norm(despues) then
            hubo_conflicto := true;
            insert into pc_conflictos (cambio, barrio, uid, campo, valor_servidor, valor_anterior, valor_nuevo,
                                       usuario, otro_usuario, detalle)
            values ((c ->> 'uuid')::uuid, p_barrio, f.uid, k, actual, antes, despues, u.email,
                    f.actualizado_por, 'Dos personas cambiaron el mismo dato; quedó el último');
            conflictos := conflictos || jsonb_build_object('uid', f.uid, 'campo', k,
                                         'detalle', 'pisado', 'otro_usuario', f.actualizado_por);
          end if;

          if k = 'geometria' then f.geometry := despues;
          elsif k = 'eliminado' then f.eliminado := coalesce((despues #>> '{}')::boolean, false);
          elsif k = 'aviso' then f.aviso := despues #>> '{}';
          else f.properties := jsonb_set(coalesce(f.properties, '{}'), array[k], coalesce(despues, 'null'));
          end if;
        end loop;
        -- Al cambiar la forma sin aviso nuevo, se borra el aviso anterior (igual que en el teléfono).
        if c ->> 'tipo' = 'geometria' and not (c -> 'cambios' ? 'aviso') then f.aviso := null; end if;

        update pc_features set
          geometry = f.geometry, properties = f.properties, eliminado = f.eliminado, aviso = f.aviso,
          version = nextval('pc_seq'), actualizado_por = u.email, actualizado_en = now()
        where uid = f.uid;
      end if;
    end if;

    insert into pc_cambios (uuid, barrio, uid, capa, id, tipo, cambios, fecha, usuario, conflicto)
    values ((c ->> 'uuid')::uuid, p_barrio, c ->> 'uid', c ->> 'capa', c ->> 'id', c ->> 'tipo',
            c -> 'cambios', (c ->> 'fecha')::timestamptz, u.email, hubo_conflicto);
    aplicados := aplicados || to_jsonb(c ->> 'uuid');
  end loop;

  return jsonb_build_object(
    'aplicados', aplicados,
    'conflictos', conflictos,
    'features', coalesce((select jsonb_agg(pc_feature_json(x) order by x.version) from pc_features x
                          where x.barrio = p_barrio and x.version > coalesce(p_desde, 0)), '[]'),
    'version', coalesce((select max(version) from pc_features where barrio = p_barrio), 0));
end $$;

-- ---------------------------------------------------------------- Publicar (gabinete)

-- Paso 1: datos del barrio. Si ya existe, solo se reemplaza con p_reemplazar = true
-- (y en ese caso se borra todo lo del barrio, incluido lo hecho en territorio).
create or replace function pc_publicar_inicio(p_barrio jsonb, p_reemplazar boolean default false)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  u pc_usuarios := pc_yo();
  v_id bigint := (p_barrio ->> 'id')::bigint;
begin
  if u.rol <> 'gabinete' then raise exception 'solo_gabinete'; end if;
  perform pg_advisory_xact_lock(v_id);
  if exists (select 1 from pc_barrios where id = v_id) then
    if not p_reemplazar then raise exception 'ya_existe'; end if;
    delete from pc_features where barrio = v_id;
    delete from pc_tablas where barrio = v_id;
  end if;
  insert into pc_barrios (id, nombre, propiedades, resumen, imagenes, publicado_en, publicado_por)
  values (v_id, p_barrio ->> 'nombre', p_barrio -> 'propiedades', p_barrio -> 'resumen',
          coalesce(p_barrio -> 'imagenes', '[]'), now(), u.email)
  on conflict (id) do update set nombre = excluded.nombre, propiedades = excluded.propiedades,
    resumen = excluded.resumen, imagenes = excluded.imagenes, publicado_en = now(), publicado_por = u.email;
  return jsonb_build_object('ok', true);
end $$;

-- Paso 2 (en tandas): elementos y tablas.
create or replace function pc_publicar_lote(p_barrio bigint, p_features jsonb, p_tablas jsonb default '[]')
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare u pc_usuarios := pc_yo();
begin
  if u.rol <> 'gabinete' then raise exception 'solo_gabinete'; end if;
  perform pg_advisory_xact_lock(p_barrio);
  insert into pc_features (uid, barrio, capa, id, geometry, properties, nuevo, eliminado, aviso, actualizado_por)
  select x ->> 'uid', p_barrio, x ->> 'capa', x ->> 'id', x -> 'geometry', coalesce(x -> 'properties', '{}'),
         coalesce((x ->> 'nuevo')::boolean, false), coalesce((x ->> 'eliminado')::boolean, false),
         x ->> 'aviso', u.email
  from jsonb_array_elements(coalesce(p_features, '[]')) x
  on conflict (uid) do update set geometry = excluded.geometry, properties = excluded.properties,
    nuevo = excluded.nuevo, eliminado = excluded.eliminado, aviso = excluded.aviso,
    version = nextval('pc_seq'), actualizado_por = excluded.actualizado_por, actualizado_en = now();
  insert into pc_tablas (barrio, nombre, filas)
  select p_barrio, t ->> 'nombre', coalesce(t -> 'filas', '[]') from jsonb_array_elements(coalesce(p_tablas, '[]')) t
  on conflict (barrio, nombre) do update set filas = excluded.filas;
  return jsonb_build_object('ok', true, 'cantidad', jsonb_array_length(coalesce(p_features, '[]')));
end $$;

-- ---------------------------------------------------------------- Permisos

revoke all on function pc_yo() from public, anon;
grant execute on function pc_quien_soy(), pc_listar_barrios(), pc_descargar(bigint),
  pc_sincronizar(bigint, jsonb, bigint), pc_publicar_inicio(jsonb, boolean),
  pc_publicar_lote(bigint, jsonb, jsonb), pc_es_usuario(), pc_es_gabinete() to authenticated;
revoke execute on function pc_quien_soy(), pc_listar_barrios(), pc_descargar(bigint),
  pc_sincronizar(bigint, jsonb, bigint), pc_publicar_inicio(jsonb, boolean),
  pc_publicar_lote(bigint, jsonb, jsonb) from anon, public;

-- ---------------------------------------------------------------- Imágenes satelitales (Storage)

insert into storage.buckets (id, name, public) values ('imagenes', 'imagenes', false)
on conflict (id) do nothing;

drop policy if exists "pc leer imagenes" on storage.objects;
create policy "pc leer imagenes" on storage.objects for select to authenticated
  using (bucket_id = 'imagenes' and public.pc_es_usuario());

drop policy if exists "pc subir imagenes" on storage.objects;
create policy "pc subir imagenes" on storage.objects for insert to authenticated
  with check (bucket_id = 'imagenes' and public.pc_es_gabinete());

drop policy if exists "pc reemplazar imagenes" on storage.objects;
create policy "pc reemplazar imagenes" on storage.objects for update to authenticated
  using (bucket_id = 'imagenes' and public.pc_es_gabinete());

-- ---------------------------------------------------------------- Usuarios
-- Cargar acá los correos habilitados (además hay que crearlos en Authentication → Users).
-- insert into pc_usuarios (email, nombre, rol) values
--   ('alguien@ejemplo.org', 'Nombre Apellido', 'gabinete'),
--   ('otra@ejemplo.org', 'Nombre Apellido', 'campo')
-- on conflict (email) do update set nombre = excluded.nombre, rol = excluded.rol, activo = true;
