const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const history = require('../src/update-history');
const client = require('../src/youtube-client');

test('prueba primero el último cliente que funcionó y recuerda los cambios', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-audio-client-'));
  history.init(dir);
  client.init(dir);
  assert.equal(client.getCurrent().id, 'default');
  assert.deepEqual(client.extractorArgs(client.getCurrent()), []);

  client.setCurrent('web_safari', 'el predeterminado fue bloqueado');
  assert.deepEqual(client.attemptOrder().map((c) => c.id), ['web_safari', 'default', 'tv', 'mweb']);
  assert.deepEqual(client.extractorArgs(client.getCurrent()), ['--extractor-args', 'youtube:player_client=web_safari']);

  client.init(dir); // al reabrir la app se recuerda
  assert.equal(client.getCurrent().id, 'web_safari');
  assert.equal(history.getEntries()[0].type, 'client');
});
