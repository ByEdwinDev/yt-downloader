// Argumentos de yt-dlp para cada tipo de descarga y lectura de su salida JSON.
// Funciones puras (sin Electron) para poder probarlas.

// MP3 en la mejor calidad VBR (~220-260 kbps). La carátula se recorta a un
// JPG cuadrado de 600 px porque muchas radios de carro no muestran PNG/WebP
// ni imágenes grandes o apaisadas.
const AUDIO_FORMAT_ARGS = [
  '-x',
  '--audio-format',
  'mp3',
  '--audio-quality',
  '0',
  '--ppa',
  "ThumbnailsConvertor:-vf crop='min(iw\\,ih)':'min(iw\\,ih)',scale=600:600",
];

// Video: preferir H.264 + AAC (hasta 1080p), que reproduce cualquier equipo
// (TV, radio con pantalla, celulares viejos). Sin esto yt-dlp elige lo de más
// calidad, que hoy suele ser AV1 4K + Opus y muchos equipos no lo abren.
// Si un video no tiene H.264, se usa lo mejor que haya.
const VIDEO_FORMAT_ARGS = ['-f', 'bv*+ba/b', '-S', 'vcodec:h264,res,acodec:aac', '--merge-output-format', 'mp4'];

// Título, artista, año y carátula dentro del archivo (lo que muestran la radio
// o el celular). También guarda el link del video, que usamos para reconocer
// si un archivo ya descargado es la misma canción.
const METADATA_ARGS = ['--embed-metadata', '--embed-thumbnail', '--convert-thumbnails', 'jpg'];

// Los Mix/Radio de YouTube (list=RD...) son infinitos: se limitan.
const MIX_ITEM_CAP = 50;

function downloadArgs({ mode, outputTemplate }) {
  return [
    ...(mode === 'audio' ? AUDIO_FORMAT_ARGS : VIDEO_FORMAT_ARGS),
    ...METADATA_ARGS,
    '--no-playlist',
    '--newline',
    '-o',
    outputTemplate,
  ];
}

function videoInfoArgs() {
  return ['-j', '--no-playlist'];
}

function playlistArgs(url) {
  const args = ['--flat-playlist', '-j'];
  if (/[?&]list=RD/i.test(url)) args.push('--playlist-items', `1-${MIX_ITEM_CAP}`);
  return args;
}

function parseVideoInfo(stdout) {
  const info = JSON.parse(stdout);
  return { title: info.title, thumbnail: info.thumbnail, duration: info.duration };
}

// --flat-playlist -j da un JSON por línea; se ignoran las líneas que no lo son.
function parsePlaylistItems(stdout) {
  const items = [];
  for (const line of stdout.trim().split('\n')) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (!entry.id) continue;
      items.push({
        id: entry.id,
        url: `https://www.youtube.com/watch?v=${entry.id}`,
        title: entry.title || entry.id,
        thumbnail: `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
      });
    } catch {
      // línea no parseable, se ignora
    }
  }
  return items;
}

module.exports = {
  AUDIO_FORMAT_ARGS,
  VIDEO_FORMAT_ARGS,
  METADATA_ARGS,
  MIX_ITEM_CAP,
  downloadArgs,
  videoInfoArgs,
  playlistArgs,
  parseVideoInfo,
  parsePlaylistItems,
};
