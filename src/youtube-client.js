// Cliente de YouTube que usa yt-dlp para pedir los videos.
//
// YouTube trata distinto a cada "cliente" (web, TV, móvil...) y a veces bloquea
// uno pero no otro. Recordamos el último que funcionó, lo usamos primero, y si
// falla probamos los demás. Cada cambio queda en el historial.

const fs = require('fs');
const path = require('path');
const history = require('./update-history');

// 'default' = no forzar nada y dejar que yt-dlp elija.
const CLIENTS = [
  { id: 'default', label: 'Predeterminado de yt-dlp', short: 'Predeterminado' },
  { id: 'tv', label: 'TV' },
  { id: 'web_safari', label: 'Web (Safari)' },
  { id: 'mweb', label: 'Web móvil' },
];

let statePath = null;
let currentId = 'default';
const listeners = new Set();

function init(userDataDir) {
  statePath = path.join(userDataDir, 'youtube-client.json');
  try {
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    if (CLIENTS.some((c) => c.id === saved.current)) currentId = saved.current;
  } catch {
    // primera vez: se usa el predeterminado
  }
}

function getClient(id) {
  return CLIENTS.find((c) => c.id === id) || CLIENTS[0];
}

function getCurrent() {
  return getClient(currentId);
}

function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setCurrent(id, reason) {
  if (id === currentId) return;
  const previous = getCurrent();
  currentId = getClient(id).id;
  try {
    fs.writeFileSync(statePath, JSON.stringify({ current: currentId }, null, 2));
  } catch (err) {
    console.error('[youtube-client]', err.message);
  }
  history.addEntry({ type: 'client', version: getCurrent().label, previousVersion: previous.label, reason });
  for (const fn of listeners) fn(getCurrent());
}

// Orden de prueba: primero el que funcionó la última vez, después el resto.
function attemptOrder() {
  return [getCurrent(), ...CLIENTS.filter((c) => c.id !== currentId)];
}

function extractorArgs(client) {
  return client.id === 'default' ? [] : ['--extractor-args', `youtube:player_client=${client.id}`];
}

module.exports = { init, getCurrent, setCurrent, onChange, attemptOrder, extractorArgs };
