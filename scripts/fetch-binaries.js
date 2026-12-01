#!/usr/bin/env node
// Descarga yt-dlp, ffmpeg/ffprobe (build estático), Deno y el proveedor de PO Token para una plataforma
// y los deja listos en resources/bin/<platform>/, para bundlear con electron-builder.

const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const platform = process.argv[2] || (process.platform === 'win32' ? 'win' : 'linux');

// Versiones fijas (ver scripts/binaries.json). Así un build no cambia ni se
// rompe solo porque alguna herramienta sacó una versión nueva.
const VERSIONS = JSON.parse(fs.readFileSync(path.join(__dirname, 'binaries.json'), 'utf-8'));

if (platform !== '--check-updates' && !['win', 'linux'].includes(platform)) {
  console.error(`Plataforma no soportada: "${platform}" (usar "win" o "linux")`);
  process.exit(1);
}

const outDir = path.join(ROOT, 'resources', 'bin', platform);

// En Windows usamos el tar.exe del sistema (bsdtar, viene con Windows 10/11),
// que abre .zip y .tar.gz. Con la ruta completa, para no tomar el tar de Git
// (GNU tar), que no abre .zip y confunde "C:" con un servidor remoto.
function tarCommand() {
  if (process.platform !== 'win32') return 'tar';
  return `"${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')}"`;
}

function download(url, destPath, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'yt-audio-desktop-build-script' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          resolve(download(res.headers.location, destPath, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} descargando ${url}`));
          return;
        }
        const file = fs.createWriteStream(destPath);
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
      })
      .on('error', reject);
  });
}

// Con GITHUB_TOKEN (GitHub Actions lo da automáticamente) las consultas a la
// API van autenticadas: sin él el límite es de 60 por hora por IP, y los
// runners de GitHub comparten IP, así que el build podía fallar al azar.
function githubApiHeaders() {
  const headers = { 'User-Agent': 'yt-audio-desktop-build-script', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return headers;
}

function fetchJson(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: githubApiHeaders() }, (res) => {
        // GitHub responde 301 cuando un repo cambia de nombre o de dueño.
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          resolve(fetchJson(res.headers.location, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} consultando ${url}`));
          return;
        }
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

async function fetchYtDlp() {
  console.log(`Buscando yt-dlp ${VERSIONS['yt-dlp']}...`);
  const release = await fetchJson(`https://api.github.com/repos/yt-dlp/yt-dlp/releases/tags/${VERSIONS['yt-dlp']}`);
  // En Linux, yt-dlp_linux es el ejecutable independiente (no necesita Python
  // instalado). Se guarda como "yt-dlp" para que la app lo encuentre igual.
  const assetName = platform === 'win' ? 'yt-dlp.exe' : 'yt-dlp_linux';
  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`No se encontró el asset "${assetName}" en el release de yt-dlp`);

  const destPath = path.join(outDir, platform === 'win' ? 'yt-dlp.exe' : 'yt-dlp');
  console.log(`Descargando ${assetName} (${release.tag_name})...`);
  await download(asset.browser_download_url, destPath);
  if (platform === 'linux') fs.chmodSync(destPath, 0o755);
  console.log(`  -> ${destPath}`);
}

