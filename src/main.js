const { app, BrowserWindow, Menu, session, ipcMain, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { exportYoutubeCookies } = require('./cookies');
const ytdlp = require('./ytdlp-updater');
const updateHistory = require('./update-history');
const youtubeClient = require('./youtube-client');
const potProvider = require('./pot-provider');
const { spawnTree, killTree } = require('./process-tree');
const outputFiles = require('./output-files');

const YOUTUBE_PARTITION = 'persist:youtube-session';
const configPath = path.join(app.getPath('userData'), 'config.json');

const PLATFORM_DIR = process.platform === 'win32' ? 'win' : 'linux';
const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

function bundledBinDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', PLATFORM_DIR)
    : path.join(__dirname, '..', 'resources', 'bin', PLATFORM_DIR);
}

updateHistory.init(app.getPath('userData'));
ytdlp.init({ userDataDir: app.getPath('userData'), bundledBinDir: bundledBinDir(), exeSuffix: EXE_SUFFIX });
youtubeClient.init(app.getPath('userData'));
potProvider.init({ bundledBinDir: bundledBinDir(), exeSuffix: EXE_SUFFIX, userDataDir: app.getPath('userData') });

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch {
    return { downloadDir: app.getPath('downloads') };
  }
}

function saveConfig(config) {
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}

// Solo abrimos en el navegador del sistema enlaces web normales. Un anuncio
// podría intentar abrir file:// u otros protocolos del sistema (en Windows
// algunos permiten ejecutar programas), y esos se bloquean.
function openExternalSafely(url) {
  let protocol;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (protocol === 'http:' || protocol === 'https:') {
    shell.openExternal(url);
  } else {
    console.warn('[seguridad] se bloqueó la apertura de un enlace no web:', url);
  }
}

let mainWindow;
let skipCloseConfirm = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Si hay descargas en curso, confirmar antes de cerrar (si no, se cortarían).
  mainWindow.on('close', (event) => {
    if (skipCloseConfirm || runningDownloads.size === 0) return;
    const count = runningDownloads.size;
    const response = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      title: 'Descargas en curso',
      message: `Hay ${count} descarga${count === 1 ? '' : 's'} en curso.`,
      detail: 'Si cierras la app ahora se van a cortar. Lo que ya se bajó queda guardado y se puede continuar después.',
      buttons: ['Cerrar igual', 'Cancelar'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response === 1) event.preventDefault();
  });

  // Buscar actualización de yt-dlp una vez que la interfaz está lista para mostrar el progreso.
  mainWindow.webContents.once('did-finish-load', () => ytdlp.checkForUpdates());

  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (level >= 2) console.log(`[renderer] ${message} (${sourceId}:${line})`);
  });

  // Los anuncios de YouTube a veces intentan abrir una pestaña/ventana nueva.
  // En vez de crear una ventana Electron suelta dentro de la app, la mandamos
  // al navegador del sistema y el webview se queda siempre en YouTube.
  mainWindow.webContents.on('did-attach-webview', (event, webContentsForWebview) => {
    webContentsForWebview.setWindowOpenHandler(({ url }) => {
      openExternalSafely(url);
      return { action: 'deny' };
    });
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });
}

autoUpdater.on('update-downloaded', () => {
  dialog
    .showMessageBox(mainWindow, {
      type: 'info',
      title: 'Actualización disponible',
      message: 'Se descargó una nueva versión de la app. Se reiniciará para instalarla.',
      buttons: ['Reiniciar ahora', 'Más tarde'],
    })
    .then(({ response }) => {
      if (response === 0) {
        skipCloseConfirm = true;
        autoUpdater.quitAndInstall();
      }
    });
});

autoUpdater.on('error', (err) => {
  console.error('[autoUpdater]', err.message);
});

