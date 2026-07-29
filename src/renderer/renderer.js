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
  queueCount.textContent = `${queue.length} video${queue.length === 1 ? '' : 's'}`;
  const anyDownloading = queue.some((i) => i.status === 'downloading');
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
    empty.textContent = 'Lista vacía. Agregá un video con el link o navegando en el panel de la izquierda.';
    queueList.appendChild(empty);
    return;
  }

  for (const item of queue) {
    queueList.appendChild(renderQueueItem(item));
  }
}

function statusLabel(item) {
  if (item.status === 'pending') return 'Pendiente';
  if (item.status === 'downloading') return item.line || 'Descargando...';
  if (item.status === 'paused') return 'Pausado';
  if (item.status === 'done') return 'Completado';
  if (item.status === 'error') return `Error: ${item.error || ''}`;
  return '';
}

function renderQueueItem(item) {
  const el = document.createElement('div');
  el.className = `queue-item status-${item.status}`;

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
    title: presetTitle || 'Cargando información...',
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

  window.api.getVideoInfo(url).then((info) => {
    const current = findItem(item.id);
    if (!current) return;
    if (info.success) {
      current.title = info.title || current.title;
      current.thumbnail = info.thumbnail || null;
    }
    renderQueue();
  });
}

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

  const result = await window.api.getPlaylistInfo(playlistUrl);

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

  const result = await window.api.startDownload({ id: item.id, url: item.url, mode: item.mode });

  const current = findItem(id);
  if (!current) return;

  if (result.success) {
    current.status = 'done';
    current.percent = 100;
  } else if (result.paused) {
    current.status = 'paused';
  } else {
    current.status = 'error';
    current.error = result.error || `código ${result.code}`;
    if (result.needsLogin) showLoginModal();
  }
  renderQueue();
}

function showLoginModal() {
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
  const current = queue.find((i) => i.status === 'downloading');
  if (current) window.api.pauseDownload(current.id);
}

async function downloadAll() {
  batchPaused = false;
  const pending = queue
    .filter((i) => i.status === 'pending' || i.status === 'error' || i.status === 'paused')
    .map((i) => i.id);
  for (const id of pending) {
    if (batchPaused) break;
    await downloadItem(id);
  }
}

window.api.onDownloadProgress(({ id, percent, line }) => {
  const item = findItem(id);
  if (!item) return;
  if (percent !== null && percent !== undefined) item.percent = percent;
  if (line) item.line = line;
  renderQueue();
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
  if (queue.some((i) => i.status === 'downloading')) {
    pauseAll();
  } else {
    downloadAll();
  }
});
btnClearList.addEventListener('click', clearQueue);

renderQueue();
