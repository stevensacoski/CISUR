# PC · Precisión Cartográfica — Plan de desarrollo

App para validar y corregir en territorio, sin internet, la cartografía de barrios populares
(barrio → manzana → terreno → edificación, más calles) y ubicar a las familias en sus viviendas.
Proyecto de CISUR. Documento vivo: lo vamos ajustando a medida que avanzamos.

Última actualización: 10/12/2026

---

## 1. Decisiones tomadas

| Tema | Decisión |
|---|---|
| Nombre | **PC** (Precisión Cartográfica) |
| Escala del piloto | Grupos de 4 a 8 personas, celulares o tablets de gama media |
| Tipo de app | App web instalable que funciona sin internet (PWA). Si hiciera falta, después se empaqueta como APK |
| Dispositivos mínimos | Android 10 o superior (2019 en adelante), Chrome actualizado, 3 GB de RAM y unos 2 GB libres. También anda en iPhone y en la PC |
| Servidor | Sin servidor propio: **Supabase**, plan gratuito (base Postgres, usuarios y archivos; la geometría se guarda como GeoJSON, sin PostGIS por ahora) |
| Código | Repositorio en GitHub (gratis). Lo desarrollamos y mantenemos juntos |
| Imágenes | MBTiles generados en QGIS, como hasta ahora (Google Satellite por ser la más actualizada; más adelante se revisa) |
| Formato de datos | El mismo de la base central: mismos campos y mismos IDs. Lo nuevo se marca para que el gabinete le asigne ID definitivo |
| Bloqueo por zona | **No.** Cualquiera puede editar cualquier cosa; los choques se detectan al sincronizar |
| Sincronización | En cualquier momento en que haya señal |

**Costo del piloto: $0.** Lo único pago y opcional: publicar en Play Store (25 USD, una sola vez).
Una limitación del plan gratuito de Supabase: si pasa una semana sin uso, el proyecto se "duerme" y
hay que despertarlo con un clic desde su panel. No se pierden datos.

---

## 2. Cómo circula la información

```
Base central (gabinete)
   │  exportar barrio (GeoJSON, mismo formato que hoy)
   ▼
Supabase  ◄──── sincronizar (cuando hay señal) ────►  Celulares (trabajan offline)
   │
   │  exportar barrio (GeoPackage con IDs originales + nuevos + avisos)
   ▼
Equipo GIS: revisa avisos, prolija y carga en la base central
```

- **Antes de salir:** con internet, cada persona descarga el barrio (capas, familias e imagen).
- **En el barrio:** todo se guarda en el teléfono. Cada cambio queda en una cola de pendientes.
- **Al sincronizar:** el teléfono manda sus pendientes y recibe lo que hicieron los demás.
  - Cada cambio lleva un identificador único. Si la conexión se corta a mitad de camino, se reintenta
    sin duplicar ni perder nada (seguramente esa fue la causa de los problemas de antes).
  - Nunca se pisa en silencio el trabajo de otra persona (ver punto 4).

---

## 3. Reglas de validación

- Validar significa: "así como está (sin cambios, modificado o dibujado de cero), lo doy por cerrado".
- Se puede **desvalidar** en cualquier momento para volver a editar.
- Orden: Barrio → Manzana → Terreno → Edificación. Solo se editan los terrenos de una manzana
  validada, y solo las edificaciones de un terreno validado.
- Si se modifica una manzana después de validar sus terrenos, **los terrenos siguen validados**.
- Las calles se validan aparte, sin depender de las manzanas.
- Colores en el mapa: rojo = sin validar, verde = validado, amarillo = con aviso.

---

## 4. Tolerancia y choques (sin bloqueo por zona)

Editar con el dedo en el medio del barrio no da líneas perfectas, y después el equipo GIS prolija todo.
Por eso la app **avisa en el momento, pero no bloquea**.

**Al terminar de dibujar o editar** un polígono, la app lo compara con los que ya están en el teléfono:

