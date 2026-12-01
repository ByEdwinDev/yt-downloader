const { app, BrowserWindow, Menu, session, ipcMain, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { exportYoutubeCookies } = require('./cookies');
const ytdlp = require('./ytdlp-updater');
const updateHistory = require('./update-history');
const youtubeClient = require('./youtube-client');
const potProvider = require('./pot-provider');
const { spawnTree, killTree } = require('./process-tree');
const outputFiles = require('./output-files');
const messages = require('./ytdlp-messages');
const options = require('./ytdlp-options');
const { createSlotPool } = require('./slot-pool');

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
  for (const proc of runningLookups) killTree(proc);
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

// --- Ejecutar yt-dlp ---

function ffmpegLocationArgs() {
  const ffmpegPath = path.join(bundledBinDir(), 'ffmpeg' + EXE_SUFFIX);
  return fs.existsSync(ffmpegPath) ? ['--ffmpeg-location', bundledBinDir()] : [];
}

// yt-dlp necesita un runtime de JS para resolver los desafíos de firma de YouTube.
// Node requiere v22+ (Electron trae una versión más vieja adentro), así que
// bundleamos Deno aparte, que es la opción que recomienda yt-dlp por defecto.
function jsRuntimeArgs() {
  const denoPath = path.join(bundledBinDir(), 'deno' + EXE_SUFFIX);
  return fs.existsSync(denoPath) ? ['--js-runtimes', `deno:${denoPath}`] : [];
}

// Argumentos que van en toda llamada a yt-dlp: sesión (cookies), runtime de
// JS, ffmpeg, proveedor de PO Token y cliente de YouTube.
async function commonYtDlpArgs({ client = youtubeClient.getCurrent(), waitForPot = true } = {}) {
  const cookiesPath = await exportYoutubeCookies(session.fromPartition(YOUTUBE_PARTITION));
  return [
    '--cookies',
    cookiesPath,
    ...ffmpegLocationArgs(),
    ...jsRuntimeArgs(),
    ...(await potProvider.ytdlpArgs({ waitIfStarting: waitForPot })),
    ...youtubeClient.extractorArgs(client),
  ];
}

// Procesos de yt-dlp en curso que no son descargas (título, playlist): se
// cortan también al cerrar la app.
const runningLookups = new Set();

// Corre yt-dlp una vez. onStdout/onStderr reciben el texto a medida que llega.
// Devuelve { code, stdout, stderr, spawnError }. Con trackAs, el proceso se
// registra para que "Pausar" pueda cortarlo.
function runYtDlp(args, { onStdout, onStderr, trackAs } = {}) {
  return new Promise((resolve) => {
    const proc = spawnTree(ytdlp.getPath(), args);
    let stdout = '';
    let stderr = '';
    if (trackAs !== undefined) runningDownloads.set(trackAs, proc);
    else runningLookups.add(proc);

    const untrack = () => {
      if (trackAs !== undefined) runningDownloads.delete(trackAs);
      else runningLookups.delete(proc);
    };

    proc.stdout.on('data', (data) => {
      const text = data.toString();
      stdout += text;
      if (onStdout) onStdout(text);
    });
    proc.stderr.on('data', (data) => {
      const text = data.toString();
      stderr += text;
      if (onStderr) onStderr(text);
    });
    proc.on('close', (code) => {
      untrack();
      resolve({ code, stdout, stderr, paused: Boolean(proc._paused) });
    });
    proc.on('error', (err) => {
      untrack();
      resolve({ code: null, stdout, stderr: err.message, spawnError: true, paused: Boolean(proc._paused) });
    });
  });
}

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

// Cualquier error inesperado se devuelve como un error normal: si la promesa
// se rechazara, la canción quedaría trabada en "Descargando..." en la interfaz.
function safeHandle(channel, handler) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      return await handler(event, payload);
    } catch (err) {
      console.error(`[${channel}]`, err);
      return { success: false, error: messages.friendlyInternalError(err) };
    }
  });
}

// --- Título y playlists ---

