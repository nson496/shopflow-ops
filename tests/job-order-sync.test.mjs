import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobCoordinator } from '../integrations/job-coordinator.mjs';

const successResult = () => ({
  ok: true,
  status: 'completed',
  profile: { id: 'profile-1' },
  shop: { id: 'shop-1' },
  preview: { paginationComplete: true, orderCount: 2, lineItemCount: 3, pagesRead: 1 },
  sheetSync: { status: 'written', written: 3, duplicates: 1 }
});

async function setup({ closeProfile = async () => {} } = {}) {
  const state = {
    adsPower: {
      mode: 'adspower_api', platformLiveEnabled: false,
      profiles: [{ id: 'profile-1', name: 'Test Profile', shopId: 'shop-1', platform: 'TikTok Shop', region: 'US' }],
      jobs: []
    }
  };
  const coordinator = createJobCoordinator({
    getState: () => state,
    persist: async () => {},
    profileAdapter: { openProfile: async () => ({ opened: true, alreadyActive: false }), closeProfile }
  });
  const started = await coordinator.start({ profileIds: ['profile-1'], type: 'order_check', targetSuccesses: 1, targetRows: 0 });
  return { state, coordinator, job: started.jobs[0] };
}

test('order sync job completes only after full read and confirmed Sheet write, then closes the job-owned profile', async () => {
  let closed = 0;
  let runs = 0;
  const { coordinator, job } = await setup({ closeProfile: async () => { closed += 1; } });
  const outcome = await coordinator.runOrderSync(job.id, {
    profileId: 'profile-1', shopId: 'shop-1',
    run: async () => { runs += 1; return successResult(); }
  });

  assert.equal(runs, 1);
  assert.equal(outcome.completed, true);
  assert.equal(outcome.job.status, 'completed');
  assert.equal(outcome.job.orderSync.orderCount, 2);
  assert.equal(outcome.job.orderSync.lineItemCount, 3);
  assert.equal(outcome.job.orderSync.sheetWritten, 3);
  assert.equal(outcome.job.orderSync.sheetDuplicates, 1);
  assert.equal(outcome.job.records.length, 1);
  assert.equal(outcome.job.records[0].outcome, 'success');
  assert.equal(closed, 1);
});

test('partial Sheet result leaves the job waiting and does not claim completion or retry', async () => {
  let runs = 0;
  let closed = 0;
  const { coordinator, job } = await setup({ closeProfile: async () => { closed += 1; } });
  const outcome = await coordinator.runOrderSync(job.id, {
    profileId: 'profile-1', shopId: 'shop-1',
    run: async () => {
      runs += 1;
      return { ...successResult(), status: 'partial', sheetSync: { status: 'error', code: 'ORDER_SHEET_WRITE_OUTCOME_UNKNOWN', written: 0, message: 'Cần đối chiếu Sheet.' } };
    }
  });

  assert.equal(runs, 1);
  assert.equal(outcome.completed, false);
  assert.equal(outcome.job.status, 'waiting_staff');
  assert.equal(outcome.job.orderSync, undefined);
  assert.equal(outcome.job.orderSyncAttempt.status, 'not_completed');
  assert.match(outcome.job.error, /đối chiếu Sheet/);
  assert.equal(closed, 0);
});

test('a second request cannot race an in-flight job order sync', async () => {
  const { coordinator, job } = await setup();
  let release;
  let started;
  const startSignal = new Promise(resolve => { started = resolve; });
  const blockedRun = new Promise(resolve => { release = resolve; });
  const first = coordinator.runOrderSync(job.id, {
    profileId: 'profile-1', shopId: 'shop-1',
    run: async () => { started(); await blockedRun; return successResult(); }
  });
  await startSignal;
  await assert.rejects(
    coordinator.runOrderSync(job.id, { profileId: 'profile-1', shopId: 'shop-1', run: async () => successResult() }),
    /đang đọc Seller Center/
  );
  release();
  const outcome = await first;
  assert.equal(outcome.completed, true);
  assert.equal(job.status, 'completed');
});

test('a stop requested during read finishes as stopped after the current sync result', async () => {
  const { coordinator, job } = await setup();
  let release;
  let started;
  const startSignal = new Promise(resolve => { started = resolve; });
  const blockedRun = new Promise(resolve => { release = resolve; });
  const running = coordinator.runOrderSync(job.id, {
    profileId: 'profile-1', shopId: 'shop-1',
    run: async () => { started(); await blockedRun; return successResult(); }
  });
  await startSignal;
  const stopping = await coordinator.stop(job.id);
  assert.equal(stopping.status, 'syncing');
  assert.equal(stopping.runStopRequested, true);
  release();
  const outcome = await running;
  assert.equal(outcome.completed, true);
  assert.equal(outcome.job.status, 'stopped');
});