| Situación | Qué hace la app |
|---|---|
| Se pisa menos de 25% con un vecino de la misma capa | Nada, se acepta (es el error normal del dedo) |
| Se pisa **25% o más** con un vecino de la misma capa (terreno con terreno, edificación con edificación) | **Cartel inmediato** que muestra la superposición resaltada en el mapa, con dos botones: **Corregir** o **Guardar igual** |
| Una edificación queda 25% o más fuera de su terreno, o un terreno fuera de su manzana | El mismo cartel inmediato |

- El porcentaje se mide sobre el polígono más chico de los dos.
- Si se elige "Guardar igual", el elemento queda con un aviso visible (borde amarillo) y en la lista de
  avisos para el gabinete.
- El 25% se puede configurar; lo ajustamos con la práctica.

**Al sincronizar**, cuando el trabajo de dos personas choca:
- **Las dos editaron el mismo elemento:** se guardan ambas versiones y se marca "conflicto". Nada se pierde.
- **Dos edificaciones nuevas casi iguales** (por ejemplo, ambas dibujaron la misma casa):
  si se superponen mucho, se sugiere unirlas. Esto se puede resolver en forma semiautomática.
- **Lo demás** queda en un listado de avisos en el GeoPackage que recibe el equipo GIS, con capa,
  elemento, tipo de problema, quiénes lo editaron y cuándo.

---

## 5. Catálogos propuestos (a ajustar)

**Terreno**
- `tipo_terreno`: Edificado / No edificado
- `tipo_no_edificado`: Baldío · Espacio verde / plaza · Cancha / espacio deportivo · Huerta · Basural · Otro

**Edificación**
- `tipo_edificacion`: Vivienda · No vivienda · **Mixto** (vivienda con negocio, algo muy común) — *nuevo*
- Si es vivienda o mixto:
  - Casa (1 vivienda) o Edificio (varias viviendas que no se distinguen en la imagen)
  - `nro_total_viviendas` y `letra_nro_vivienda` cuando es edificio
- `tipo_no_vivienda`: Comercio · Comedor / merendero · Espacio comunitario · Culto · Educación · Salud ·
  Unidad complementaria (baño, depósito, galpón) · Taller / productivo · Equipamiento urbano · Otro
- `tipo_construccion`: Habitada · En construcción · Deshabitada · Derrumbe / ruina

**Calle** (*nuevo*)
- Nombre, más servicios: agua · luz · gas · cloaca · alumbrado · veredas · asfalto
  (calzada: asfalto / hormigón / mejorado / tierra).
- Cada servicio con tres opciones: **Sí / No / Sin dato**. "Sin dato" evita confundir "no lo relevé"
  con "no tiene".

---

## 6. Familias (el módulo a repensar)

- Los datos de las familias también van a internet (Supabase, con usuario y contraseña), así no
  hay que cargar teléfono por teléfono.
- El listado de familias es **opcional por barrio**: puede ser de CVF o cualquier otro. El CVF no es obligatorio.
- Cada familia puede quedar:
  - Asignada a una vivienda
  - Se mudó / ya no vive acá
  - No encontrada
  - **Nueva** (no figuraba en el listado; se carga en el momento) — *nuevo*
- Varias familias pueden compartir una vivienda; la app lo marca sola.
- Datos mínimos de una familia nueva: nombre de la persona responsable, cantidad de integrantes,
  observación. No guardamos más datos personales de los necesarios.
- Pendiente: definir juntos qué más se quiere relevar de las familias.

---

## 7. Etapas

Cada etapa termina en algo que se puede probar en el celular.

| # | Etapa | Resultado para probar |
|---|---|---|
| 1 | **Visor offline** | Abrir el barrio Salas sin internet: imagen, capas, colores validado/no validado, ubicación GPS, contadores del estado general. Todavía sin Supabase |
| 2 | **Validar y cargar atributos** | Validar o desvalidar respetando la jerarquía, formularios con los catálogos |
| 3 | **Editar geometrías** | Mover vértices, dibujar, borrar, unir varias en una, snapping y avisos de superposición |
| 4 | **Sincronizar** | Supabase, usuarios, cola de pendientes, varias personas trabajando a la vez, detección de choques |
| 5 | **Familias** | Buscar, asignar, estados, familias nuevas |
| 6 | **Calles y extras** | Servicios por calle, fotos, notas, "volver a visitar" |
| 7 | **Ida y vuelta con gabinete** | Importar barrio desde la base central; exportar GeoPackage con IDs y avisos |
| Después | A explorar | Cortar un terreno con una línea (la otra parte pasa a ser un terreno nuevo con la regla de numeración "10 → 100"), historial de cambios, panel de revisión |

