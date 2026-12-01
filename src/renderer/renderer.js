const webview = document.getElementById('yt-view');
const btnBack = document.getElementById('btn-back');
const btnForward = document.getElementById('btn-forward');
const btnReload = document.getElementById('btn-reload');
const btnHome = document.getElementById('btn-home');
const btnAddCurrent = document.getElementById('btn-add-current');
const btnAddPlaylist = document.getElementById('btn-add-playlist');
const urlInput = document.getElementById('url-input');
const btnAddUrl = document.getElementById('btn-add-url');
const globalModeSelect = document.getElementById('global-mode');
const btnChooseDir = document.getElementById('btn-choose-dir');
const btnOpenDir = document.getElementById('btn-open-dir');
const queueList = document.getElementById('queue-list');
const queueCount = document.getElementById('queue-count');
const btnDownloadAll = document.getElementById('btn-download-all');
const btnPauseAll = document.getElementById('btn-pause-all');
const btnClearList = document.getElementById('btn-clear-list');
const loginModalOverlay = document.getElementById('login-modal-overlay');
const btnLoginGo = document.getElementById('btn-login-go');
const btnLoginDismiss = document.getElementById('btn-login-dismiss');

let currentBrowsedUrl = null;
let currentBrowsedTitle = null;
let queue = [];
let nextId = 1;
let batchPaused = false;
let batchWaiting = null; // { id, cancel } mientras se espera entre canciones de "Descargar todo"

// Pausa al azar entre canciones de "Descargar todo", para no pedirle a YouTube
// decenas de canciones seguidas desde la misma IP (eso es lo que hace un bot).
const BATCH_DELAY_MIN_SECONDS = 3;
const BATCH_DELAY_MAX_SECONDS = 8;

function getVideoId(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) return u.pathname.slice(1) || null;
    if (u.hostname.includes('youtube.com') && u.pathname === '/watch' && u.searchParams.has('v')) {
      return u.searchParams.get('v');
    }
  } catch {
    return null;
  }
  return null;
}

function isValidYoutubeUrl(url) {
  return getVideoId(url) !== null;
}

function getPlaylistId(url) {
  try {
    const u = new URL(url);
    if (u.searchParams.has('list')) return u.searchParams.get('list');
  } catch {
    return null;
  }
  return null;
}

// --- Navegación del webview embebido ---

function updateFromUrl(url) {
  currentBrowsedUrl = url;
  const active = isValidYoutubeUrl(url);
  btnAddCurrent.disabled = !active;
  btnAddCurrent.textContent = active ? '+ Agregar video actual' : 'Navega a un video...';

  btnAddPlaylist.disabled = !getPlaylistId(url);
  btnAddPlaylist.textContent = '+ Agregar lista';
}

function updateNavButtons() {
  btnBack.disabled = !webview.canGoBack();
  btnForward.disabled = !webview.canGoForward();
}

btnBack.addEventListener('click', () => webview.goBack());
btnForward.addEventListener('click', () => webview.goForward());
btnReload.addEventListener('click', () => webview.reload());
btnHome.addEventListener('click', () => webview.loadURL('https://www.youtube.com'));

webview.addEventListener('did-navigate', (e) => {
  updateFromUrl(e.url);
  updateNavButtons();
});
webview.addEventListener('did-navigate-in-page', (e) => {
  updateFromUrl(e.url);
  updateNavButtons();
});
webview.addEventListener('page-title-updated', (e) => {
  if (isValidYoutubeUrl(currentBrowsedUrl)) {
    currentBrowsedTitle = e.title.replace(/\s*-\s*YouTube\s*$/, '');
  }
});

// --- Cola de descargas ---

function findItem(id) {
  return queue.find((i) => i.id === id);
}

