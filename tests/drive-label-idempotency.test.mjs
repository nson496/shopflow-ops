import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDriveLabelFiles } from '../integrations/drive-label-idempotency.mjs';

test('Drive recovery returns ID, URL, and parents when the key is in the selected folder', () => {
  const targetFolder = 'folder-target';
  const sameLabel = { id: 'drive-label', name: 'ORDER.pdf', webViewLink: 'https://drive.google.com/file/d/drive-label/view', parents: [targetFolder], appProperties: { shopflowLabelKey: 'label-key' } };
  const unrelated = { id: 'drive-other', name: 'ORDER.pdf', parents: [targetFolder], appProperties: { shopflowLabelKey: 'another-key' } };
  const recovered = classifyDriveLabelFiles({ idempotencyKey: 'label-key', folderId: targetFolder, name: 'ORDER.pdf', keyedFiles: [sameLabel], sameNameFiles: [sameLabel, unrelated] });
  assert.equal(recovered.status, 'recovered');
  assert.equal(recovered.existingFile.id, 'drive-label');
  assert.equal(recovered.existingFile.url, 'https://drive.google.com/file/d/drive-label/view');
  assert.deepEqual(recovered.existingFile.parents, [targetFolder]);
  assert.deepEqual(recovered.nameCollisions.map(file => file.id), ['drive-other']);
});

test('Drive recovery blocks the same key in another folder and preserves its parent metadata', () => {
  const elsewhere = { id: 'drive-label-other-folder', name: 'ORDER.pdf', parents: ['folder-other'], appProperties: { shopflowLabelKey: 'label-key' } };
  const sameNameElsewhere = { id: 'drive-name-collision', name: 'ORDER.pdf', parents: ['folder-target'], appProperties: { shopflowLabelKey: 'another-key' } };
  const result = classifyDriveLabelFiles({ idempotencyKey: 'label-key', folderId: 'folder-target', name: 'ORDER.pdf', keyedFiles: [elsewhere], sameNameFiles: [sameNameElsewhere] });
  assert.equal(result.status, 'wrong_folder');
  assert.equal(result.existingFile.id, 'drive-label-other-folder');
  assert.deepEqual(result.existingFile.parents, ['folder-other']);
  assert.deepEqual(result.nameCollisions.map(file => file.id), ['drive-name-collision']);
});

test('Drive treats a same-name file with a different key as a folder collision', () => {
  const unrelated = { id: 'drive-other', name: 'ORDER.pdf', parents: ['folder-target'], appProperties: { shopflowLabelKey: 'another-key' } };
  const result = classifyDriveLabelFiles({ idempotencyKey: 'label-key', folderId: 'folder-target', name: 'ORDER.pdf', sameNameFiles: [unrelated] });
  assert.equal(result.status, 'name_collision');
  assert.equal(result.nameCollisions[0].id, 'drive-other');
  assert.deepEqual(result.nameCollisions[0].parents, ['folder-target']);
});

test('Drive requires review when the same key is duplicated across folders', () => {
  const match = { id: 'drive-label', name: 'ORDER.pdf', parents: ['folder-target'], appProperties: { shopflowLabelKey: 'label-key' } };
  const result = classifyDriveLabelFiles({ idempotencyKey: 'label-key', folderId: 'folder-target', name: 'ORDER.pdf', keyedFiles: [match, { ...match, id: 'drive-label-copy', parents: ['folder-other'] }] });
  assert.equal(result.status, 'ambiguous');
  assert.deepEqual(result.matches.map(file => file.parents[0]), ['folder-target', 'folder-other']);
});
