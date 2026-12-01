// Proveedor de PO Token (bgutil-ytdlp-pot-provider).
//
// YouTube pide un "Proof of Origin token" para comprobar que la petición viene
// de un navegador real. Levantamos el servidor de bgutil en local con el Deno
// que bundleamos, y le pasamos a yt-dlp el plugin y la dirección del servidor.
// Si algo falla, yt-dlp sigue funcionando igual que antes, sin token.

const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const STARTUP_TIMEOUT_MS = 40000;
const MAX_RESTARTS = 3;

let opts = null; // { potDir, denoPath, cacheDir }
let proc = null;
let port = null;
let restarts = 0;
let startingPromise = null;
let stopping = false;
let status = { state: 'idle' }; // idle | starting | running | unavailable | error
const listeners = new Set();

function init({ bundledBinDir, exeSuffix, userDataDir }) {
  opts = {
    potDir: path.join(bundledBinDir, 'pot-provider'),
    denoPath: path.join(bundledBinDir, 'deno' + exeSuffix),
    cacheDir: path.join(userDataDir, 'deno-cache'),
    launcherPath: path.join(userDataDir, 'pot-provider-launcher.mjs'),
  };
}

// Lanzador que arranca el servidor y lo apaga cuando la app desaparece.
// La app le deja abierta la entrada estándar; si la app se cierra de golpe
// (se cuelga, la matan, se apaga la PC), el sistema cierra esa entrada y el
// servidor se apaga solo en vez de quedar huérfano ocupando memoria.
// Se escribe en userData porque Deno no puede leer dentro del app.asar.
function writeLauncher() {
  const mainUrl = pathToFileURL(path.join(serverDir(), 'src', 'main.ts')).href;
  const code = `// Generado por YT Audio Desktop: no editar.
const reader = Deno.stdin.readable.getReader();
(async () => {
  try {
    while (!(await reader.read()).done) {}
  } catch {}
  Deno.exit(0);
})();
await import(${JSON.stringify(mainUrl)});
`;
  let current = null;
  try {
    current = fs.readFileSync(opts.launcherPath, 'utf-8');
  } catch {
    // todavía no existe
  }
  if (current !== code) fs.writeFileSync(opts.launcherPath, code);
}

function serverDir() {
  return path.join(opts.potDir, 'server');
}

function pluginsDir() {
  return path.join(opts.potDir, 'plugins');
}

function getVersion() {
  try {
    return fs.readFileSync(path.join(opts.potDir, 'VERSION'), 'utf-8').trim();
  } catch {
    return null;
  }
}

function setStatus(next) {
  status = { ...next, version: getVersion(), port };
  for (const fn of listeners) fn(status);
}

function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getInfo() {
  return { ...status, version: getVersion() };
}

function isInstalled() {
  return (
    fs.existsSync(opts.denoPath) &&
    fs.existsSync(path.join(serverDir(), 'src', 'main.ts')) &&
    fs.existsSync(path.join(serverDir(), 'deno.json')) &&
    fs.existsSync(path.join(serverDir(), 'node_modules')) &&
    fs.existsSync(pluginsDir())
  );
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port: free } = srv.address();
      srv.close(() => resolve(free));
    });
  });
}

async function waitForServer(targetPort, child) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${targetPort}/ping`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      // todavía no levantó
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function doStart() {
  if (!isInstalled()) {
    setStatus({ state: 'unavailable', error: 'El proveedor de PO Token no viene incluido en esta instalación' });
    return;
  }

  setStatus({ state: 'starting' });
  port = await findFreePort();
  fs.mkdirSync(opts.cacheDir, { recursive: true });
  writeLauncher();

  // Permisos mínimos: red (Google y escuchar en localhost), variables de
  // entorno, info del sistema y leer solo su propia carpeta.
  const args = [
    'run',
    '--allow-env',
    '--allow-net',
    '--allow-sys',
    `--allow-read=${serverDir()}`,
    '--no-prompt',
    // El lanzador está en userData, así que hay que indicarle a Deno dónde
    // está la configuración del servidor para que encuentre sus dependencias.
    '--config',
    path.join(serverDir(), 'deno.json'),
    opts.launcherPath,
    '--port',
    String(port),
    '--host',
    '127.0.0.1',
  ];

  const child = spawn(opts.denoPath, args, {
    cwd: serverDir(),
    env: { ...process.env, DENO_DIR: opts.cacheDir, DENO_NO_UPDATE_CHECK: '1', NO_COLOR: '1' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'], // stdin queda abierta: ver writeLauncher()
  });
  proc = child;

  let stderrTail = '';
  child.stderr.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000);
  });
  child.stdout.on('data', () => {});

  child.on('exit', (code) => {
    if (proc === child) proc = null;
    if (stopping) return;
    console.error(`[pot-provider] el servidor terminó (código ${code})`, stderrTail.trim().split('\n').pop() || '');
    setStatus({ state: 'error', error: `El servidor de PO Token se cerró (código ${code})` });
  });
  child.on('error', (err) => {
    console.error('[pot-provider]', err.message);
  });

  const ok = await waitForServer(port, child);
  if (ok) {
    setStatus({ state: 'running' });
  } else {
    if (child.exitCode === null) child.kill();
    const detail = stderrTail.trim().split('\n').pop() || 'no respondió a tiempo';
    setStatus({ state: 'error', error: `No se pudo iniciar el servidor de PO Token: ${detail}` });
  }
}

function start() {
  if (startingPromise) return startingPromise;
  stopping = false;
  startingPromise = doStart()
    .catch((err) => setStatus({ state: 'error', error: err.message }))
    .finally(() => {
      startingPromise = null;
    });
  return startingPromise;
}

// Antes de cada uso: si el servidor se cayó, intentamos levantarlo de nuevo
// (con un límite, para no quedar en un bucle si está roto).
async function ensureRunning(waitIfStarting) {
  if (startingPromise) {
    if (!waitIfStarting) return false;
    await startingPromise;
  }
  if (status.state === 'error' && !proc && restarts < MAX_RESTARTS) {
    restarts += 1;
    await start();
  }
  return status.state === 'running';
}

// Argumentos para yt-dlp. Vacío si el proveedor no está funcionando, así
// yt-dlp sigue como antes. Las descargas esperan a que el servidor termine de
// arrancar; las consultas rápidas (título, playlist) no.
async function ytdlpArgs({ waitIfStarting = true } = {}) {
  if (!opts || !(await ensureRunning(waitIfStarting))) return [];
  return [
    '--plugin-dirs',
    pluginsDir(),
    '--extractor-args',
    `youtubepot-bgutilhttp:base_url=http://127.0.0.1:${port}`,
  ];
}

function stop() {
  stopping = true;
  if (proc && proc.exitCode === null) proc.kill();
  proc = null;
}

module.exports = { init, start, stop, onStatus, getInfo, getVersion, ytdlpArgs };
