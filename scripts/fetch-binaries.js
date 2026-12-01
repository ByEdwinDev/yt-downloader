#!/usr/bin/env node
// Descarga yt-dlp y ffmpeg/ffprobe (build estático) para una plataforma
// y los deja listos en resources/bin/<platform>/, para bundlear con electron-builder.

const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const platform = process.argv[2] || (process.platform === 'win32' ? 'win' : 'linux');

if (!['win', 'linux'].includes(platform)) {
  console.error(`Plataforma no soportada: "${platform}" (usar "win" o "linux")`);
  process.exit(1);
}

const outDir = path.join(ROOT, 'resources', 'bin', platform);
fs.mkdirSync(outDir, { recursive: true });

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

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'yt-audio-desktop-build-script', Accept: 'application/vnd.github+json' } }, (res) => {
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
  console.log('Buscando última versión de yt-dlp...');
  const release = await fetchJson('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest');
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
  console.log('Buscando build estático de ffmpeg (BtbN/FFmpeg-Builds)...');
  const release = await fetchJson('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest');
  const assetName =
    platform === 'win' ? 'ffmpeg-master-latest-win64-gpl.zip' : 'ffmpeg-master-latest-linux64-gpl.tar.xz';
  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`No se encontró el asset "${assetName}" en el release de ffmpeg`);

  const archivePath = path.join(outDir, assetName);
  console.log(`Descargando ${assetName}...`);
  await download(asset.browser_download_url, archivePath);

  console.log('Extrayendo ffmpeg/ffprobe...');
  const folderName = assetName.replace(/\.(zip|tar\.xz)$/, '');

  if (platform === 'linux') {
    execSync(
      `tar -xf "${archivePath}" -C "${outDir}" --strip-components=2 "${folderName}/bin/ffmpeg" "${folderName}/bin/ffprobe"`,
      { stdio: 'inherit' }
    );
    fs.chmodSync(path.join(outDir, 'ffmpeg'), 0o755);
    fs.chmodSync(path.join(outDir, 'ffprobe'), 0o755);
  } else {
    const tmpExtractDir = path.join(outDir, '_extract_tmp');
    execSync(
      `powershell -NoProfile -Command "Expand-Archive -Path '${archivePath}' -DestinationPath '${tmpExtractDir}' -Force"`,
      { stdio: 'inherit' }
    );
    fs.renameSync(path.join(tmpExtractDir, folderName, 'bin', 'ffmpeg.exe'), path.join(outDir, 'ffmpeg.exe'));
    fs.renameSync(path.join(tmpExtractDir, folderName, 'bin', 'ffprobe.exe'), path.join(outDir, 'ffprobe.exe'));
    fs.rmSync(tmpExtractDir, { recursive: true, force: true });
  }

  fs.unlinkSync(archivePath);
  console.log(`  -> ${outDir}`);
}

async function fetchDeno() {
  console.log('Buscando última versión de Deno (runtime de JS que necesita yt-dlp)...');
  const release = await fetchJson('https://api.github.com/repos/denoland/deno/releases/latest');
  const assetName = platform === 'win' ? 'deno-x86_64-pc-windows-msvc.zip' : 'deno-x86_64-unknown-linux-gnu.zip';
  const asset = release.assets.find((a) => a.name === assetName);
  if (!asset) throw new Error(`No se encontró el asset "${assetName}" en el release de Deno`);

  const archivePath = path.join(outDir, assetName);
  console.log(`Descargando ${assetName} (${release.tag_name})...`);
  await download(asset.browser_download_url, archivePath);

  console.log('Extrayendo deno...');
  if (platform === 'linux') {
    execSync(`unzip -o "${archivePath}" -d "${outDir}"`, { stdio: 'inherit' });
    fs.chmodSync(path.join(outDir, 'deno'), 0o755);
  } else {
    execSync(
      `powershell -NoProfile -Command "Expand-Archive -Path '${archivePath}' -DestinationPath '${outDir}' -Force"`,
      { stdio: 'inherit' }
    );
  }

  fs.unlinkSync(archivePath);
  console.log(`  -> ${outDir}`);
}

(async () => {
  try {
    await fetchYtDlp();
    await fetchFfmpeg();
    await fetchDeno();
    console.log(`\nBinarios para "${platform}" listos en resources/bin/${platform}/`);
  } catch (err) {
    console.error('Error descargando binarios:', err.message);
    process.exit(1);
  }
})();
