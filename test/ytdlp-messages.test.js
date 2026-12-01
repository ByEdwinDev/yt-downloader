const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/ytdlp-messages');

test('parseProgress lee el porcentaje de la línea de yt-dlp', () => {
  assert.equal(m.parseProgress('[download]  42.5% of 3.27MiB at 1.2MiB/s ETA 00:02'), 42.5);
  assert.equal(m.parseProgress('[download] 100% of 3.27MiB in 00:00:01'), 100);
  assert.equal(m.parseProgress('[youtube] abc: Downloading webpage'), null);
});

test('detecta los errores de "no eres un bot" / 403', () => {
  assert.ok(m.isLoginRequired("ERROR: [youtube] x: Sign in to confirm you're not a bot"));
  assert.ok(m.isLoginRequired('ERROR: unable to download video data: HTTP Error 403: Forbidden'));
  assert.ok(!m.isLoginRequired('ERROR: [youtube] x: Private video'));
});

test('reintenta con otro cliente solo cuando el error depende del cliente', () => {
  for (const err of [
    "Sign in to confirm you're not a bot",
    'HTTP Error 403: Forbidden',
    'Requested format is not available',
    'No video formats found!',
    'The page needs to be reloaded.',
    'nsig extraction failed',
  ]) {
    assert.ok(m.shouldRetryWithOtherClient(`ERROR: [youtube] x: ${err}`), err);
  }
  for (const err of ['Private video', 'This video is unavailable', 'getaddrinfo ENOTFOUND www.youtube.com']) {
    assert.ok(!m.shouldRetryWithOtherClient(`ERROR: [youtube] x: ${err}`), err);
  }
});

test('lastErrorLine prefiere el último "ERROR:" sobre advertencias posteriores', () => {
  const stderr = 'WARNING: algo\nERROR: [youtube] x: Private video\nWARNING: otra cosa\n';
  assert.equal(m.lastErrorLine(stderr), '[youtube] x: Private video');
});

test('friendlyDownloadError traduce los errores comunes', () => {
  const err = (msg) => `ERROR: [youtube] abc: ${msg}`;
  assert.match(m.friendlyDownloadError(err('Private video. Sign in if you...')), /privado/);
  assert.match(m.friendlyDownloadError(err('This video is unavailable')), /no está disponible/);
  assert.match(m.friendlyDownloadError(err('Video unavailable')), /no está disponible/);
  assert.match(m.friendlyDownloadError(err('Join this channel to get access to members-only content')), /miembros/);
  assert.match(m.friendlyDownloadError('ERROR: getaddrinfo ENOTFOUND www.youtube.com'), /conexión a internet/);
  assert.equal(m.friendlyDownloadError(''), 'Ocurrió un error desconocido al descargar.');
});

test('el bloqueo se explica distinto con y sin sesión iniciada', () => {
  const stderr = "ERROR: [youtube] x: Sign in to confirm you're not a bot";
  assert.match(m.friendlyDownloadError(stderr, { loggedIn: false }), /Inicia sesión/);
  assert.match(m.friendlyDownloadError(stderr, { loggedIn: true }), /bloqueando temporalmente/);
});

test('friendlyInternalError traduce errores de disco', () => {
  assert.match(m.friendlyInternalError(Object.assign(new Error('x'), { code: 'EACCES' })), /permiso/);
  assert.match(m.friendlyInternalError(Object.assign(new Error('x'), { code: 'ENOSPC' })), /espacio/);
  assert.match(m.friendlyInternalError(Object.assign(new Error('x'), { code: 'ENOENT' })), /USB/);
  assert.equal(m.friendlyInternalError(new Error('raro')), 'Error interno: raro');
});