function renderQueue() {
  saveQueueSoon();
  queueCount.textContent = `${queue.length} video${queue.length === 1 ? '' : 's'}`;
  const anyDownloading = queue.some((i) => i.status === 'downloading') || batchWaiting !== null;
  const anyPaused = queue.some((i) => i.status === 'paused');
  const anyPending = queue.some((i) => i.status === 'pending' || i.status === 'error' || i.status === 'paused');
  btnClearList.disabled = queue.length === 0;
  btnDownloadAll.disabled = anyDownloading || !anyPending;

  btnPauseAll.textContent = anyDownloading ? 'Pausar' : 'Continuar descargando';
  btnPauseAll.disabled = !anyDownloading && !anyPaused;

  queueList.innerHTML = '';

  if (queue.length === 0) {
    const empty = document.createElement('div');
    empty.id = 'queue-empty';
    empty.textContent = 'Lista vacía. Agrega un video con el link o navegando en el panel de la izquierda.';
    queueList.appendChild(empty);
    return;
  }

  for (const item of queue) {
    queueList.appendChild(renderQueueItem(item));
  }
}

function statusLabel(item) {
  if (item.status === 'pending' && item.waitSeconds) {
    return `Esperando ${item.waitSeconds} s para no saturar a YouTube...`;
  }
  if (item.status === 'pending') return 'Pendiente';
  if (item.status === 'downloading') return item.line || 'Descargando...';
  if (item.status === 'paused') return 'Pausado';
  if (item.status === 'done') {
    const renamed = (item.files || []).find((f) => f.action === 'renamed');
    if (renamed) return `Completado · ya había otro archivo con ese nombre, se guardó como "${renamed.name}"`;
    return item.client ? `Completado · cliente: ${item.client.label}` : 'Completado';
  }
  if (item.status === 'error') return `Error: ${item.error || ''}`;
  return '';
}

function renderQueueItem(item) {
  const el = document.createElement('div');
  el.className = `queue-item status-${item.status}`;
  el.dataset.id = item.id;

  const thumb = document.createElement('img');
  thumb.className = 'queue-item-thumb';
  thumb.src = item.thumbnail || '';
  thumb.alt = '';

  const body = document.createElement('div');
  body.className = 'queue-item-body';

  const title = document.createElement('div');
  title.className = 'queue-item-title';
  title.textContent = item.title || item.url;
  title.title = item.title || item.url;

  const controls = document.createElement('div');
  controls.className = 'queue-item-controls';

  const modeSelect = document.createElement('select');
  const optAudio = new Option('Audio (MP3)', 'audio', item.mode === 'audio', item.mode === 'audio');
  const optVideo = new Option('Video (MP4)', 'video', item.mode === 'video', item.mode === 'video');
  modeSelect.appendChild(optAudio);
  modeSelect.appendChild(optVideo);
  modeSelect.disabled = item.status === 'downloading' || item.status === 'done';
  modeSelect.addEventListener('change', () => {
    item.mode = modeSelect.value;
    saveQueueSoon();
  });

  const downloadBtnLabel = { done: 'Volver a descargar', paused: 'Continuar', downloading: 'Descargando...' }[item.status] || 'Descargar';
  const downloadBtn = document.createElement('button');
  downloadBtn.textContent = downloadBtnLabel;
  downloadBtn.disabled = item.status === 'downloading';
  downloadBtn.addEventListener('click', () => downloadItem(item.id));

  const removeBtn = document.createElement('button');
  removeBtn.className = 'btn-remove';
  removeBtn.textContent = 'Quitar';
  removeBtn.disabled = item.status === 'downloading';
  removeBtn.addEventListener('click', () => removeFromQueue(item.id));

  controls.appendChild(modeSelect);
  controls.appendChild(downloadBtn);
  controls.appendChild(removeBtn);

  const progress = document.createElement('div');
  progress.className = 'queue-item-progress';
  const progressFill = document.createElement('div');
  progressFill.className = 'queue-item-progress-fill';
  progressFill.style.width = `${item.percent || 0}%`;
  const statusText = document.createElement('div');
  statusText.className = 'queue-item-status-text';
  statusText.textContent = statusLabel(item);
  progress.appendChild(progressFill);
  progress.appendChild(statusText);

  body.appendChild(title);
  body.appendChild(controls);
  body.appendChild(progress);

  el.appendChild(thumb);
  el.appendChild(body);
  return el;
}

function addToQueue(url, presetTitle, presetThumbnail) {
  const videoId = getVideoId(url);
  if (!videoId) return;
  if (queue.some((i) => getVideoId(i.url) === videoId)) return; // ya está en la lista

  const item = {
    id: nextId++,
    url,
    title: presetTitle || LOADING_TITLE,
    thumbnail: presetThumbnail || null,
    mode: globalModeSelect.value,
    status: 'pending',
    percent: 0,
    line: '',
    error: null,
  };
  queue.push(item);
  renderQueue();

  if (presetTitle && presetThumbnail) return; // ya tenemos todo lo necesario (ej: agregado desde una lista)
  loadVideoInfo(item);
}

