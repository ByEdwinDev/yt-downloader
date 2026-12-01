const { app, BrowserWindow, Menu, session, ipcMain, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { exportYoutubeCookies } = require('./cookies');
const ytdlp = require('./ytdlp-updater');
const updateHistory = require('./update-history');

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

// Cliente de YouTube que usa yt-dlp para pedir los videos. Por ahora el que
// elige yt-dlp por defecto; el reintento con otros clientes lo actualiza.
let youtubeClient = { id: 'default', label: 'Predeterminado de yt-dlp' };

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

let mainWindow;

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
      shell.openExternal(url);
      return { action: 'deny' };
    });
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
      if (response === 0) autoUpdater.quitAndInstall();
    });
});

autoUpdater.on('error', (err) => {
  console.error('[autoUpdater]', err.message);
});

ytdlp.onStatus((status) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ytdlp-update-status', status);
});

ipcMain.handle('get-system-info', () => ({
  appVersion: app.getVersion(),
  ytDlp: ytdlp.getInfo(),
  youtubeClient,
  history: updateHistory.getEntries(),
}));

ipcMain.handle('check-ytdlp-update', async () => {
  await ytdlp.checkForUpdates();
  return ytdlp.getInfo();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  try {
    updateHistory.recordAppVersion(app.getVersion());
  } catch (err) {
    console.error('[history]', err.message);
  }
  createWindow();

  if (app.isPackaged) autoUpdater.checkForUpdatesAndNotify();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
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

function friendlyDownloadError(rawStderr) {
  const lines = rawStderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const errorLine = [...lines].reverse().find((l) => l.startsWith('ERROR:')) || lines[lines.length - 1] || '';
  const message = errorLine.replace(/^ERROR:\s*/, '');

  if (LOGIN_REQUIRED_PATTERN.test(message)) {
    return 'YouTube bloqueó la descarga sin una sesión iniciada (error 403 o "no sos un bot"). Volvé a iniciar sesión en el navegador embebido.';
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

ipcMain.handle('get-video-info', async (event, { url }) => {
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookiesPath = await exportYoutubeCookies(ytSession);
  const ytDlpPath = ytdlp.getPath();

  const args = ['-j', '--no-playlist', '--cookies', cookiesPath, ...jsRuntimeArgs(), url];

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

ipcMain.handle('get-playlist-info', async (event, { url }) => {
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookiesPath = await exportYoutubeCookies(ytSession);
  const ytDlpPath = ytdlp.getPath();

  const isMix = /[?&]list=RD/i.test(url);
  const args = ['--flat-playlist', '-j', '--cookies', cookiesPath, ...jsRuntimeArgs()];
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

const runningDownloads = new Map();

ipcMain.handle('start-download', async (event, { id, url, mode }) => {
  const config = loadConfig();
  const ytSession = session.fromPartition(YOUTUBE_PARTITION);
  const cookiesPath = await exportYoutubeCookies(ytSession);

  const outputTemplate = path.join(config.downloadDir, '%(title)s.%(ext)s');
  const ytDlpPath = ytdlp.getPath();

  const args =
    mode === 'audio'
      ? ['-x', '--audio-format', 'mp3', '--no-playlist', '--cookies', cookiesPath, ...ffmpegLocationArgs(), ...jsRuntimeArgs(), '--newline', '-o', outputTemplate, url]
      : ['-f', 'bestvideo+bestaudio/best', '--merge-output-format', 'mp4', '--no-playlist', '--cookies', cookiesPath, ...ffmpegLocationArgs(), ...jsRuntimeArgs(), '--newline', '-o', outputTemplate, url];

  return new Promise((resolve) => {
    const proc = spawn(ytDlpPath, args);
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
      if (paused) {
        resolve({ success: false, paused: true });
      } else if (code === 0) {
        resolve({ success: true, code });
      } else {
        resolve({
          success: false,
          code,
          error: friendlyDownloadError(stderrBuffer),
          needsLogin: LOGIN_REQUIRED_PATTERN.test(stderrBuffer),
        });
      }
    });

    proc.on('error', (err) => {
      runningDownloads.delete(id);
      resolve({ success: false, error: err.message });
    });

    proc._markPaused = () => {
      paused = true;
    };
  });
});

ipcMain.handle('pause-download', (event, { id }) => {
  const proc = runningDownloads.get(id);
  if (!proc) return { success: false };
  proc._markPaused();
  proc.kill();
  return { success: true };
});