function sendToRenderer(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

ytdlp.onStatus((status) => {
  sendToRenderer('ytdlp-update-status', status);
  // Una versión nueva de yt-dlp suele arreglar el cliente predeterminado,
  // así que volvemos a él en vez de quedarnos con un cliente alternativo.
  if (status.state === 'updated') {
    youtubeClient.setCurrent('default', `yt-dlp se actualizó a ${status.version}`);
  }
});

youtubeClient.onChange((client) => sendToRenderer('youtube-client-changed', client));
potProvider.onStatus((status) => sendToRenderer('pot-provider-status', status));

ipcMain.handle('get-system-info', () => ({
  appVersion: app.getVersion(),
  ytDlp: ytdlp.getInfo(),
  youtubeClient: youtubeClient.getCurrent(),
  poToken: potProvider.getInfo(),
  history: updateHistory.getEntries(),
}));

ipcMain.handle('check-ytdlp-update', async () => {
  await ytdlp.checkForUpdates();
  return ytdlp.getInfo();
});

// Una sola copia de la app: dos a la vez levantarían dos servidores de PO
// Token, compartirían el archivo de cookies y se pisarían al actualizar yt-dlp.
// Si se abre otra vez, se trae al frente la ventana que ya estaba abierta.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  Menu.setApplicationMenu(null);
  try {
    updateHistory.recordAppVersion(app.getVersion());
    updateHistory.recordComponentVersion('po-token', potProvider.getVersion());
  } catch (err) {
    console.error('[history]', err.message);
  }
  createWindow();
  potProvider.start();
  try {
    outputFiles.cleanupStaleTempDirs(loadConfig().downloadDir);
  } catch (err) {
    console.error('[cleanup]', err.message);
  }

  if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Al salir cortamos todo lo que lanzamos: si no, yt-dlp y ffmpeg seguirían
// corriendo solos en segundo plano.
app.on('will-quit', () => {
  for (const id of [...runningDownloads.keys()]) stopDownload(id);
  potProvider.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('get-config', () => loadConfig());

ipcMain.handle('choose-download-dir', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  if (result.canceled || result.filePaths.length === 0) return null;
  const config = loadConfig();
  config.downloadDir = result.filePaths[0];
  saveConfig(config);
  return config.downloadDir;
});

ipcMain.handle('open-download-dir', () => {
  const config = loadConfig();
  shell.openPath(config.downloadDir);
});

function parseProgress(line) {
  const match = line.match(/\[download\]\s+([\d.]+)% of/);
  if (match) return parseFloat(match[1]);
  return null;
}

function ffmpegLocationArgs() {
  const ffmpegDir = bundledBinDir();
  return fs.existsSync(ffmpegDir) ? ['--ffmpeg-location', ffmpegDir] : [];
}

// yt-dlp necesita un runtime de JS para resolver los desafíos de firma de YouTube.
// Node requiere v22+ (Electron trae una versión más vieja adentro), así que
// bundleamos Deno aparte, que es la opción que recomienda yt-dlp por defecto.
function jsRuntimeArgs() {
  const denoPath = path.join(bundledBinDir(), 'deno' + EXE_SUFFIX);
  return fs.existsSync(denoPath) ? ['--js-runtimes', `deno:${denoPath}`] : [];
}

const LOGIN_REQUIRED_PATTERN = /sign in to confirm|not a bot|http error 403|403: forbidden/i;

// Errores típicos de cuando YouTube bloquea o rompe un cliente en particular:
// vale la pena reintentar con otro. Los demás (privado, no existe, sin
// internet...) fallarían igual con cualquier cliente.
const RETRY_WITH_OTHER_CLIENT_PATTERN =
  /sign in to confirm|not a bot|http error 403|403: forbidden|http error 400|precondition check failed|requested format is not available|only images are available|no video formats found|page needs to be reloaded|nsig|signature extraction|po token|failed to extract any player response/i;

// ¿Hay una sesión de Google iniciada en el navegador de la app? Sirve para
// distinguir "falta iniciar sesión" de "YouTube bloqueó la IP por un rato".
async function hasYoutubeSession() {
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookies = [
    ...(await ytSession.cookies.get({ domain: 'youtube.com' })),
    ...(await ytSession.cookies.get({ domain: 'google.com' })),
  ];
  return cookies.some((c) => ['LOGIN_INFO', 'SAPISID', '__Secure-3PAPISID'].includes(c.name));
}

function friendlyDownloadError(rawStderr, { loggedIn = false } = {}) {
  const lines = rawStderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const errorLine = [...lines].reverse().find((l) => l.startsWith('ERROR:')) || lines[lines.length - 1] || '';
  const message = errorLine.replace(/^ERROR:\s*/, '');

  if (LOGIN_REQUIRED_PATTERN.test(message)) {
    return loggedIn
      ? 'YouTube está bloqueando temporalmente las descargas desde tu conexión (ya se probaron todos los clientes). Suele durar unas horas.'
      : 'YouTube pide confirmar que no eres un bot. Inicia sesión con tu cuenta de Google en el navegador de la app y vuelve a intentar.';
  }
  if (/private video/i.test(message)) return 'Este video es privado.';
  if (/video unavailable|no longer available/i.test(message)) {
    return 'El video no está disponible (fue eliminado o no existe).';
  }
  if (/members-only/i.test(message)) return 'Este video es exclusivo para miembros del canal.';
  if (/age.?restrict/i.test(message)) return 'El video tiene restricción de edad y no se pudo verificar la cuenta.';
  if (/not available in your country|blocked it/i.test(message)) return 'El video está bloqueado en tu región.';
  if (/network|timed out|timeout|getaddrinfo|ENOTFOUND|ECONNRESET/i.test(message)) {
    return 'Hubo un problema de conexión a internet.';
  }
  if (!message) return 'Ocurrió un error desconocido al descargar.';
  return message;
}

// Cualquier error inesperado se devuelve como un error normal: si la promesa
// se rechazara, la canción quedaría trabada en "Descargando..." en la interfaz.
function safeHandle(channel, handler) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      return await handler(event, payload);
    } catch (err) {
      console.error(`[${channel}]`, err);
      return { success: false, error: friendlyInternalError(err) };
    }
  });
}