---

## 8. Avance

**Etapa 1 — Visor offline: hecha (10/12/2026).** Código en la carpeta `app/`.
- Carga el barrio desde el .zip del gabinete (o desde los archivos sueltos) y lo guarda en el teléfono.
- Pantalla de estado general: validadas y sin validar por capa, más familias ubicadas.
- Mapa con la imagen MBTiles, sin conversión previa. Capas Manzanas / Terrenos / Edificaciones / Calles,
  en rojo o verde, con números, contorno del barrio y GPS.
- Al tocar un elemento se abre su ficha: datos, a qué manzana o terreno pertenece, cuántos hijos tiene
  validados, familias asignadas y aviso de candado si falta validar el padre.
- Probado en la PC con vista de celular, incluso con el servidor apagado (sin conexión).
- Todavía no probado en un celular real: para eso hay que publicarla con HTTPS (GitHub Pages).

**Etapa 2 — Validar y cargar datos: hecha (10/12/2026).**
- Ficha compacta: una franja abajo, con nombre, estado, a qué pertenece y los botones.
  "Ver datos" la agranda.
- Validar y desvalidar respetando la jerarquía. El barrio se valida desde su pantalla o desde la ficha
  de una manzana. Si falta validar el padre, la ficha lo dice y ofrece ir directo a él.
- Para editar algo validado hay que desvalidarlo primero. Desvalidar un padre no desvalida a sus hijos.
- Formularios con los catálogos del punto 5: "Casa / Edificio" se guarda en `nro_total_viviendas`,
  y las calles tienen calzada y servicios (Sí / No / Sin dato).
- Guardar marca `modificado = Si`. Cada cambio queda registrado en el teléfono con un identificador
  único, listo para sincronizar en la etapa 4. La pantalla del barrio muestra cuántos hay pendientes.
- Probado en la PC con vista de celular.

**Etapa 3 — Editar formas: hecha (10/12/2026).**
- Capa **Barrio** seleccionable: se valida, se editan sus datos (nombre, otros nombres, viviendas y
  familias estimadas, observaciones; son campos nuevos) y su límite.
- **⬠ Forma**: arrastrar puntos; el punto blanco en la mitad de cada lado agrega uno; tocar un punto y
  "Quitar punto" lo borra; ↶ deshace. Los puntos se "pegan" a los de los vecinos cercanos.
- **＋ Nuevo**: dibujo libre, o rectángulo en 3 toques (ideal para casas). Las calles se dibujan como
  línea. Lo nuevo toma como "padre" la manzana o el terreno donde cae, que tiene que estar validado.
  Las edificaciones nuevas se numeran solas (la siguiente del terreno). Al terminar se abre el formulario.
- Ficha: **Datos · Forma · Eliminar · Validar** a la vista. "Más" solo despliega la información.
  **Unir con otros** está dentro de Forma.
- **Eliminar** y **Unir**: con doble confirmación. Al eliminar una manzana o un terreno
  se avisa que también se eliminan los que tiene adentro. Al unir terrenos, sus edificaciones pasan al
  terreno que queda.
- **Superposición**: al guardar una forma, si se pisa 25% o más con otra de la misma capa, o queda 25%
  o más fuera de su terreno o manzana, sale el cartel "Corregir / Guardar igual". Si se guarda igual,
  queda con borde amarillo y el aviso registrado para el gabinete. Si no hay problema, pide
  confirmación igual (doble validación al cambiar formas).
- Carteles más chicos en pantallas anchas.
- Probado en la PC con mouse. **Falta probar el arrastre con el dedo en un celular real.**

