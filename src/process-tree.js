// Lanzar y cortar procesos junto con sus hijos.
//
// yt-dlp lanza otros procesos (ffmpeg para convertir; y en Windows el .exe es
// un lanzador que corre el yt-dlp real como proceso hijo). Si solo cortamos el
// proceso principal, los hijos pueden seguir corriendo solos.

const { spawn, execFile } = require('child_process');

// En Linux/macOS lo lanzamos en su propio grupo de procesos para poder cortar
// el grupo entero de una vez.
function spawnTree(command, args, options = {}) {
  return spawn(command, args, {
    ...options,
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null || !proc.pid) return;
  if (process.platform === 'win32') {
    // /T corta también los procesos hijos, /F los fuerza.
    execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], () => {});
    return;
  }
  try {
    process.kill(-proc.pid, 'SIGTERM'); // pid negativo = todo el grupo
  } catch {
    try {
      proc.kill('SIGTERM');
    } catch {
      // ya había terminado
    }
  }
}

module.exports = { spawnTree, killTree };
