const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const out = require('../src/output-files');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yt-audio-test-'));
}

test('videoIdFromUrl entiende youtube.com y youtu.be', () => {
  assert.equal(out.videoIdFromUrl('https://www.youtube.com/watch?v=abc123&list=x'), 'abc123');
  assert.equal(out.videoIdFromUrl('https://youtu.be/abc123'), 'abc123');
  assert.equal(out.videoIdFromUrl('no es un link'), null);
});

test('tempDirFor es estable por video (para poder continuar descargas)', () => {
  const a = out.tempDirFor('/musica', 'https://www.youtube.com/watch?v=abc123');
  assert.equal(a, out.tempDirFor('/musica', 'https://youtu.be/abc123'));
  assert.ok(a.startsWith(path.join('/musica', '.yt-audio-desktop-descargando')));
});

test('mueve el archivo a la carpeta final y borra la temporal', async () => {
  const dir = tmp();
  const url = 'https://www.youtube.com/watch?v=abc123';
  const tempDir = out.tempDirFor(dir, url);
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(path.join(tempDir, 'Canción.mp3'), 'audio');
  fs.writeFileSync(path.join(tempDir, 'Canción.webp'), 'miniatura sobrante');
  const files = await out.finalizeDownload({ tempDir, downloadDir: dir, url, ffprobePath: null });
  assert.deepEqual(files, [{ name: 'Canción.mp3', action: 'new' }]);
  assert.equal(fs.readFileSync(path.join(dir, 'Canción.mp3'), 'utf8'), 'audio');
  assert.ok(!fs.existsSync(path.join(dir, '.yt-audio-desktop-descargando')));
});

test('si ya hay otro archivo con el mismo nombre, no lo pisa: guarda "(2)", "(3)"...', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'Intro.mp3'), 'otra canción');
  fs.writeFileSync(path.join(dir, 'Intro (2).mp3'), 'y otra más');
  const url = 'https://www.youtube.com/watch?v=nuevo';
  const tempDir = out.tempDirFor(dir, url);
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(path.join(tempDir, 'Intro.mp3'), 'la nueva');
  const files = await out.finalizeDownload({ tempDir, downloadDir: dir, url, ffprobePath: null });
  assert.deepEqual(files, [{ name: 'Intro (3).mp3', action: 'renamed' }]);
  assert.equal(fs.readFileSync(path.join(dir, 'Intro.mp3'), 'utf8'), 'otra canción');
  assert.equal(fs.readFileSync(path.join(dir, 'Intro (3).mp3'), 'utf8'), 'la nueva');
});

test('cleanupStaleTempDirs borra solo las carpetas temporales viejas', () => {
  const dir = tmp();
  const oldDir = out.tempDirFor(dir, 'https://youtu.be/viejo');
  const newDir = out.tempDirFor(dir, 'https://youtu.be/nuevo');
  fs.mkdirSync(oldDir, { recursive: true });
  fs.mkdirSync(newDir, { recursive: true });
  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldDir, tenDaysAgo, tenDaysAgo);
  out.cleanupStaleTempDirs(dir);
  assert.ok(!fs.existsSync(oldDir));
  assert.ok(fs.existsSync(newDir));
});
