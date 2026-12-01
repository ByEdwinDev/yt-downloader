// Ubicación final de los archivos descargados.
//
// yt-dlp nombra los archivos solo con el título, y si ya existe uno con ese
// nombre asume que es la misma canción y no descarga nada. Por eso cada
// descarga se hace en una carpeta temporal propia y al terminar movemos el
// archivo a la carpeta final, decidiendo qué hacer si el nombre ya existe:
// - si es la misma canción (mismo video de YouTube), se reemplaza;
// - si es otra o no se puede saber, se guarda como "Título (2).mp3".

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const TEMP_ROOT_NAME = '.yt-audio-desktop-descargando';
// Carpetas de descargas pausadas o fallidas: se guardan para poder continuar,
// pero si nadie las retoma en este tiempo se borran al abrir la app.
const STALE_TEMP_DAYS = 7;
const MEDIA_EXTENSIONS = new Set(['.mp3', '.mp4', '.m4a', '.webm', '.mkv', '.opus', '.ogg']);

function videoIdFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1) || null;
    return u.searchParams.get('v');
  } catch {
    return null;
  }
}

// Carpeta temporal estable por video: así, al continuar una descarga pausada,
// yt-dlp encuentra el .part y sigue desde donde quedó.
function tempDirFor(downloadDir, url) {
  const id = videoIdFromUrl(url);
  const key = id && /^[\w-]+$/.test(id) ? id : crypto.createHash('sha1').update(url).digest('hex').slice(0, 16);
  return path.join(downloadDir, TEMP_ROOT_NAME, key);
}

// Lee el link del video guardado en las etiquetas del archivo (purl/comment).
function readSourceUrl(ffprobePath, filePath) {
  return new Promise((resolve) => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format_tags=purl,comment', '-of', 'json', filePath],
      { timeout: 15000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const tags = JSON.parse(stdout).format?.tags || {};
          const lower = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]));
          resolve(lower.purl || lower.comment || null);
        } catch {
          resolve(null);
        }
      }
    );
  });
}

async function isSameVideo(ffprobePath, filePath, videoId) {
  if (!videoId || !ffprobePath || !fs.existsSync(ffprobePath)) return false;
  const source = await readSourceUrl(ffprobePath, filePath);
  return Boolean(source && videoIdFromUrl(source) === videoId);
}

function freeName(dir, fileName) {
  const ext = path.extname(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
}

function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV' && err.code !== 'EPERM' && err.code !== 'EEXIST') throw err;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

function removeTempDir(tempDir) {
  fs.rmSync(tempDir, { recursive: true, force: true });
  // Si ya no queda ninguna descarga en curso, borrar también la carpeta raíz.
  try {
    fs.rmdirSync(path.dirname(tempDir));
  } catch {
    // no estaba vacía o ya no existe
  }
}

// Mueve los archivos terminados de la carpeta temporal a la final.
// Devuelve [{ name, action: 'new' | 'replaced' | 'renamed' }].
async function finalizeDownload({ tempDir, downloadDir, url, ffprobePath }) {
  const videoId = videoIdFromUrl(url);
  const produced = fs.existsSync(tempDir)
    ? fs.readdirSync(tempDir).filter((f) => MEDIA_EXTENSIONS.has(path.extname(f).toLowerCase()))
    : [];
  const results = [];

  for (const fileName of produced) {
    const from = path.join(tempDir, fileName);
    let finalName = fileName;
    let action = 'new';
    const target = path.join(downloadDir, fileName);

    if (fs.existsSync(target)) {
      if (await isSameVideo(ffprobePath, target, videoId)) {
        fs.rmSync(target, { force: true });
        action = 'replaced';
      } else {
        finalName = freeName(downloadDir, fileName);
        action = 'renamed';
      }
    }

    moveFile(from, path.join(downloadDir, finalName));
    results.push({ name: finalName, action });
  }

  removeTempDir(tempDir);
  return results;
}

// Borra carpetas temporales abandonadas (canciones que fallaron y se quitaron
// de la lista, o pausas que nunca se continuaron).
function cleanupStaleTempDirs(downloadDir) {
  const root = path.join(downloadDir, TEMP_ROOT_NAME);
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = Date.now() - STALE_TEMP_DAYS * 24 * 60 * 60 * 1000;
  for (const entry of entries) {
    const dir = path.join(root, entry.name);
    try {
      if (fs.statSync(dir).mtimeMs < cutoff) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // se ignora: se intenta de nuevo la próxima vez
    }
  }
  try {
    fs.rmdirSync(root);
  } catch {
    // no está vacía
  }
}

// En Windows las carpetas que empiezan con punto no quedan ocultas: hay que
// marcarlas a mano para que no aparezcan en la carpeta de música del usuario.
function ensureTempRoot(downloadDir) {
  const root = path.join(downloadDir, TEMP_ROOT_NAME);
  if (fs.existsSync(root)) return;
  fs.mkdirSync(root, { recursive: true });
  if (process.platform === 'win32') execFile('attrib', ['+h', root], { windowsHide: true }, () => {});
}

module.exports = { tempDirFor, finalizeDownload, videoIdFromUrl, cleanupStaleTempDirs, ensureTempRoot };
