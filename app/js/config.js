// Datos del servidor (Supabase). Se completan UNA vez acá y quedan para todos los teléfonos.
// Están en Supabase → Project Settings → API:
//   url:   "Project URL"            (ej. https://abcdefghijkl.supabase.co)
//   clave: "anon public" (API key)  — es pública a propósito: sin usuario y contraseña no da acceso a nada.
const SUPABASE = {
  url: 'https://nfqclyzlscrefcpupfwi.supabase.co',
  clave: 'sb_publishable_TUBcnLLBWazDLrTWmKPiHQ_Gq-q60O3',
};

// Para probar con el servidor de prueba local: abrir la app con ?servidor=http://localhost:8790
// (queda guardado en este navegador; ?servidor=real vuelve a usar el de arriba).
const p = new URLSearchParams(location.search).get('servidor');
if (p === 'real') localStorage.removeItem('pc-servidor');
else if (p) localStorage.setItem('pc-servidor', JSON.stringify({ url: p, clave: 'prueba' }));

const local = JSON.parse(localStorage.getItem('pc-servidor') || 'null');
export const SERVIDOR = local || SUPABASE;
export const HAY_SERVIDOR = Boolean(SERVIDOR.url && SERVIDOR.clave);
export const ES_PRUEBA = Boolean(local);