function friendlyInternalError(err) {
  if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') {
    return 'No hay permiso para guardar en la carpeta de descargas. Elige otra con el botón "Carpeta".';
  }
  if (err.code === 'ENOSPC') return 'No queda espacio libre en el disco de la carpeta de descargas.';
  if (err.code === 'ENOENT') {
    return 'No se encontró la carpeta de descargas (¿se desconectó una memoria USB?). Elige otra con el botón "Carpeta".';
  }
  return `Error interno: ${err.message}`;
}

safeHandle('get-video-info', async (event, { url }) => {
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookiesPath = await exportYoutubeCookies(ytSession);
  const ytDlpPath = ytdlp.getPath();

  const args = ['-j', '--no-playlist', '--cookies', cookiesPath, ...jsRuntimeArgs(), ...(await potProvider.ytdlpArgs({ waitIfStarting: false })), ...youtubeClient.extractorArgs(youtubeClient.getCurrent()), url];

  return new Promise((resolve) => {
    const proc = spawn(ytDlpPath, args);
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (data) => (stdout += data.toString()));
    proc.stderr.on('data', (data) => (stderr += data.toString()));

    proc.on('close', (code) => {
      if (code !== 0) {
        resolve({ success: false, error: stderr.trim().split('\n').pop() || `código ${code}` });
        return;
      }
      try {
        const info = JSON.parse(stdout);
        resolve({
          success: true,
          title: info.title,
          thumbnail: info.thumbnail,
          duration: info.duration,
        });
      } catch (err) {
        resolve({ success: false, error: 'No se pudo leer la información del video' });
      }
    });

    proc.on('error', (err) => resolve({ success: false, error: err.message }));
  });
});

const MIX_ITEM_CAP = 50;