**Etapa 5 — Familias: hecha (10/12/2026)** (se adelantó a la sincronización).
- En la capa Edificaciones, cada vivienda (uso Vivienda o Mixto) tiene el botón **👪 Familias (n)**:
  muestra quiénes viven ahí, sus integrantes, y permite sumar **del listado** (buscador) o cargar una
  **familia nueva** (nombre de la persona responsable, cantidad de integrantes, observaciones).
  Varias familias pueden compartir la vivienda. En edificios se pregunta en cuál de sus viviendas.
- **Quitar** una familia pregunta: "Se mudó" o "Estaba mal ubicada" (vuelve a pendiente).
- Botón flotante **👪** en el mapa: listado del barrio con buscador (apellido, nombre o nº de certificado)
  y filtro Pendientes / Todas. Desde la ficha de una familia: **Ubicar en el mapa** (se toca la vivienda),
  **Se mudó**, **No encontrada**, o **Ver en el mapa** si ya está ubicada.
- Para ubicar una familia, el terreno de la vivienda tiene que estar validado.
- Punto verde en las viviendas con familias (con el número si hay más de una).
- Si se elimina una vivienda, sus familias vuelven a pendientes (avisa antes). Si se unen viviendas,
  las familias pasan a la que queda.
- Pantalla del barrio: familias resueltas / pendientes, ubicadas, nuevas, se mudaron, no encontradas.
- Campos nuevos en familias (para la base central): `estado_familia`, `nro_vivienda`,
  `cant_integrantes`, `observaciones`, `origen` (las nuevas tienen id `nuevo-…` y certificado vacío).

**Etapa 4 — Sincronizar: programada y probada con un servidor de prueba local (10/12/2026).**
**Falta crear las cuentas reales** (ver [GUIA-SERVIDOR.md](GUIA-SERVIDOR.md)).
- Base en Supabase: [`supabase/esquema.sql`](supabase/esquema.sql). Las tablas no se tocan
  directamente desde la app: todo pasa por funciones `pc_*` que verifican el usuario.
- Usuarios: los crea el gabinete en Supabase y los habilita en `pc_usuarios` con el rol *campo* o
  *gabinete*. No hay registro libre. Se ingresa una vez por teléfono.
- **Gabinete**: carga el .zip y lo **publica** (capas, familias, integrantes e imagen satelital).
- **Campo**: **baja** el barrio del servidor, trabaja sin internet y **sincroniza** cuando quiere.
  Cada cambio viaja con su uuid: si se corta la señal a la mitad, se reintenta sin duplicar.
- **Choques**: datos distintos del mismo elemento se combinan. El mismo dato o la forma cambiados por
  dos personas: queda el último, se avisa y se anota en `pc_conflictos`. Editar algo que otra persona
  eliminó: no se revive y se avisa. Superposición de 25% o más con algo dibujado por otra persona
  desde la última sincronización: se avisa.
- Historial completo de cambios en `pc_cambios` (quién, qué, cuándo, antes y después).
- Pruebas: `pruebas/servidor_prueba.mjs` imita a Supabase con la misma base (PGlite) y
  `pruebas/probar_servidor.mjs` prueba 13 casos (permisos, reintentos, choques, eliminados…).

**Barrio de ejemplo:** `app/ejemplo/salas_ejemplo.zip` tiene la cartografía real de Salas con
**familias inventadas**. Se publica con la app, para practicar.

**Cómo probarla en la PC:** desde la carpeta del proyecto, ejecutar `python -m http.server 8765` y abrir
`http://localhost:8765/app/`.

**Datos reales:** van a estar en internet, en Supabase, protegidos con usuario y contraseña (etapa 4).
Cada teléfono los baja de ahí. No se suben al repositorio del código, porque ese es público.

## 9. Pendientes de CISUR

- **Crear las cuentas de Supabase y GitHub** a nombre de CISUR, siguiendo
  [GUIA-SERVIDOR.md](GUIA-SERVIDOR.md). Con eso la app queda lista para probar en los celulares.
- Revisar y corregir los catálogos (punto 5).
- Revisar el módulo de familias en la práctica (etapa 5).
- Conseguir 2 o 3 celulares de prueba del grupo real, para ver la versión de Android.
