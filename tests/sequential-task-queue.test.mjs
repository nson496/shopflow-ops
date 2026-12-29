import test from 'node:test';
import assert from 'node:assert/strict';
import { createSequentialTaskQueue } from '../integrations/sequential-task-queue.mjs';

test('browser read queue runs tasks FIFO and exposes active progress without persistence', async () => {
  const queue = createSequentialTaskQueue();
  const order = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const first = queue.run({ profileId: 'p1', shopId: 's1', run: async setStage => { setStage('connecting'); order.push('first-start'); await firstGate; order.push('first-end'); } });
  const second = queue.run({ profileId: 'p2', shopId: 's2', run: async () => { order.push('second'); } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queue.status().active.profileId, 'p1');
  assert.equal(queue.status().active.stage, 'connecting');
  assert.equal(queue.status().queuedCount, 1);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first-start', 'first-end', 'second']);
  assert.deepEqual(queue.status(), { active: null, queuedCount: 0, queued: [] });
});

test('aborting a queued or stalled read lets the next read run', async () => {
  const queue = createSequentialTaskQueue();
  const stalled = new AbortController();
  const waiting = new AbortController();
  let release;
  let entered;
  const stall = new Promise(resolve => { release = resolve; });
  const active = new Promise(resolve => { entered = resolve; });
  const first = queue.run({signal:stalled.signal, run:()=>{ entered(); return stall; }});
  await active;
  const second = queue.run({signal:waiting.signal, run:()=>assert.fail('canceled queued read started')});
  const next = queue.run({run:async()=>42});
  waiting.abort();
  stalled.abort();
  await Promise.all([assert.rejects(first, {name:'AbortError'}), assert.rejects(second, {name:'AbortError'})]);
  assert.equal(await next, 42);
  release();
});