safeHandle('get-playlist-info', async (event, { url }) => {
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookiesPath = await exportYoutubeCookies(ytSession);
  const ytDlpPath = ytdlp.getPath();

  const isMix = /[?&]list=RD/i.test(url);
  const args = ['--flat-playlist', '-j', '--cookies', cookiesPath, ...jsRuntimeArgs(), ...(await potProvider.ytdlpArgs({ waitIfStarting: false })), ...youtubeClient.extractorArgs(youtubeClient.getCurrent())];
  if (isMix) args.push('--playlist-items', `1-${MIX_ITEM_CAP}`);
  args.push(url);

  return new Promise((resolve) => {
    const proc = spawn(ytDlpPath, args);
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (data) => (stdout += data.toString()));
    proc.stderr.on('data', (data) => (stderr += data.toString()));

    proc.on('close', (code) => {
      const items = [];
      for (const line of stdout.trim().split('\n')) {
        if (!line) continue;
        try {
          const entry = JSON.parse(line);
          if (!entry.id) continue;
          items.push({
            id: entry.id,
            url: `https://www.youtube.com/watch?v=${entry.id}`,
            title: entry.title || entry.id,
            thumbnail: `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
          });
        } catch {
          // línea no parseable, se ignora
        }
      }
      if (items.length === 0) {
        resolve({ success: false, error: stderr.trim().split('\n').pop() || `código ${code}` });
      } else {
        resolve({ success: true, items });
      }
    });

    proc.on('error', (err) => resolve({ success: false, error: err.message }));
  });
});

// MP3 en la mejor calidad VBR (~220-260 kbps). La carátula se recorta a un
// JPG cuadrado de 600 px porque muchas radios de carro no muestran PNG/WebP
// ni imágenes grandes o apaisadas.
const AUDIO_FORMAT_ARGS = [
  '-x',
  '--audio-format',
  'mp3',
  '--audio-quality',
  '0',
  '--ppa',
  "ThumbnailsConvertor:-vf crop='min(iw\\,ih)':'min(iw\\,ih)',scale=600:600",
];
// Video: preferir H.264 + AAC (hasta 1080p), que reproduce cualquier equipo
// (TV, radio con pantalla, celulares viejos). Sin esto yt-dlp elige lo de más
// calidad, que hoy suele ser AV1 4K + Opus y muchos equipos no lo abren.
// Si un video no tiene H.264, se usa lo mejor que haya.
const VIDEO_FORMAT_ARGS = ['-f', 'bv*+ba/b', '-S', 'vcodec:h264,res,acodec:aac', '--merge-output-format', 'mp4'];
// Título, artista, año y carátula dentro del archivo (lo que muestran la radio
// o el celular). También guarda el link del video, que usamos para reconocer
// si un archivo ya descargado es la misma canción.
const METADATA_ARGS = ['--embed-metadata', '--embed-thumbnail', '--convert-thumbnails', 'jpg'];

const runningDownloads = new Map();
// Descargas que el usuario pausó: si estaban entre un reintento y el
// siguiente, no hay proceso que cortar, así que el bucle lo revisa acá.
const pausedDownloads = new Set();

// Máximo de descargas a la vez. Muchas peticiones simultáneas desde la misma
// IP es justo lo que hace que YouTube bloquee; las demás esperan su turno.
const MAX_CONCURRENT_DOWNLOADS = 2;
let activeDownloadSlots = 0;
const downloadSlotWaiters = []; // [{ id, resolve }]

function acquireDownloadSlot(id) {
  if (activeDownloadSlots < MAX_CONCURRENT_DOWNLOADS) {
    activeDownloadSlots += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => downloadSlotWaiters.push({ id, resolve }));
}

function releaseDownloadSlot() {
  const next = downloadSlotWaiters.shift();
  if (next) next.resolve(true); // el lugar pasa directo a la siguiente
  else activeDownloadSlots -= 1;
}

function cancelWaitingDownload(id) {
  const index = downloadSlotWaiters.findIndex((w) => w.id === id);
  if (index === -1) return false;
  const [waiter] = downloadSlotWaiters.splice(index, 1);
  waiter.resolve(false);
  return true;
}

function stopDownload(id) {
  if (cancelWaitingDownload(id)) return true;
  pausedDownloads.add(id);
  const proc = runningDownloads.get(id);
  if (!proc) return false;
  proc._markPaused();
  killTree(proc);
  return true;
}

// Corre yt-dlp una vez con un cliente dado. Se registra en runningDownloads
// para que "Pausar" pueda cortarlo.
function runDownloadAttempt(event, id, args) {
  return new Promise((resolve) => {
    const proc = spawnTree(ytdlp.getPath(), args);
    let lastLine = '';
    let stderrBuffer = '';
    let paused = false;
    runningDownloads.set(id, proc);

    proc.stdout.on('data', (data) => {
      const text = data.toString();
      lastLine = text.trim().split('\n').pop() || lastLine;
      const percent = parseProgress(text);
      event.sender.send('download-progress', { id, percent, line: lastLine });
    });

    proc.stderr.on('data', (data) => {
      const text = data.toString();
      stderrBuffer += text;
      event.sender.send('download-progress', { id, percent: null, line: text.trim() });
    });

    proc.on('close', (code) => {
      runningDownloads.delete(id);
      resolve({ code, stderr: stderrBuffer, paused });
    });

    proc.on('error', (err) => {
      runningDownloads.delete(id);
      resolve({ code: null, stderr: err.message, paused, spawnError: true });
    });

    proc._markPaused = () => {
      paused = true;
    };
  });
}

safeHandle('start-download', async (event, payload) => {
  const { id } = payload;
  pausedDownloads.delete(id);
  if (activeDownloadSlots >= MAX_CONCURRENT_DOWNLOADS) {
    event.sender.send('download-progress', {
      id,
      percent: null,
      line: `En espera: ya hay ${MAX_CONCURRENT_DOWNLOADS} descargas en curso...`,
    });
  }
  const gotSlot = await acquireDownloadSlot(id);
  if (!gotSlot) return { success: false, paused: true };
  try {
    return await runDownload(event, payload);
  } finally {
    releaseDownloadSlot();
  }
});

async function runDownload(event, { id, url, mode }) {
  const config = loadConfig();
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookiesPath = await exportYoutubeCookies(ytSession);
  // Se descarga a una carpeta temporal propia y al final se mueve a la carpeta
  // elegida (ver output-files.js: evita confundir canciones con el mismo título).
  const tempDir = outputFiles.tempDirFor(config.downloadDir, url);
  outputFiles.ensureTempRoot(config.downloadDir);
  fs.mkdirSync(tempDir, { recursive: true });
  const outputTemplate = path.join(tempDir, '%(title)s.%(ext)s');

  const baseArgs = [
    ...(mode === 'audio' ? AUDIO_FORMAT_ARGS : VIDEO_FORMAT_ARGS),
    ...METADATA_ARGS,
    '--no-playlist',
    '--cookies',
    cookiesPath,
    ...ffmpegLocationArgs(),
    ...jsRuntimeArgs(),
    '--newline',
    '-o',
    outputTemplate,
  ];

  const potArgs = await potProvider.ytdlpArgs();
  const startingClient = youtubeClient.getCurrent();
  const clients = youtubeClient.attemptOrder();
  let result = null;
  let client = null;

  for (let i = 0; i < clients.length; i++) {
    client = clients[i];
    if (pausedDownloads.has(id)) {
      result = { paused: true };
      break;
    }
    if (i > 0) {
      event.sender.send('download-progress', {
        id,
        percent: null,
        line: `YouTube bloqueó el cliente anterior, reintentando con "${client.label}"...`,
        client: { id: client.id, label: client.label },
      });
    }

    result = await runDownloadAttempt(event, id, [...baseArgs, ...potArgs, ...youtubeClient.extractorArgs(client), url]);

    if (result.paused || result.code === 0 || result.spawnError) break;
    if (!RETRY_WITH_OTHER_CLIENT_PATTERN.test(result.stderr)) break;
  }

  const clientInfo = { id: client.id, label: client.label };

  if (result.paused) return { success: false, paused: true, client: clientInfo };

  if (result.code === 0) {
    if (client.id !== startingClient.id) {
      youtubeClient.setCurrent(client.id, `"${startingClient.label}" fue bloqueado por YouTube y "${client.label}" funcionó`);
    }
    let files;
    try {
      files = await outputFiles.finalizeDownload({
        tempDir,
        downloadDir: config.downloadDir,
        url,
        ffprobePath: path.join(bundledBinDir(), 'ffprobe' + EXE_SUFFIX),
      });
    } catch (err) {
      return { success: false, error: `Se descargó pero no se pudo mover a la carpeta final: ${err.message}`, client: clientInfo };
    }
    if (files.length === 0) {
      return { success: false, error: 'yt-dlp terminó pero no generó ningún archivo.', client: clientInfo };
    }
    return { success: true, code: 0, client: clientInfo, files };
  }

  if (result.spawnError) return { success: false, error: result.stderr, client: clientInfo };

  // blockReason: 'not-logged-in' (hay que iniciar sesión) o 'blocked' (con
  // sesión iniciada igual bloquea: es un bloqueo temporal de la IP).
  let blockReason = null;
  let loggedIn = false;
  if (LOGIN_REQUIRED_PATTERN.test(result.stderr)) {
    loggedIn = await hasYoutubeSession();
    blockReason = loggedIn ? 'blocked' : 'not-logged-in';
  }
  return {
    success: false,
    code: result.code,
    error: friendlyDownloadError(result.stderr, { loggedIn }),
    blockReason,
    client: clientInfo,
  };
}

ipcMain.handle('pause-download', (event, { id }) => {
  return { success: stopDownload(id) };
});
