/** In-memory FIFO queue for browser reads. Nothing is persisted. */
export function createSequentialTaskQueue() {
  const waiting = [];
  let active = null;

  function pump() {
    if (active || !waiting.length) return;
    const item = waiting.shift();
    const current = { id: item.id, profileId: item.profileId, shopId: item.shopId, stage: 'queued', startedAt: new Date().toISOString() };
    active = current;
    const release = () => {
      item.signal?.removeEventListener('abort', abort);
      if (active !== current) return;
      active = null;
      pump();
    };
    const abort = () => {
      item.reject(item.signal.reason);
      release();
    };
    item.signal?.removeEventListener('abort', item.removeWaiting);
    item.signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      item.signal?.throwIfAborted();
      return item.run(stage => {
        if (active === current) current.stage = String(stage || '').slice(0, 80);
      });
    }).then(item.resolve, item.reject).finally(release);
  }

  function run({ id, profileId, shopId, signal, run: operation }) {
    if (typeof operation !== 'function') throw new Error('Queue item requires a run function.');
    const taskId = String(id || `read-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    // Cancellable callers must stop their I/O or check the signal before further effects.
    const task = new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const item = { id: taskId, profileId: String(profileId || ''), shopId: String(shopId || ''), run: operation, resolve, reject, signal };
      item.removeWaiting = () => {
        waiting.splice(waiting.indexOf(item), 1);
        reject(signal.reason);
      };
      waiting.push(item);
      signal?.addEventListener('abort', item.removeWaiting, { once: true });
    });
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