const LOADING_TITLE = 'Cargando información...';

function loadVideoInfo(item) {
  const { url } = item;
  window.api
    .getVideoInfo(url)
    .catch((err) => ({ success: false, error: err.message }))
    .then((info) => {
      const current = findItem(item.id);
      if (!current) return;
      if (info.success) {
        current.title = info.title || current.title;
        current.thumbnail = info.thumbnail || null;
      } else if (current.title === LOADING_TITLE) {
        // Sin título no se puede mostrar otra cosa, pero la descarga puede funcionar igual.
        current.title = `${url} (no se pudo leer el título)`;
      }
      renderQueue();
    });
}

// --- Guardar la cola entre sesiones ---
// La cola se guarda en el almacenamiento local de la ventana cada vez que
// cambia, y se restaura al abrir la app.

const QUEUE_STORAGE_KEY = 'yt-audio-desktop:queue:v1';
const PERSISTED_FIELDS = ['id', 'url', 'title', 'thumbnail', 'mode', 'status', 'percent', 'error', 'client', 'files', 'blockReason'];
let saveQueueTimer = null;

function saveQueueNow() {
  clearTimeout(saveQueueTimer);
  try {
    const data = queue.map((item) => Object.fromEntries(PERSISTED_FIELDS.map((f) => [f, item[f] ?? null])));
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    console.error('No se pudo guardar la cola:', err);
  }
}

function saveQueueSoon() {
  clearTimeout(saveQueueTimer);
  saveQueueTimer = setTimeout(saveQueueNow, 300);
}

function restoreQueue() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(saved)) return;
  queue = saved
    .filter((item) => item && typeof item.url === 'string' && isValidYoutubeUrl(item.url))
    .map((item) => ({
      ...item,
      // Lo que estaba descargando cuando se cerró la app queda pausado: sus
      // archivos parciales se conservan y se puede continuar desde ahí.
      status: item.status === 'downloading' ? 'paused' : item.status || 'pending',
      mode: item.mode === 'video' ? 'video' : 'audio',
      percent: item.percent || 0,
      line: '',
      waitSeconds: 0,
    }));
  nextId = queue.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
  for (const item of queue) {
    if (item.title === LOADING_TITLE) loadVideoInfo(item);
  }
}

window.addEventListener('beforeunload', saveQueueNow);

function describePlaylistId(listId) {
  if (!listId) return 'esta lista';
  if (listId.startsWith('RD')) return 'un Mix/Radio automático de YouTube (no es una lista fija, son canciones relacionadas que YouTube arma sobre la marcha)';
  if (listId === 'WL') return 'tu lista de "Ver más tarde"';
  if (listId === 'LL') return 'tus videos con "Me gusta"';
  return 'esta playlist';
}

async function addPlaylistToQueue(playlistUrl) {
  const listId = getPlaylistId(playlistUrl);
  btnAddPlaylist.disabled = true;
  btnAddPlaylist.textContent = 'Cargando lista...';

  const result = await window.api
    .getPlaylistInfo(playlistUrl)
    .catch((err) => ({ success: false, error: err.message }));

  if (result.success) {
    const proceed =
      result.items.length <= 25 ||
      confirm(`Encontré ${result.items.length} videos en ${describePlaylistId(listId)}. ¿Agregarlos todos a la cola?`);

    if (proceed) {
      for (const item of result.items) {
        addToQueue(item.url, item.title, item.thumbnail);
      }
    }
    updateFromUrl(currentBrowsedUrl);
  } else {
    console.error('No se pudo leer la lista:', result.error);
    btnAddPlaylist.textContent = 'Error al leer la lista';
    setTimeout(() => updateFromUrl(currentBrowsedUrl), 2500);
  }
}

function removeFromQueue(id) {
  const item = findItem(id);
  if (item && item.status === 'downloading') return;
  queue = queue.filter((i) => i.id !== id);
  renderQueue();
}

function clearQueue() {
  queue = queue.filter((i) => i.status === 'downloading');
  renderQueue();
}

