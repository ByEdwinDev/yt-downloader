// Limita cuántas tareas corren a la vez; las demás esperan su turno en orden.
// Se usa para no lanzar muchas descargas simultáneas contra YouTube.

function createSlotPool(max) {
  let active = 0;
  const waiters = []; // [{ id, resolve }]

  return {
    get active() {
      return active;
    },
    get waiting() {
      return waiters.length;
    },
    isFull() {
      return active >= max;
    },
    // Resuelve true cuando hay lugar, o false si se canceló mientras esperaba.
    acquire(id) {
      if (active < max) {
        active += 1;
        return Promise.resolve(true);
      }
      return new Promise((resolve) => waiters.push({ id, resolve }));
    },
    release() {
      const next = waiters.shift();
      if (next) next.resolve(true); // el lugar pasa directo a la siguiente
      else active -= 1;
    },
    // Saca de la espera a una tarea que todavía no arrancó.
    cancel(id) {
      const index = waiters.findIndex((w) => w.id === id);
      if (index === -1) return false;
      const [waiter] = waiters.splice(index, 1);
      waiter.resolve(false);
      return true;
    },
  };
}

module.exports = { createSlotPool };