async function fetchFfmpeg() {
  // BtbN solo publica builds "rolling" (borra los viejos), así que fijamos la
  // línea estable (por ejemplo n9.1): recibe solo parches de esa versión.
  const line = VERSIONS.ffmpeg;
  console.log(`Buscando build estático de ffmpeg ${line} (BtbN/FFmpeg-Builds)...`);
  const release = await fetchJson('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest');
  const lineNumber = line.replace(/^n/, '');
  const assetName =
    platform === 'win'
      ? `ffmpeg-${line}-latest-win64-gpl-${lineNumber}.zip`
      : `ffmpeg-${line}-latest-linux64-gpl-${lineNumber}.tar.xz`;
  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`No se encontró el asset "${assetName}" en el release de ffmpeg`);

  const archivePath = path.join(outDir, assetName);
  console.log(`Descargando ${assetName}...`);
  await download(asset.browser_download_url, archivePath);

  console.log('Extrayendo ffmpeg/ffprobe...');
  const folderName = assetName.replace(/\.(zip|tar\.xz)$/, '');

  // Se extraen solo ffmpeg y ffprobe, igual en Linux (.tar.xz) y Windows (.zip).
  const exe = platform === 'win' ? '.exe' : '';
  execSync(
    `${tarCommand()} -xf "${archivePath}" -C "${outDir}" --strip-components=2 "${folderName}/bin/ffmpeg${exe}" "${folderName}/bin/ffprobe${exe}"`,
    { stdio: 'inherit' }
  );
  for (const name of ['ffmpeg', 'ffprobe']) {
    const binPath = path.join(outDir, name + exe);
    if (!fs.existsSync(binPath)) throw new Error(`No se extrajo ${name}${exe} de ${assetName}`);
    if (platform === 'linux') fs.chmodSync(binPath, 0o755);
  }

  fs.unlinkSync(archivePath);
  console.log(`  -> ${outDir}`);
}

async function fetchDeno() {
  console.log(`Buscando Deno ${VERSIONS.deno} (runtime de JS que necesita yt-dlp)...`);
  const release = await fetchJson(`https://api.github.com/repos/denoland/deno/releases/tags/${VERSIONS.deno}`);
  const assetName = platform === 'win' ? 'deno-x86_64-pc-windows-msvc.zip' : 'deno-x86_64-unknown-linux-gnu.zip';
  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`No se encontró el asset "${assetName}" en el release de Deno`);

  const archivePath = path.join(outDir, assetName);
  console.log(`Descargando ${assetName} (${release.tag_name})...`);
  await download(asset.browser_download_url, archivePath);

  console.log('Extrayendo deno...');
  const denoName = platform === 'win' ? 'deno.exe' : 'deno';
  if (platform === 'linux') {
    execSync(`unzip -o "${archivePath}" -d "${outDir}"`, { stdio: 'inherit' });
  } else {
    execSync(`${tarCommand()} -xf "${archivePath}" -C "${outDir}" ${denoName}`, { stdio: 'inherit' });
  }
  if (!fs.existsSync(path.join(outDir, denoName))) throw new Error(`No se extrajo ${denoName} de ${assetName}`);
  if (platform === 'linux') fs.chmodSync(path.join(outDir, 'deno'), 0o755);

  fs.unlinkSync(archivePath);
  console.log(`  -> ${outDir}`);
}

