const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const history = require('../src/update-history');

test('registra versiones de la app y componentes solo cuando cambian', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-audio-history-'));
  history.init(dir);
  history.recordAppVersion('0.1.0');
  history.recordAppVersion('0.1.0');
  history.recordAppVersion('0.2.0');
  history.recordComponentVersion('po-token', '2.0.2');
  history.recordComponentVersion('po-token', '2.0.2');
  history.addEntry({ type: 'client', version: 'TV', previousVersion: 'Predeterminado', reason: 'bloqueado' });

  const entries = history.getEntries();
  assert.deepEqual(
    entries.map((e) => [e.type, e.previousVersion, e.version]),
    [
      ['client', 'Predeterminado', 'TV'],
      ['po-token', null, '2.0.2'],
      ['app', '0.1.0', '0.2.0'],
      ['app', null, '0.1.0'],
    ]
  );
  assert.equal(entries[0].reason, 'bloqueado');
  assert.ok(!Number.isNaN(Date.parse(entries[0].date)));
});

test('un historial dañado no rompe la app', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-audio-history-'));
  fs.writeFileSync(path.join(dir, 'update-history.json'), '{esto no es json');
  history.init(dir);
  assert.deepEqual(history.getEntries(), []);
  history.recordAppVersion('1.0.0');
  assert.equal(history.getEntries().length, 1);
});