async function downloadItem(id) {
  const item = findItem(id);
  if (!item || item.status === 'downloading') return;

  item.status = 'downloading';
  item.percent = 0;
  item.error = null;
  renderQueue();

  let result;
  try {
    result = await window.api.startDownload({ id: item.id, url: item.url, mode: item.mode });
  } catch (err) {
    result = { success: false, error: `Error interno: ${err.message}` };
  }

  const current = findItem(id);
  if (!current) return;

  if (result.client) current.client = result.client;
  current.files = result.files || null;

  if (result.success) {
    current.status = 'done';
    current.percent = 100;
  } else if (result.paused) {
    current.status = 'paused';
  } else {
    current.status = 'error';
    current.error = result.error || `código ${result.code}`;
    current.blockReason = result.blockReason || null;
    if (result.blockReason) showBlockModal(result.blockReason);
  }
  renderQueue();
}

const BLOCK_MODAL_TEXTS = {
  'not-logged-in': {
    title: 'YouTube pide iniciar sesión',
    text:
      'YouTube cortó la descarga y pide confirmar que no eres un bot. Esto pasa cuando se ' +
      'descarga sin haber iniciado sesión. Inicia sesión con tu cuenta de Google en el ' +
      'navegador de la izquierda y vuelve a intentar. Se detuvo "Descargar todo" mientras tanto.',
    showLogin: true,
  },
  blocked: {
    title: 'YouTube bloqueó tu conexión por un rato',
    text:
      'Ya tienes la sesión iniciada y la app probó con todos los clientes, pero YouTube sigue ' +
      'pidiendo confirmar que no eres un bot. Es un bloqueo temporal de tu conexión (IP), ' +
      'normalmente por muchas descargas seguidas. Se detuvo "Descargar todo" para no empeorarlo.\n\n' +
      'Qué puedes hacer:\n' +
      '• Esperar unas horas y volver a intentar.\n' +
      '• Reiniciar el router: si tu internet cambia de IP al reiniciarlo, el bloqueo se quita al momento.\n' +
      '• Por un tiempo, descargar menos canciones seguidas.',
    showLogin: false,
  },
};

function showBlockModal(reason) {
  const content = BLOCK_MODAL_TEXTS[reason] || BLOCK_MODAL_TEXTS['not-logged-in'];
  document.getElementById('login-modal-title').textContent = content.title;
  document.getElementById('login-modal-text').textContent = content.text;
  btnLoginGo.classList.toggle('hidden', !content.showLogin);
  btnLoginDismiss.textContent = content.showLogin ? 'Cerrar' : 'Entendido';
  loginModalOverlay.classList.remove('hidden');
}

function hideLoginModal() {
  loginModalOverlay.classList.add('hidden');
}

btnLoginGo.addEventListener('click', () => {
  webview.loadURL('https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fwww.youtube.com%2F');
  hideLoginModal();
});

btnLoginDismiss.addEventListener('click', hideLoginModal);

function pauseAll() {
  batchPaused = true;
  if (batchWaiting) batchWaiting.cancel();
  // Pueden ser varias a la vez (o esperando turno): se pausan todas.
  for (const item of queue.filter((i) => i.status === 'downloading')) {
    window.api.pauseDownload(item.id);
  }
}

// Espera mostrando una cuenta regresiva en la canción que sigue.
// Devuelve false si se canceló (por "Pausar" o porque quitaron la canción).
function waitBeforeNext(id, seconds) {
  return new Promise((resolve) => {
    let remaining = seconds;
    let timer = null;

    const finish = (completed) => {
      clearInterval(timer);
      batchWaiting = null;
      const item = findItem(id);
      if (item) item.waitSeconds = 0;
      renderQueue();
      resolve(completed);
    };

    batchWaiting = { id, cancel: () => finish(false) };
    const item = findItem(id);
    if (item) item.waitSeconds = remaining;
    renderQueue();

    timer = setInterval(() => {
      remaining -= 1;
      const current = findItem(id);
      if (!current) return finish(false);
      if (remaining <= 0) return finish(true);
      current.waitSeconds = remaining;
      updateItemProgress(current);
    }, 1000);
  });
}