// Proveedor de PO Token (bgutil-ytdlp-pot-provider): un plugin de yt-dlp más un
// servidor local que genera los tokens. El servidor corre con el Deno que ya
// bundleamos; acá solo dejamos su código con las dependencias de producción.
// Plugin y servidor tienen que ser de la misma versión.
async function fetchPotProvider() {
  console.log(`Buscando proveedor de PO Token (bgutil) ${VERSIONS['bgutil-ytdlp-pot-provider']}...`);
  const repo = 'Brainicism/bgutil-ytdlp-pot-provider';
  const release = await fetchJson(`https://api.github.com/repos/${repo}/releases/tags/${VERSIONS['bgutil-ytdlp-pot-provider']}`);
  const tag = release.tag_name;
  const pluginAsset = release.assets.find((a) => a.name === 'bgutil-ytdlp-pot-provider.zip');
  if (!pluginAsset) throw new Error('No se encontró el plugin en el release de bgutil-ytdlp-pot-provider');

  const potDir = path.join(outDir, 'pot-provider');
  fs.rmSync(potDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(potDir, 'plugins'), { recursive: true });

  console.log(`Descargando plugin ${pluginAsset.name} (${tag})...`);
  await download(pluginAsset.browser_download_url, path.join(potDir, 'plugins', pluginAsset.name));

  console.log(`Descargando código del servidor (${tag})...`);
  const archivePath = path.join(potDir, 'source.tar.gz');
  await download(`https://github.com/${repo}/archive/refs/tags/${tag}.tar.gz`, archivePath);
  const topFolder = `bgutil-ytdlp-pot-provider-${tag.replace(/^v/, '')}`;
  execSync(`${tarCommand()} -xzf "${archivePath}" -C "${potDir}" --strip-components=1 "${topFolder}/server"`, { stdio: 'inherit' });
  fs.unlinkSync(archivePath);

  const serverDir = path.join(potDir, 'server');
  for (const extra of ['Dockerfile', 'eslint.config.mjs', '.prettierrc.json', '.gitattributes', 'scripts', 'types', 'tsconfig.json']) {
    fs.rmSync(path.join(serverDir, extra), { recursive: true, force: true });
  }

  // Solo dependencias de producción y sin scripts de instalación: así no se
  // compila "canvas" (módulo nativo opcional de jsdom que no hace falta).
  console.log('Instalando dependencias del servidor (npm ci --omit=dev)...');
  // COREPACK_ENABLE_STRICT=0: el package.json raíz declara pnpm, y si npm viene
  // de corepack se negaría a correr dentro de esta carpeta.
  execSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', {
    cwd: serverDir,
    stdio: 'inherit',
    env: { ...process.env, COREPACK_ENABLE_STRICT: '0' },
  });

  fs.writeFileSync(path.join(potDir, 'VERSION'), tag.replace(/^v/, ''));
  console.log(`  -> ${potDir}`);
}

// Compara las versiones fijas con las últimas publicadas, sin descargar nada.
async function checkUpdates() {
  const latestTag = async (repo) => (await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`)).tag_name;
  const ffmpegRelease = await fetchJson('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest');
  const ffmpegLines = [...new Set(ffmpegRelease.assets.map((a) => (a.name.match(/^ffmpeg-(n\d+\.\d+)-latest/) || [])[1]).filter(Boolean))];
  const newestFfmpeg = ffmpegLines.sort((a, b) => parseFloat(b.slice(1)) - parseFloat(a.slice(1)))[0];

  const rows = [
    ['yt-dlp', VERSIONS['yt-dlp'], await latestTag('yt-dlp/yt-dlp')],
    ['deno', VERSIONS.deno, await latestTag('denoland/deno')],
    ['ffmpeg', VERSIONS.ffmpeg, newestFfmpeg],
    ['bgutil-ytdlp-pot-provider', VERSIONS['bgutil-ytdlp-pot-provider'], await latestTag('Brainicism/bgutil-ytdlp-pot-provider')],
  ];
  for (const [name, pinned, latest] of rows) {
    const mark = pinned === latest ? 'al día' : `hay una nueva: ${latest}`;
    console.log(`${name.padEnd(27)} ${String(pinned).padEnd(12)} ${mark}`);
  }
  console.log('\nPara actualizar: cambiar la versión en scripts/binaries.json, compilar y probar.');
}

(async () => {
  if (platform === '--check-updates') {
    try {
      await checkUpdates();
    } catch (err) {
      console.error('Error consultando versiones:', err.message);
      process.exit(1);
    }
    return;
  }
  fs.mkdirSync(outDir, { recursive: true });
  try {
    await fetchYtDlp();
    await fetchFfmpeg();
    await fetchDeno();
    await fetchPotProvider();
    console.log(`\nBinarios para "${platform}" listos en resources/bin/${platform}/`);
  } catch (err) {
    console.error('Error descargando binarios:', err.message);
    // En GitHub Actions, además lo dejamos como anotación: se ve en el resumen
    // del workflow sin tener que abrir (ni tener permisos para) los registros.
    if (process.env.GITHUB_ACTIONS) {
      const detail = `${err.message}\n${(err.stderr || '').toString().slice(-1500)}`.trim();
      console.log(`::error title=fetch-binaries (${platform})::${detail.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
    }
    process.exit(1);
  }
})();
