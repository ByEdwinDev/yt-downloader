const fs = require('fs');
const os = require('os');
const path = require('path');

function toNetscapeCookieFile(cookies) {
  const lines = ['# Netscape HTTP Cookie File'];
  for (const cookie of cookies) {
    const domain = cookie.domain.startsWith('.') ? cookie.domain : `.${cookie.domain}`;
    const includeSubdomains = 'TRUE';
    const cookiePath = cookie.path || '/';
    const secure = cookie.secure ? 'TRUE' : 'FALSE';
    const expiration = cookie.expirationDate ? Math.floor(cookie.expirationDate) : 0;
    lines.push([domain, includeSubdomains, cookiePath, secure, expiration, cookie.name, cookie.value].join('\t'));
  }
  return lines.join('\n') + '\n';
}

async function exportYoutubeCookies(session) {
  const cookies = await session.cookies.get({ domain: 'youtube.com' });
  const googleCookies = await session.cookies.get({ domain: 'google.com' });
  const all = [...cookies, ...googleCookies];

  const content = toNetscapeCookieFile(all);
  const filePath = path.join(os.tmpdir(), 'yt-audio-desktop-cookies.txt');
  writeFileAtomic(filePath, content);
  return filePath;
}

// Escribe primero a un archivo temporal y después lo renombra al nombre final.
// Renombrar es instantáneo, así que yt-dlp nunca lee un archivo a medio escribir
// aunque haya varias descargas a la vez. Permisos 600: son las cookies de la
// sesión de Google, otros usuarios de la PC no deberían poder leerlas.
function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode: 0o600 });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    // En Windows el rename puede fallar si yt-dlp tiene el archivo abierto
    // justo en ese momento; en ese caso escribimos directo como antes.
    fs.rmSync(tmpPath, { force: true });
    fs.writeFileSync(filePath, content, { encoding: 'utf-8', mode: 0o600 });
  }
}

module.exports = { exportYoutubeCookies, toNetscapeCookieFile };