function randomBatchDelay() {
  const span = BATCH_DELAY_MAX_SECONDS - BATCH_DELAY_MIN_SECONDS;
  return BATCH_DELAY_MIN_SECONDS + Math.floor(Math.random() * (span + 1));
}

let batchRunning = false;

async function downloadAll() {
  if (batchRunning) return;
  batchRunning = true;
  batchPaused = false;
  try {
    const pending = queue
      .filter((i) => i.status === 'pending' || i.status === 'error' || i.status === 'paused')
      .map((i) => i.id);
    let previousHitYoutube = false;

    for (const id of pending) {
      if (batchPaused) break;
      const item = findItem(id);
      if (!item || item.status === 'downloading' || item.status === 'done') continue;

      // Sin espera antes de la primera canción, solo entre una y otra.
      if (previousHitYoutube) {
        const completed = await waitBeforeNext(id, randomBatchDelay());
        if (!completed || batchPaused) continue;
      }

      await downloadItem(id);
      const after = findItem(id);
      // Si YouTube está bloqueando, las siguientes van a fallar igual (y en el
      // caso de bloqueo de IP, seguir insistiendo lo empeora).
      if (after && after.blockReason) {
        batchPaused = true;
        break;
      }
      previousHitYoutube = !after || after.status !== 'paused';
    }
  } finally {
    batchRunning = false;
    renderQueue();
  }
}

// Actualiza solo la barra y el texto de una canción, sin redibujar la lista.
// Redibujar todo varias veces por segundo cerraba los menús desplegables
// (formato Audio/Video) que el usuario tuviera abiertos en otras canciones.
function updateItemProgress(item) {
  const el = queueList.querySelector(`.queue-item[data-id="${item.id}"]`);
  if (!el) return renderQueue();
  el.querySelector('.queue-item-progress-fill').style.width = `${item.percent || 0}%`;
  el.querySelector('.queue-item-status-text').textContent = statusLabel(item);
}

window.api.onDownloadProgress(({ id, percent, line, client }) => {
  const item = findItem(id);
  if (!item) return;
  if (client) item.client = client;
  if (percent !== null && percent !== undefined) item.percent = percent;
  if (line) item.line = line;
  updateItemProgress(item);
});

// --- Toolbar ---

btnAddCurrent.addEventListener('click', () => {
  if (isValidYoutubeUrl(currentBrowsedUrl)) {
    addToQueue(currentBrowsedUrl, currentBrowsedTitle);
  }
});

btnAddPlaylist.addEventListener('click', () => {
  if (getPlaylistId(currentBrowsedUrl)) {
    addPlaylistToQueue(currentBrowsedUrl);
  }
});

btnAddUrl.addEventListener('click', () => {
  const url = urlInput.value.trim();
  if (isValidYoutubeUrl(url)) {
    addToQueue(url);
    urlInput.value = '';
  } else {
    urlInput.style.borderColor = '#c62828';
    setTimeout(() => (urlInput.style.borderColor = ''), 1200);
  }
});

urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnAddUrl.click();
});

btnChooseDir.addEventListener('click', async () => {
  await window.api.chooseDownloadDir();
});

btnOpenDir.addEventListener('click', () => window.api.openDownloadDir());

btnDownloadAll.addEventListener('click', downloadAll);
btnPauseAll.addEventListener('click', () => {
  if (queue.some((i) => i.status === 'downloading') || batchWaiting) {
    pauseAll();
  } else {
    downloadAll();
  }
});
btnClearList.addEventListener('click', clearQueue);

restoreQueue();
renderQueue();

// --- Actualización de yt-dlp ---

const updateModalOverlay = document.getElementById('update-modal-overlay');
const updateModalIcon = document.getElementById('update-modal-icon');
const updateModalTitle = document.getElementById('update-modal-title');
const updateModalText = document.getElementById('update-modal-text');
const updateModalProgress = document.getElementById('update-modal-progress');
const updateModalFill = document.getElementById('update-modal-progress-fill');
const updateModalActions = document.getElementById('update-modal-actions');
const btnUpdateModalClose = document.getElementById('btn-update-modal-close');

let updateModalTimer = null;

