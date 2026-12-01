const test = require('node:test');
const assert = require('node:assert/strict');
const o = require('../src/ytdlp-options');

test('audio: MP3 en máxima calidad con metadatos y carátula', () => {
  const args = o.downloadArgs({ mode: 'audio', outputTemplate: '/tmp/x/%(title)s.%(ext)s' });
  assert.deepEqual(args.slice(0, 5), ['-x', '--audio-format', 'mp3', '--audio-quality', '0']);
  for (const flag of ['--embed-metadata', '--embed-thumbnail', '--no-playlist', '--newline']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('-o') + 1], '/tmp/x/%(title)s.%(ext)s');
});

test('video: prefiere H.264 + AAC en MP4', () => {
  const args = o.downloadArgs({ mode: 'video', outputTemplate: 'x' });
  assert.equal(args[args.indexOf('-S') + 1], 'vcodec:h264,res,acodec:aac');
  assert.equal(args[args.indexOf('--merge-output-format') + 1], 'mp4');
  assert.ok(!args.includes('-x'));
});

test('los Mix de YouTube se limitan y las playlists normales no', () => {
  assert.ok(o.playlistArgs('https://www.youtube.com/watch?v=a&list=RDabc').includes('--playlist-items'));
  assert.ok(!o.playlistArgs('https://www.youtube.com/playlist?list=PLabc').includes('--playlist-items'));
});

test('parsePlaylistItems ignora líneas inválidas y entradas sin id', () => {
  const stdout = ['{"id":"aaa","title":"Uno"}', 'basura', '{"title":"sin id"}', '{"id":"bbb"}', ''].join('\n');
  const items = o.parsePlaylistItems(stdout);
  assert.deepEqual(items.map((i) => [i.id, i.title]), [['aaa', 'Uno'], ['bbb', 'bbb']]);
  assert.equal(items[0].url, 'https://www.youtube.com/watch?v=aaa');
});

test('parseVideoInfo devuelve título, miniatura y duración', () => {
  assert.deepEqual(o.parseVideoInfo('{"title":"T","thumbnail":"u","duration":19,"otro":1}'), { title: 'T', thumbnail: 'u', duration: 19 });
});
