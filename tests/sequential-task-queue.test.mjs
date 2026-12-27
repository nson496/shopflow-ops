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