// closable: muestra "Cerrar". background: muestra "Seguir en segundo plano".
function showUpdateModal({ title, text, percent = null, progress = true, closable = false, background = false, state = 'busy' }) {
  clearTimeout(updateModalTimer);
  if (updateDismissed) return;
  updateModalOverlay.classList.remove('hidden');
  updateModalIcon.dataset.state = state;
  updateModalTitle.textContent = title;
  updateModalText.textContent = text;
  updateModalProgress.classList.toggle('hidden', !progress);
  updateModalProgress.classList.toggle('indeterminate', progress && percent === null);
  updateModalFill.style.width = percent === null ? '' : `${percent}%`;
  updateModalActions.classList.toggle('hidden', !closable && !background);
  btnUpdateModalClose.classList.toggle('hidden', !closable);
  btnUpdateModalBackground.classList.toggle('hidden', !background);
}

function hideUpdateModal() {
  clearTimeout(updateModalTimer);
  updateModalOverlay.classList.add('hidden');
}

btnUpdateModalClose.addEventListener('click', hideUpdateModal);

// Si el usuario elige seguir en segundo plano, no volvemos a mostrar el modal
// en esta actualización: el resultado se ve en la barra de abajo y en Info.
const btnUpdateModalBackground = document.getElementById('btn-update-modal-background');
let updateDismissed = false;
btnUpdateModalBackground.addEventListener('click', () => {
  hideUpdateModal();
  updateDismissed = true;
});

// El modal solo aparece cuando realmente se descarga algo; la consulta de
// versión es rápida y no hace falta interrumpir al usuario por eso.
let updateModalShown = false;

window.api.onYtDlpUpdateStatus((status) => {
  if (status.state === 'downloading') {
    updateModalShown = true;
    const pct = typeof status.percent === 'number' ? Math.round(status.percent) : null;
    showUpdateModal({
      title: 'Actualizando yt-dlp',
      text: `Descargando la versión ${status.version}${pct !== null ? ` (${pct}%)` : ''}...`,
      percent: pct,
      background: true,
    });
  } else if (status.state === 'verifying') {
    showUpdateModal({ title: 'Actualizando yt-dlp', text: 'Verificando la descarga...', percent: 100, background: true });
  } else if (status.state === 'updated') {
    updateModalShown = false;
    showUpdateModal({
      title: 'yt-dlp actualizado',
      text: `Ahora usas la versión ${status.version}.`,
      progress: false,
      state: 'done',
    });
    updateModalTimer = setTimeout(hideUpdateModal, 2500);
    updateDismissed = false; // la próxima actualización vuelve a mostrarse
  } else if (status.state === 'error' && updateModalShown) {
    updateModalShown = false;
    showUpdateModal({
      title: 'No se pudo actualizar yt-dlp',
      text: `Se sigue usando la versión ${status.version || 'actual'}. Detalle: ${status.error}`,
      progress: false,
      closable: true,
      state: 'error',
    });
  }
  if (status.state === 'error' || status.state === 'up-to-date') updateDismissed = false;

  refreshEngineStatus();
  if (!infoModalOverlay.classList.contains('hidden')) refreshInfoModal();
});

window.api.onPotProviderStatus(() => {
  refreshEngineStatus();
  if (!infoModalOverlay.classList.contains('hidden')) refreshInfoModal();
});

window.api.onYoutubeClientChanged(() => {
  refreshEngineStatus();
  if (!infoModalOverlay.classList.contains('hidden')) refreshInfoModal();
});

// --- Panel de información (versiones, cliente e historial) ---

const btnInfo = document.getElementById('btn-info');
const infoModalOverlay = document.getElementById('info-modal-overlay');
const btnInfoClose = document.getElementById('btn-info-close');
const btnInfoCheck = document.getElementById('btn-info-check');

const YTDLP_SOURCE_LABELS = {
  updated: 'Actualizado automáticamente',
  bundled: 'Incluido con la app',
  system: 'Instalado en el sistema',
};

function formatDate(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
}

function describeLastCheck(lastCheck, status) {
  if (status && (status.state === 'checking' || status.state === 'downloading' || status.state === 'verifying')) {
    return 'Buscando ahora...';
  }
  if (!lastCheck) return 'Todavía no se buscó';
  const when = formatDate(lastCheck.date);
  if (lastCheck.result === 'up-to-date') return `${when}: ya estaba al día`;
  if (lastCheck.result === 'updated') return `${when}: se actualizó a ${lastCheck.latestVersion}`;
  return `${when}: error (${lastCheck.error})`;
}

