# Guía: poner en marcha el servidor de PC

Son dos cuentas gratuitas, a nombre de CISUR (conviene usar un correo institucional que no sea de una
sola persona):

1. **Supabase** → la base de datos en internet (barrios, cambios, familias, usuarios).
2. **GitHub** → donde se publica la app, para abrirla desde los celulares con una dirección `https://`.

Lleva unos 30 minutos. Las contraseñas las cargás vos; a mí solo pasame lo que dice cada paso.

---

## Parte 1 — Supabase

### 1. Crear la cuenta y el proyecto
1. Entrá a <https://supabase.com> → **Start your project** → creá la cuenta.
2. **New project**:
   - *Name*: `pc-cisur`
   - *Database password*: inventá una larga y **guardala** (en un gestor de contraseñas). La app no la usa,
     pero es la llave maestra de la base.
   - *Region*: **South America (São Paulo)** (la más cercana).
   - Plan: **Free**.
3. Esperá un par de minutos a que diga que el proyecto está listo.

### 2. Crear las tablas
1. Menú de la izquierda → **SQL Editor** → **New query**.
2. Abrí el archivo [`supabase/esquema.sql`](supabase/esquema.sql), copiá **todo** y pegalo.
3. **Run**. Tiene que decir *Success. No rows returned*.

### 3. Que nadie se pueda registrar solo
1. **Authentication** → **Sign In / Providers** (o *Providers*) → **Email**.
2. Desactivá **Allow new users to sign up**. Así solo entran los usuarios que crea el gabinete.
3. Guardá.

### 4. Crear los usuarios
Para cada persona del equipo:
1. **Authentication** → **Users** → **Add user** → **Create new user**.
2. Correo y una contraseña inicial. Marcá **Auto Confirm User**.
3. Después, en **SQL Editor**, habilitala en PC (cambiando los datos):

```sql
insert into pc_usuarios (email, nombre, rol) values
  ('coordinacion@cisur.org', 'Coordinación', 'gabinete'),
  ('relevamiento1@cisur.org', 'Nombre Apellido', 'campo')
on conflict (email) do update set nombre = excluded.nombre, rol = excluded.rol, activo = true;
```

- **gabinete**: puede publicar barrios (además de todo lo demás).
- **campo**: baja barrios, edita y sincroniza.
- Para dar de baja a alguien: `update pc_usuarios set activo = false where email = '...';`

### 5. Pasame los datos de conexión
**Project Settings** → **API** (o **Data API** / **API Keys**). Necesito dos cosas:
- **Project URL** (algo como `https://abcdefghijkl.supabase.co`)
- La clave **anon public** (o **Publishable key**, que empieza con `sb_publishable_`).

Estas dos son **públicas a propósito**: sin usuario y contraseña no dan acceso a nada.
**No me pases** la *service_role* / *Secret key* ni la contraseña de la base.

### A tener en cuenta del plan gratuito
- **Se pausa si pasa una semana sin uso.** Los datos no se pierden: se reactiva desde el panel de
  Supabase con **Restore project** (tarda unos minutos). Mientras dure el piloto, alcanza con sincronizar
  algo una vez por semana.
- Límites: 500 MB de base (sobra para muchos barrios), 1 GB de archivos (imágenes satelitales) y
  **50 MB por imagen**. Si un MBTiles de QGIS pesa más, hay que exportarlo con menos zoom máximo o en JPG
  con más compresión.
- Conviene hacer cada tanto una copia: **Database** → **Backups** no está en el plan gratis, así que
  más adelante agrego un botón de "exportar todo" para el gabinete (etapa 7).

---

## Parte 2 — GitHub (para usar la app en los celulares)

1. Entrá a <https://github.com> → **Sign up** → creá la cuenta (por ejemplo `cisur-pc`).
2. Pasame el nombre de usuario. Con eso:
   - subo el proyecto a un repositorio público `pc` (los datos reales **no** van ahí: están en Supabase
     con usuario y contraseña; en el repositorio solo está la app y el barrio de ejemplo con familias inventadas),
   - activo **GitHub Pages**, y la app queda en `https://cisur-pc.github.io/pc/app/`.
3. En cada celular: abrir esa dirección en **Chrome** → menú ⋮ → **Agregar a la pantalla principal**.
   Queda como una app más y funciona sin internet.

---

## Cómo se usa una vez que está todo

**Gabinete** (una vez por barrio):
1. Entra a la app con su usuario.
2. Carga el `.zip` del barrio que arma en QGIS (como hasta ahora).
3. En la pantalla del barrio: **☁ Publicar en el servidor**.

**Equipos de campo**:
1. Con internet: entran con su usuario → **⬇ Bajar barrio del servidor**.
2. En el barrio, sin internet: validan, editan, dibujan, ubican familias.
3. Cuando tienen señal (cuando quieran, cuantas veces quieran): **⇅ Sincronizar**.
   Manda lo suyo y trae lo de los demás.

**Si dos personas tocaron lo mismo**:
- Si cambiaron datos distintos del mismo elemento, se combinan solos.
- Si cambiaron el mismo dato (o la forma), queda el último que sincronizó y se le avisa. Además, queda
  anotado en la tabla `pc_conflictos` para que el gabinete lo revise.
- Si alguien editó algo que otra persona eliminó, no se revive, y se avisa.
- Si dos dibujaron cosas que se pisan 25% o más, se avisa al sincronizar.

---

## Para desarrollo (Claude)
Servidor de prueba local que imita a Supabase, con la misma base:

```powershell
cd pruebas; npm install; node servidor_prueba.mjs
```

```powershell
node pruebas/probar_servidor.mjs
```

Para usarlo, abrir la app con `?servidor=http://localhost:8790`. Los usuarios de prueba están anotados en
`pruebas/servidor_prueba.mjs`. Para volver al servidor real: `?servidor=real`.
