// Mantiene yt-dlp actualizado sin necesidad de sacar una versión nueva de la app.
//
// YouTube cambia cosas seguido y yt-dlp saca arreglos en horas/días. El binario
// que viene dentro del instalador queda congelado (y el AppImage es de solo
// lectura), así que descargamos la última versión a userData/bin y usamos la
// más nueva entre esa y la empaquetada.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const history = require('./update-history');

const RELEASE_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const USER_AGENT = 'yt-audio-desktop';
const CHECKSUMS_ASSET = 'SHA2-256SUMS';

let opts = null; // { userBinDir, bundledBinDir, exeSuffix }
let active = { path: null, version: null, source: null }; // source: 'updated' | 'bundled' | 'system'
let lastCheck = null; // { date, result: 'up-to-date' | 'updated' | 'error', error? }
let status = { state: 'idle' };
let runningCheck = null;
const listeners = new Set();

function init({ userDataDir, bundledBinDir, exeSuffix }) {
  opts = { userBinDir: path.join(userDataDir, 'bin'), bundledBinDir, exeSuffix };
}

// En Linux usamos el ejecutable independiente (yt-dlp_linux), que trae Python
// adentro. El asset "yt-dlp" a secas necesita Python 3 instalado en el sistema.
function assetName() {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  return process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
}

function userBinaryPath() {
  return path.join(opts.userBinDir, 'yt-dlp' + opts.exeSuffix);
}

function bundledBinaryPath() {
  return path.join(opts.bundledBinDir, 'yt-dlp' + opts.exeSuffix);
}

function setStatus(next) {
  status = next;
  for (const fn of listeners) fn(status);
}

function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Las versiones de yt-dlp son fechas: "2025.10.22" o "2025.10.22.1".
function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function readVersion(binPath) {
  return new Promise((resolve) => {
    let out = '';
    let proc;
    try {
      proc = spawn(binPath, ['--version']);
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => proc.kill(), 15000);
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const version = out.trim().split('\n')[0];
      resolve(code === 0 && version ? version : null);
    });
  });
}

// Elige la copia más nueva disponible: la descargada, la empaquetada o la del sistema.
async function refreshActive() {
  const candidates = [];
  if (fs.existsSync(userBinaryPath())) candidates.push({ path: userBinaryPath(), source: 'updated' });
  if (fs.existsSync(bundledBinaryPath())) candidates.push({ path: bundledBinaryPath(), source: 'bundled' });
  candidates.push({ path: 'yt-dlp', source: 'system' });

  let best = null;
  for (const c of candidates) {
    const version = await readVersion(c.path);
    if (!version) continue;
    if (!best || compareVersions(version, best.version) > 0) best = { ...c, version };
  }
  active = best || { path: fs.existsSync(bundledBinaryPath()) ? bundledBinaryPath() : 'yt-dlp', version: null, source: null };
  return active;
}

function getPath() {
  if (active.path) return active.path;
  if (fs.existsSync(userBinaryPath())) return userBinaryPath();
  if (fs.existsSync(bundledBinaryPath())) return bundledBinaryPath();
  return 'yt-dlp';
}

function getInfo() {
  return { version: active.version, source: active.source, lastCheck, status };
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} consultando ${url}`);
  return res.json();
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status} descargando ${url}`);
  return res.text();
}

async function downloadWithProgress(url, destPath, onProgress) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} descargando yt-dlp`);

  const total = parseInt(res.headers.get('content-length'), 10) || 0;
  const hash = crypto.createHash('sha256');
  const file = fs.createWriteStream(destPath);
  let received = 0;

  try {
    for await (const chunk of res.body) {
      const buf = Buffer.from(chunk);
      hash.update(buf);
      received += buf.length;
      if (!file.write(buf)) await new Promise((r) => file.once('drain', r));
      onProgress(total ? (received / total) * 100 : null, received, total);
    }
  } finally {
    await new Promise((r) => file.end(r));
  }
  return hash.digest('hex');
}

async function doCheck() {
  setStatus({ state: 'checking' });
  await refreshActive();
  const previousVersion = active.version;

  const release = await fetchJson(RELEASE_API);
  const latestVersion = String(release.tag_name || '').replace(/^v/, '');
  if (!latestVersion) throw new Error('No se pudo leer la última versión de yt-dlp');

  if (previousVersion && compareVersions(latestVersion, previousVersion) <= 0) {
    lastCheck = { date: new Date().toISOString(), result: 'up-to-date', latestVersion };
    setStatus({ state: 'up-to-date', version: previousVersion });
    return;
  }

  const asset = release.assets.find((a) => a.name === assetName());
  const sumsAsset = release.assets.find((a) => a.name === CHECKSUMS_ASSET);
  if (!asset) throw new Error(`El release de yt-dlp no trae "${assetName()}"`);
  if (!sumsAsset) throw new Error('El release de yt-dlp no trae el archivo de checksums');

  const sums = await fetchText(sumsAsset.browser_download_url);
  const expectedLine = sums.split('\n').find((l) => l.trim().split(/\s+/)[1] === assetName());
  const expectedHash = expectedLine && expectedLine.trim().split(/\s+/)[0].toLowerCase();
  if (!expectedHash) throw new Error('No se encontró el checksum de yt-dlp');

  fs.mkdirSync(opts.userBinDir, { recursive: true });
  const tmpPath = userBinaryPath() + '.download';

  setStatus({ state: 'downloading', percent: 0, version: latestVersion, previousVersion });
  let lastReported = 0;
  try {
    const actualHash = await downloadWithProgress(asset.browser_download_url, tmpPath, (percent) => {
      // Avisar solo cuando sube al menos 1%, para no inundar la interfaz con eventos.
      const rounded = percent === null ? null : Math.floor(percent);
      if (rounded !== null && rounded <= lastReported) return;
      lastReported = rounded === null ? lastReported : rounded;
      setStatus({ state: 'downloading', percent: rounded, version: latestVersion, previousVersion });
    });
    if (actualHash !== expectedHash) throw new Error('El archivo descargado no coincide con el checksum oficial');

    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o755);

    setStatus({ state: 'verifying', version: latestVersion, previousVersion });
    const downloadedVersion = await readVersion(tmpPath);
    if (!downloadedVersion) throw new Error('La versión descargada de yt-dlp no se pudo ejecutar');

    fs.renameSync(tmpPath, userBinaryPath());
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }

  await refreshActive();
  history.addEntry({ type: 'yt-dlp', version: active.version || latestVersion, previousVersion });
  lastCheck = { date: new Date().toISOString(), result: 'updated', latestVersion };
  setStatus({ state: 'updated', version: active.version || latestVersion, previousVersion });
}

// Busca y aplica una actualización. Nunca lanza: si algo falla, se sigue
// usando la versión que ya había.
function checkForUpdates() {
  if (runningCheck) return runningCheck;
  runningCheck = doCheck()
    .catch(async (err) => {
      console.error('[yt-dlp updater]', err.message);
      lastCheck = { date: new Date().toISOString(), result: 'error', error: err.message };
      if (!active.version) await refreshActive();
      setStatus({ state: 'error', error: err.message, version: active.version });
    })
    .finally(() => {
      runningCheck = null;
    });
  return runningCheck;
}

module.exports = { init, onStatus, refreshActive, getPath, getInfo, checkForUpdates, compareVersions };