const HISTORY_TYPE_NAMES = { app: 'App', 'yt-dlp': 'yt-dlp', client: 'Cliente', 'po-token': 'PO Token' };

const POT_STATE_LABELS = { idle: '...', starting: 'Iniciando...', running: 'Activo', unavailable: 'No incluido', error: 'Con error' };

function describePot(pot, detailed) {
  const label = POT_STATE_LABELS[pot.state] || pot.state;
  if (!detailed) return label;
  const version = pot.version ? ` (bgutil ${pot.version})` : '';
  const error = pot.error && pot.state !== 'running' ? ` — ${pot.error}` : '';
  return `${label}${version}${error}`;
}

function describeHistoryEntry(entry) {
  const name = HISTORY_TYPE_NAMES[entry.type] || entry.type;
  if (entry.type === 'client') return `Cliente: ${entry.previousVersion} → ${entry.version}`;
  if (!entry.previousVersion && entry.type === 'po-token') return `PO Token: versión ${entry.version} (primer registro)`;
  if (!entry.previousVersion) {
    return entry.type === 'app' ? `App: versión ${entry.version} (primer registro)` : `yt-dlp: se descargó la versión ${entry.version}`;
  }
  return `${name}: ${entry.previousVersion} → ${entry.version}`;
}

async function refreshInfoModal() {
  const info = await window.api.getSystemInfo();
  document.getElementById('info-app-version').textContent = info.appVersion;
  document.getElementById('info-ytdlp-version').textContent = info.ytDlp.version || 'No encontrado';
  document.getElementById('info-ytdlp-source').textContent = YTDLP_SOURCE_LABELS[info.ytDlp.source] || '-';
  document.getElementById('info-client').textContent = info.youtubeClient.label;
  document.getElementById('info-pot').textContent = describePot(info.poToken, true);
  document.getElementById('info-last-check').textContent = describeLastCheck(info.ytDlp.lastCheck, info.ytDlp.status);

  const busy = ['checking', 'downloading', 'verifying'].includes(info.ytDlp.status && info.ytDlp.status.state);
  btnInfoCheck.disabled = busy;
  btnInfoCheck.textContent = busy ? 'Buscando...' : 'Buscar actualización de yt-dlp';

  const list = document.getElementById('info-history');
  list.innerHTML = '';
  if (info.history.length === 0) {
    const li = document.createElement('li');
    li.className = 'info-history-empty';
    li.textContent = 'Sin actualizaciones registradas todavía.';
    list.appendChild(li);
  }
  for (const entry of info.history) {
    const li = document.createElement('li');
    const date = document.createElement('span');
    date.className = 'info-history-date';
    date.textContent = formatDate(entry.date);
    const text = document.createElement('span');
    text.textContent = describeHistoryEntry(entry);
    if (entry.reason) {
      const reason = document.createElement('span');
      reason.className = 'info-history-reason';
      reason.textContent = entry.reason;
      text.appendChild(reason);
    }
    li.className = `history-${entry.type}`;
    li.appendChild(date);
    li.appendChild(text);
    list.appendChild(li);
  }
}

function openInfoModal() {
  infoModalOverlay.classList.remove('hidden');
  refreshInfoModal();
}

btnInfo.addEventListener('click', openInfoModal);
document.getElementById('engine-status').addEventListener('click', openInfoModal);

// Barra fija abajo de la cola: versión de yt-dlp y cliente actual, siempre a la vista.
async function refreshEngineStatus() {
  const info = await window.api.getSystemInfo();
  document.getElementById('engine-ytdlp-version').textContent = info.ytDlp.version || '...';
  document.getElementById('engine-client').textContent = info.youtubeClient.short || info.youtubeClient.label;
  const potEl = document.getElementById('engine-pot');
  potEl.textContent = describePot(info.poToken, false);
  potEl.dataset.state = info.poToken.state;
}

refreshEngineStatus();
btnInfoClose.addEventListener('click', () => infoModalOverlay.classList.add('hidden'));
btnInfoCheck.addEventListener('click', async () => {
  btnInfoCheck.disabled = true;
  btnInfoCheck.textContent = 'Buscando...';
  await window.api.checkYtDlpUpdate();
  refreshInfoModal();
});
