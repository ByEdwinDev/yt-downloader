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
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

module.exports = { exportYoutubeCookies, toNetscapeCookieFile };
