import { createHash } from 'node:crypto';
import { orderLabelDriveIdempotencyKey } from './order-label-policy.mjs';

const safeError = error => String(error?.message || error || 'Upload failed').replace(/[\r\n\t]/g, ' ').slice(0, 240);
const driveViewUrl = fileId => `https://drive.google.com/file/d/${encodeURIComponent(String(fileId))}/view`;

export function labelDriveIdempotencyKey(labelId) {
  return `shopflow-label-${createHash('sha256').update(String(labelId || '')).digest('hex').slice(0, 32)}`;
}

export class LabelUploadRecoveryError extends Error {
  constructor(message, { code = 'DRIVE_UPLOAD_RECOVERY_PENDING', status = 503, fileId = '' } = {}) {
    super(message);
    this.name = 'LabelUploadRecoveryError';
    this.code = code;
    this.status = status;
    this.driveFileId = fileId;
    this.retryable = true;
  }
}

/**
 * Coordinates Drive writes with a durable local intent. Drive file metadata uses
 * the stable key so retries can discover an upload whose response was lost.
 */
export function createLabelUploadCoordinator({ uploadLabel, applyInternal, persist, clock = () => new Date().toISOString() }) {
  const inFlight = new Map();

  async function perform({ label, bytes, mimeType, folderId }) {
    if (!label?.id) throw new Error('Label record is required.');
    if (label.driveStatus === 'uploaded' && label.driveFileId && label.driveUrl) {
      return { id: label.driveFileId, name: label.filename, url: label.driveUrl, mimeType, duplicate: true };
    }

    const orderIds = Array.isArray(label.orderIds) ? label.orderIds : [];
    const stableOrderKey = label.orderId && label.shopId && orderIds.length <= 1
      ? orderLabelDriveIdempotencyKey({ shopId: label.shopId, orderId: label.orderId })
      : '';
    const idempotencyKey = label.driveUploadKey || stableOrderKey || labelDriveIdempotencyKey(label.id);
    label.driveUploadKey = idempotencyKey;
    label.driveUpload ||= { state: 'pending', idempotencyKey };
    label.driveUpload.idempotencyKey = idempotencyKey;

    let uploaded;
    if (label.driveFileId) {
      uploaded = {
        id: String(label.driveFileId),
        name: String(label.filename || ''),
        url: String(label.driveUrl || driveViewUrl(label.driveFileId)),
        mimeType: String(mimeType || '')
      };
    } else {
      label.driveStatus = 'uploading';
      label.driveUpload.state = 'uploading';
      label.driveUpload.startedAt ||= clock();
      label.driveUpload.lastError = '';
      await persist();
      try {
        uploaded = await uploadLabel({ name: label.filename, bytes, mimeType, folderId, idempotencyKey });
      } catch (error) {
        label.driveStatus = 'pending';
        label.driveUpload.state = 'uncertain';
        label.driveUpload.lastError = safeError(error);
        label.driveUpload.lastAttemptAt = clock();
        try { await persist(); } catch {}
        throw error;
      }
    }

    if (!uploaded?.id) {
      label.driveStatus = 'pending';
      label.driveUpload.state = 'uncertain';
      label.driveUpload.lastError = 'Drive did not return a file ID.';
      await persist();
      throw new LabelUploadRecoveryError('Drive did not return a file ID; the stable key will be checked before retry.');
    }

    uploaded = {
      ...uploaded,
      id: String(uploaded.id),
      name: String(uploaded.name || label.filename || ''),
      url: String(uploaded.url || driveViewUrl(uploaded.id)),
      mimeType: String(uploaded.mimeType || mimeType || '')
    };
    label.driveFileId = uploaded.id;
    label.driveUrl = uploaded.url;
    label.driveFolderId = String(folderId || label.driveFolderId || '');
    label.driveStatus = 'recovery_pending';
    label.driveUploadedAt ||= clock();
    label.driveUpload.state = 'recovery_pending';
    label.driveUpload.lastError = '';
    label.driveUpload.fileId = label.driveFileId;
    label.driveUpload.url = label.driveUrl;
    label.driveUpload.completedAt ||= label.driveUploadedAt;
    try {
      // Persist the Drive ID and URL before touching orders, the demo store, or final status.
      await persist();
    } catch {
      throw new LabelUploadRecoveryError('Drive file ' + label.driveFileId + ' exists, but ShopFlow could not durably save its ID and URL. Preview again to recover it by the stable Drive key.', { fileId: label.driveFileId });
    }

    try {
      await applyInternal({ label, uploaded });
      label.driveStatus = 'uploaded';
      label.driveUpload.state = 'uploaded';
      label.driveUpload.lastError = '';
      label.driveUpload.recoveredAt = clock();
      await persist();
      return uploaded;
    } catch (error) {
      label.driveStatus = 'recovery_pending';
      label.driveUpload.state = 'recovery_pending';
      label.driveUpload.lastError = safeError(error);
      label.driveUpload.lastAttemptAt = clock();
      try { await persist(); } catch {}
      throw new LabelUploadRecoveryError('Drive file ' + (label.driveFileId || uploaded.id) + ' exists, but internal reconciliation is incomplete. Retry recovery to reuse the existing file ID.', { fileId: label.driveFileId || uploaded.id });
    }
  }
  async function upload(args) {
    const key = String(args?.label?.id || '');
    if (!key) throw new Error('Label record is required.');
    if (inFlight.has(key)) return inFlight.get(key);
    const task = perform(args).finally(() => inFlight.delete(key));
    inFlight.set(key, task);
    return task;
  }

  return { upload };
}
