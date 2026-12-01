#!/usr/bin/env node
// Descarga yt-dlp, ffmpeg/ffprobe (build estático), Deno y el proveedor de PO Token para una plataforma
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

function fetchJson(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'yt-audio-desktop-build-script', Accept: 'application/vnd.github+json' } }, (res) => {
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

// Proveedor de PO Token (bgutil-ytdlp-pot-provider): un plugin de yt-dlp más un
// servidor local que genera los tokens. El servidor corre con el Deno que ya
// bundleamos; acá solo dejamos su código con las dependencias de producción.
// Plugin y servidor tienen que ser de la misma versión.
async function fetchPotProvider() {
  console.log('Buscando última versión del proveedor de PO Token (bgutil)...');
  const repo = 'Brainicism/bgutil-ytdlp-pot-provider';
  const release = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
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
  execSync(`tar -xzf "${archivePath}" -C "${potDir}" --strip-components=1 "${topFolder}/server"`, { stdio: 'inherit' });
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

(async () => {
  try {
    await fetchYtDlp();
    await fetchFfmpeg();
    await fetchDeno();
    await fetchPotProvider();
    console.log(`\nBinarios para "${platform}" listos en resources/bin/${platform}/`);
  } catch (err) {
    console.error('Error descargando binarios:', err.message);
    process.exit(1);
  }
})();
