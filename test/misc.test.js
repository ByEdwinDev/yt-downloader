const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions } = require('../src/ytdlp-updater');
const { toNetscapeCookieFile } = require('../src/cookies');

test('compareVersions ordena las versiones de yt-dlp (fechas)', () => {
  assert.ok(compareVersions('2026.11.23', '2026.11.10') > 0);
  assert.ok(compareVersions('2026.11.23.1', '2026.11.23') > 0);
  assert.ok(compareVersions('2025.12.01', '2026.01.01') < 0);
  assert.equal(compareVersions('2026.11.23', '2026.11.23'), 0);
});

test('toNetscapeCookieFile genera el formato que entiende yt-dlp', () => {
  const text = toNetscapeCookieFile([
    { domain: 'youtube.com', path: '/', secure: true, expirationDate: 2000000000.7, name: 'A', value: '1' },
    { domain: '.google.com', secure: false, name: 'B', value: '2' },
  ]);
  const lines = text.trim().split('\n');
  assert.equal(lines[0], '# Netscape HTTP Cookie File');
  assert.equal(lines[1], ['.youtube.com', 'TRUE', '/', 'TRUE', '2000000000', 'A', '1'].join('\t'));
  assert.equal(lines[2], ['.google.com', 'TRUE', '/', 'FALSE', '0', 'B', '2'].join('\t'));
});
