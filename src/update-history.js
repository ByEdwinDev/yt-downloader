// Historial de actualizaciones (de la app y de yt-dlp), guardado en userData.
// Formato del archivo:
// { lastAppVersion: "0.1.0", entries: [{ type, version, previousVersion, date, reason? }] }
// type: 'app' | 'yt-dlp' | 'client'

const fs = require('fs');
const path = require('path');

const MAX_ENTRIES = 200;

let historyPath = null;

function init(userDataDir) {
  historyPath = path.join(userDataDir, 'update-history.json');
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(historyPath, 'utf-8'));
    return { lastAppVersion: data.lastAppVersion || null, entries: Array.isArray(data.entries) ? data.entries : [] };
  } catch {
    return { lastAppVersion: null, entries: [] };
  }
}

function save(data) {
  const tmpPath = historyPath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  fs.renameSync(tmpPath, historyPath);
}

function addEntry({ type, version, previousVersion = null, reason = null }) {
  const data = load();
  const entry = { type, version, previousVersion, date: new Date().toISOString() };
  if (reason) entry.reason = reason;
  data.entries.unshift(entry);
  data.entries = data.entries.slice(0, MAX_ENTRIES);
  save(data);
}

// Se llama al arrancar: si la versión de la app cambió desde la última vez,
// es porque se instaló una actualización (o es la primera vez que se abre).
function recordAppVersion(currentVersion) {
  const data = load();
  if (data.lastAppVersion === currentVersion) return;
  data.entries.unshift({
    type: 'app',
    version: currentVersion,
    previousVersion: data.lastAppVersion,
    date: new Date().toISOString(),
  });
  data.entries = data.entries.slice(0, MAX_ENTRIES);
  data.lastAppVersion = currentVersion;
  save(data);
}

function getEntries() {
  return load().entries;
}

module.exports = { init, addEntry, recordAppVersion, getEntries };
