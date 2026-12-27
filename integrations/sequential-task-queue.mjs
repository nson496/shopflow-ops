/** In-memory FIFO queue for browser reads. Nothing is persisted. */
export function createSequentialTaskQueue() {
  const waiting = [];
  let active = null;

  function pump() {
    if (active || !waiting.length) return;
    const item = waiting.shift();
    active = { id: item.id, profileId: item.profileId, shopId: item.shopId, stage: 'queued', startedAt: new Date().toISOString() };
    Promise.resolve().then(() => item.run(stage => {
      if (active?.id === item.id) active.stage = String(stage || '').slice(0, 80);
    })).then(item.resolve, item.reject).finally(() => {
      if (active?.id === item.id) active = null;
      pump();
    });
  }

  function run({ id, profileId, shopId, run: operation }) {
    if (typeof operation !== 'function') throw new Error('Queue item requires a run function.');
    const taskId = String(id || `read-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const task = new Promise((resolve, reject) => waiting.push({ id: taskId, profileId: String(profileId || ''), shopId: String(shopId || ''), run: operation, resolve, reject }));
    pump();
    return task;
  }

  function status() {
    return {
      active: active ? { ...active } : null,
      queuedCount: waiting.length,
      queued: waiting.map(({ id, profileId, shopId }) => ({ id, profileId, shopId }))
    };
  }

  return { run, status };
}
