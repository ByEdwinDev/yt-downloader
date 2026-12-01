// Interpretar la salida de yt-dlp: progreso, tipos de error y mensajes en
// español para el usuario. Funciones puras (sin Electron) para poder probarlas.

const LOGIN_REQUIRED_PATTERN = /sign in to confirm|not a bot|http error 403|403: forbidden/i;

// Errores típicos de cuando YouTube bloquea o rompe un cliente en particular:
// vale la pena reintentar con otro. Los demás (privado, no existe, sin
// internet...) fallarían igual con cualquier cliente.
const RETRY_WITH_OTHER_CLIENT_PATTERN =
  /sign in to confirm|not a bot|http error 403|403: forbidden|http error 400|precondition check failed|requested format is not available|only images are available|no video formats found|page needs to be reloaded|nsig|signature extraction|po token|failed to extract any player response/i;

function parseProgress(text) {
  const match = text.match(/\[download\]\s+([\d.]+)% of/);
  return match ? parseFloat(match[1]) : null;
}

function isLoginRequired(stderr) {
  return LOGIN_REQUIRED_PATTERN.test(stderr);
}

function shouldRetryWithOtherClient(stderr) {
  return RETRY_WITH_OTHER_CLIENT_PATTERN.test(stderr);
}

// La línea de error más relevante: el último "ERROR:", o la última línea.
function lastErrorLine(stderr) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const errorLine = [...lines].reverse().find((l) => l.startsWith('ERROR:')) || lines[lines.length - 1] || '';
  return errorLine.replace(/^ERROR:\s*/, '');
}

function friendlyDownloadError(stderr, { loggedIn = false } = {}) {
  const message = lastErrorLine(stderr);

  if (LOGIN_REQUIRED_PATTERN.test(message)) {
    return loggedIn
      ? 'YouTube está bloqueando temporalmente las descargas desde tu conexión (ya se probaron todos los clientes). Suele durar unas horas.'
      : 'YouTube pide confirmar que no eres un bot. Inicia sesión con tu cuenta de Google en el navegador de la app y vuelve a intentar.';
  }
  if (/private video/i.test(message)) return 'Este video es privado.';
  if (/video (is )?unavailable|no longer available|does not exist/i.test(message)) {
    return 'El video no está disponible (fue eliminado o no existe).';
  }
  if (/members-only/i.test(message)) return 'Este video es exclusivo para miembros del canal.';
  if (/age.?restrict/i.test(message)) return 'El video tiene restricción de edad y no se pudo verificar la cuenta.';
  if (/not available in your country|blocked it/i.test(message)) return 'El video está bloqueado en tu región.';
  if (/network|timed out|timeout|getaddrinfo|ENOTFOUND|ECONNRESET/i.test(message)) {
    return 'Hubo un problema de conexión a internet.';
  }
  if (!message) return 'Ocurrió un error desconocido al descargar.';
  return message;
}

// Errores del sistema (disco, permisos) que no vienen de yt-dlp.
function friendlyInternalError(err) {
  if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') {
    return 'No hay permiso para guardar en la carpeta de descargas. Elige otra con el botón "Carpeta".';
  }
  if (err.code === 'ENOSPC') return 'No queda espacio libre en el disco de la carpeta de descargas.';
  if (err.code === 'ENOENT') {
    return 'No se encontró la carpeta de descargas (¿se desconectó una memoria USB?). Elige otra con el botón "Carpeta".';
  }
  return `Error interno: ${err.message}`;
}

module.exports = {
  parseProgress,
  isLoginRequired,
  shouldRetryWithOtherClient,
  lastErrorLine,
  friendlyDownloadError,
  friendlyInternalError,
};
