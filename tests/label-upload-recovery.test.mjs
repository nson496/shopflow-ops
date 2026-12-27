import test from 'node:test';
import assert from 'node:assert/strict';
import { createLabelUploadCoordinator, labelDriveIdempotencyKey } from '../integrations/label-upload-recovery.mjs';

test('Drive success is recorded before internal updates and retry reuses the returned file ID', async () => {
  const label = { id: 'SC-LABEL-1', filename: 'ORDER-1.pdf', orderKeys: ['row-1'], source: 'seller-center-demo' };
  let uploadCalls = 0;
  let applyCalls = 0;
  const snapshots = [];
  const coordinator = createLabelUploadCoordinator({
    uploadLabel: async ({ idempotencyKey }) => { uploadCalls++; assert.equal(idempotencyKey, labelDriveIdempotencyKey(label.id)); return { id: 'drive-123', url: 'https://drive.google.com/file/d/drive-123/view' }; },
    applyInternal: async ({ label: current, uploaded }) => { applyCalls++; assert.equal(current.driveFileId, uploaded.id); if (applyCalls === 1) throw new Error('simulator write interrupted'); },
    persist: async () => { snapshots.push({ driveStatus: label.driveStatus, fileId: label.driveFileId, state: label.driveUpload?.state }); }
  });

  await assert.rejects(coordinator.upload({ label, bytes: Buffer.from('pdf'), mimeType: 'application/pdf', folderId: 'folder-1' }), error => error.driveFileId === 'drive-123');
  assert.equal(label.driveStatus, 'recovery_pending');
  assert.equal(label.driveFileId, 'drive-123');
  assert.equal(snapshots.some(snapshot => snapshot.fileId === 'drive-123' && snapshot.state === 'recovery_pending'), true);

  const result = await coordinator.upload({ label, bytes: undefined, mimeType: 'application/pdf', folderId: 'folder-1' });
  assert.equal(result.id, 'drive-123');
  assert.equal(label.driveStatus, 'uploaded');
  assert.equal(uploadCalls, 1);
  assert.equal(applyCalls, 2);
});

test('a failed durable intent prevents Drive upload from starting', async () => {
  const label = { id: 'SC-LABEL-2', filename: 'ORDER-2.pdf' };
  let uploadCalls = 0;
  const coordinator = createLabelUploadCoordinator({
    uploadLabel: async () => { uploadCalls++; return { id: 'should-not-exist' }; },
    applyInternal: async () => {},
    persist: async () => { throw new Error('disk unavailable'); }
  });

  await assert.rejects(coordinator.upload({ label, bytes: Buffer.from('pdf'), mimeType: 'application/pdf' }), /disk unavailable/);
  assert.equal(uploadCalls, 0);
});

test('same Label upload requests are serialized in one process', async () => {
  const label = { id: 'SC-LABEL-3', filename: 'ORDER-3.pdf' };
  let uploadCalls = 0;
  let releaseUpload;
  const coordinator = createLabelUploadCoordinator({
    uploadLabel: async () => { uploadCalls++; await new Promise(resolve => { releaseUpload = resolve; }); return { id: 'drive-3', url: 'https://drive.google.com/file/d/drive-3/view' }; },
    applyInternal: async () => {},
    persist: async () => {}
  });
  const first = coordinator.upload({ label, bytes: Buffer.from('pdf') });
  const second = coordinator.upload({ label, bytes: Buffer.from('pdf') });
  await new Promise(resolve => setImmediate(resolve));
  releaseUpload();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(uploadCalls, 1);
  assert.equal(a.id, b.id);
});

test('a new export of the same Order ID uses the same Drive idempotency key', async () => {
  const label = { id: 'new-local-label-id', shopId: 'shop-a', orderId: '001234', filename: '001234.pdf' };
  let receivedKey = '';
  const coordinator = createLabelUploadCoordinator({
    uploadLabel: async ({ idempotencyKey }) => { receivedKey = idempotencyKey; return { id: 'drive-order-123' }; },
    applyInternal: async () => {},
    persist: async () => {}
  });
  await coordinator.upload({ label, bytes: Buffer.from('pdf'), mimeType: 'application/pdf', folderId: 'folder-a' });
  assert.match(receivedKey, /^shopflow-order-label-[a-f0-9]{32}$/);
});

test('a successful Drive upload with a failed local ID/URL save is recovered by the same key after restart', async () => {
  const driveFiles = new Map();
  const initial = { id: 'SC-LABEL-4', filename: 'ORDER-4.pdf', orderKeys: ['order-4'] };
  let durableLabel;
  let persistCalls = 0;
  let createCalls = 0;
  const first = createLabelUploadCoordinator({
    uploadLabel: async ({ idempotencyKey }) => {
      const existing = driveFiles.get(idempotencyKey);
      if (existing) return { ...existing, duplicate: true, recovered: true };
      createCalls++;
      const file = { id: 'drive-recovered-4', url: 'https://drive.google.com/file/d/drive-recovered-4/view' };
      driveFiles.set(idempotencyKey, file);
      return file;
    },
    applyInternal: async () => {},
    persist: async () => {
      persistCalls++;
      if (persistCalls === 2) throw new Error('local state unavailable after Drive success');
      durableLabel = structuredClone(initial);
    }
  });

  await assert.rejects(first.upload({ label: initial, bytes: Buffer.from('pdf'), mimeType: 'application/pdf' }), error => error.driveFileId === 'drive-recovered-4');
  assert.equal(driveFiles.size, 1);
  assert.equal(initial.driveFileId, 'drive-recovered-4');
  assert.equal(initial.driveUrl, 'https://drive.google.com/file/d/drive-recovered-4/view');

  const restartedLabel = durableLabel;
  let restored;
  const restarted = createLabelUploadCoordinator({
    uploadLabel: async ({ idempotencyKey }) => {
      const existing = driveFiles.get(idempotencyKey);
      if (existing) return { ...existing, duplicate: true, recovered: true };
      createCalls++;
      throw new Error('a second upload must not be created');
    },
    applyInternal: async ({ uploaded }) => { restored = uploaded; },
    persist: async () => {}
  });
  const result = await restarted.upload({ label: restartedLabel, bytes: undefined, mimeType: 'application/pdf' });
  assert.equal(result.id, 'drive-recovered-4');
  assert.equal(restored.url, 'https://drive.google.com/file/d/drive-recovered-4/view');
  assert.equal(restartedLabel.driveStatus, 'uploaded');
  assert.equal(createCalls, 1);
});

test('a failed final state save never leaves the label marked uploaded', async () => {
  const label = { id: 'SC-LABEL-5', filename: 'ORDER-5.pdf' };
  let saves = 0;
  const coordinator = createLabelUploadCoordinator({
    uploadLabel: async () => ({ id: 'drive-5' }),
    applyInternal: async () => {},
    persist: async () => {
      saves++;
      if (saves === 3) throw new Error('final uploaded state write failed');
    }
  });
  await assert.rejects(coordinator.upload({ label, bytes: Buffer.from('pdf') }), error => error.driveFileId === 'drive-5');
  assert.equal(label.driveFileId, 'drive-5');
  assert.equal(label.driveUrl, 'https://drive.google.com/file/d/drive-5/view');
  assert.equal(label.driveStatus, 'recovery_pending');
});