// Para consultas rápidas no se espera a que arranque el servidor de PO Token.
safeHandle('get-video-info', async (event, { url }) => {
  const args = [...options.videoInfoArgs(), ...(await commonYtDlpArgs({ waitForPot: false })), url];
  const result = await runYtDlp(args);
  if (result.code !== 0) return { success: false, error: messages.lastErrorLine(result.stderr) || `código ${result.code}` };
  try {
    return { success: true, ...options.parseVideoInfo(result.stdout) };
  } catch {
    return { success: false, error: 'No se pudo leer la información del video' };
  }
});

safeHandle('get-playlist-info', async (event, { url }) => {
  const args = [...options.playlistArgs(url), ...(await commonYtDlpArgs({ waitForPot: false })), url];
  const result = await runYtDlp(args);
  const items = options.parsePlaylistItems(result.stdout);
  if (items.length === 0) return { success: false, error: messages.lastErrorLine(result.stderr) || `código ${result.code}` };
  return { success: true, items };
});

// --- Descargas ---

const runningDownloads = new Map();
// Descargas que el usuario pausó: si estaban entre un reintento y el
// siguiente, no hay proceso que cortar, así que el bucle lo revisa acá.
const pausedDownloads = new Set();

// Máximo de descargas a la vez. Muchas peticiones simultáneas desde la misma
// IP es justo lo que hace que YouTube bloquee; las demás esperan su turno.
const MAX_CONCURRENT_DOWNLOADS = 2;
const downloadSlots = createSlotPool(MAX_CONCURRENT_DOWNLOADS);

function stopDownload(id) {
  if (downloadSlots.cancel(id)) return true;
  pausedDownloads.add(id);
  const proc = runningDownloads.get(id);
  if (!proc) return false;
  proc._paused = true;
  killTree(proc);
  return true;
}

safeHandle('start-download', async (event, payload) => {
  const { id } = payload;
  pausedDownloads.delete(id);
  if (downloadSlots.isFull()) {
    event.sender.send('download-progress', {
      id,
      percent: null,
      line: `En espera: ya hay ${MAX_CONCURRENT_DOWNLOADS} descargas en curso...`,
    });
  }
  const gotSlot = await downloadSlots.acquire(id);
  if (!gotSlot) return { success: false, paused: true };
  try {
    return await runDownload(event, payload);
  } finally {
    downloadSlots.release();
  }
});

// Una descarga completa: prueba los clientes de YouTube en orden hasta que
// uno funcione, y al final mueve el archivo a la carpeta elegida.
async function runDownload(event, { id, url, mode }) {
  const config = loadConfig();
  // Se descarga a una carpeta temporal propia y al final se mueve a la carpeta
  // elegida (ver output-files.js: evita confundir canciones con el mismo título).
  const tempDir = outputFiles.tempDirFor(config.downloadDir, url);
  outputFiles.ensureTempRoot(config.downloadDir);
  fs.mkdirSync(tempDir, { recursive: true });
  const formatArgs = options.downloadArgs({ mode, outputTemplate: path.join(tempDir, '%(title)s.%(ext)s') });

  const sendProgress = (data) => event.sender.send('download-progress', { id, ...data });
  let lastLine = '';
  const onStdout = (text) => {
    lastLine = text.trim().split('\n').pop() || lastLine;
    sendProgress({ percent: messages.parseProgress(text), line: lastLine });
  };
  const onStderr = (text) => sendProgress({ percent: null, line: text.trim() });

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
      sendProgress({
        percent: null,
        line: `YouTube bloqueó el cliente anterior, reintentando con "${client.label}"...`,
        client: { id: client.id, label: client.label },
      });
    }

    const args = [...formatArgs, ...(await commonYtDlpArgs({ client })), url];
    result = await runYtDlp(args, { onStdout, onStderr, trackAs: id });

    if (result.paused || result.code === 0 || result.spawnError) break;
    if (!messages.shouldRetryWithOtherClient(result.stderr)) break;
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
  if (messages.isLoginRequired(result.stderr)) {
    loggedIn = await hasYoutubeSession();
    blockReason = loggedIn ? 'blocked' : 'not-logged-in';
  }
  return {
    success: false,
    code: result.code,
    error: messages.friendlyDownloadError(result.stderr, { loggedIn }),
    blockReason,
    client: clientInfo,
  };
}

ipcMain.handle('pause-download', (event, { id }) => {
  return { success: stopDownload(id) };
});
