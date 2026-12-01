const test = require('node:test');
const assert = require('node:assert/strict');
const { createSlotPool } = require('../src/slot-pool');

test('no deja pasar más del máximo y atiende en orden', async () => {
  const pool = createSlotPool(2);
  const order = [];
  await pool.acquire('a');
  await pool.acquire('b');
  assert.ok(pool.isFull());
  const c = pool.acquire('c').then((ok) => order.push(['c', ok]));
  const d = pool.acquire('d').then((ok) => order.push(['d', ok]));
  assert.equal(pool.waiting, 2);
  pool.release();
  await c;
  assert.deepEqual(order, [['c', true]]);
  pool.release();
  await d;
  assert.deepEqual(order, [['c', true], ['d', true]]);
  assert.equal(pool.active, 2);
});

test('cancelar a una que espera la saca de la fila sin ocupar lugar', async () => {
  const pool = createSlotPool(1);
  await pool.acquire('a');
  const waiting = pool.acquire('b');
  assert.equal(pool.cancel('b'), true);
  assert.equal(await waiting, false);
  assert.equal(pool.cancel('b'), false);
  pool.release();
  assert.equal(pool.active, 0);
});
