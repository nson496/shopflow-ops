import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const UPDATE_FILES = ['.env.example', '.gitignore', 'README.md', 'package-lock.json', 'package.json', 'integrations', 'public', 'server.mjs'];
const WORKSPACE_BACKUP_FILES = ['.env', 'data/state.json', 'data/app-config.json', 'data/secrets.json',
  'data/google-token.enc', 'data/google-token.json', 'data/order-sheet-write-journal.json'];
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

function parseVersion(value) {
  const match = String(value || '').trim().match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  return match ? match.slice(1).map(Number) : null;
}

export function isNewerVersion(candidate, current) {
  const next = parseVersion(candidate);
  const installed = parseVersion(current);
  if (!next || !installed) return false;
  for (let index = 0; index < 3; index++) {
    if (next[index] !== installed[index]) return next[index] > installed[index];
  }
  return false;
}

function psLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function compatibleRuntime(current, remote, lock) {
  if (remote.name !== current.name || remote.type !== current.type) return false;
  if (JSON.stringify(remote.dependencies || {}) !== JSON.stringify(current.dependencies || {})) return false;
  if (JSON.stringify(remote.optionalDependencies || {}) !== JSON.stringify(current.optionalDependencies || {})) return false;
  if (JSON.stringify(remote.engines || {}) !== JSON.stringify(current.engines || {})) return false;
  const lockRoot = lock?.packages?.[''];
  return Boolean(lockRoot && lockRoot.name === remote.name && lockRoot.version === remote.version &&
    JSON.stringify(lockRoot.dependencies || {}) === JSON.stringify(remote.dependencies || {}));
}

async function expandArchive(archivePath, destination) {
  if (process.platform !== 'win32') throw new Error('Cập nhật tại chỗ hiện cần PowerShell có sẵn trên Windows.');
  const command = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${psLiteral(archivePath)}, ${psLiteral(destination)})`;
  await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      cwd: path.dirname(archivePath), windowsHide: true, stdio: 'ignore'
    });
    child.once('error', () => reject(new Error('Không mở được công cụ giải nén có sẵn của Windows.')));
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Không giải nén được gói cập nhật.')));
  });
}

export function createAppUpdater({ root, owner, repo, branch = 'main', fetchImpl = globalThis.fetch }) {
  const projectRoot = path.resolve(root);
  const repositoryUrl = `https://github.com/${owner}/${repo}`;
  const manifestUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/package.json`;
  const archiveUrl = `https://github.com/${owner}/${repo}/archive/refs/heads/${branch}.zip`;
  const readLocalPackage = async () => JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));

  async function fetchLatestPackage() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetchImpl(manifestUrl, {
        headers: { accept: 'application/json', 'user-agent': 'ShopFlow-Ops-Updater' },
        cache: 'no-store', signal: controller.signal
      });
      if (!response.ok) throw new Error(`GitHub trả về HTTP ${response.status}.`);
      const remote = await response.json();
      if (!remote || typeof remote !== 'object' || remote.name !== 'shopflow-ops' || !parseVersion(remote.version)) {
        throw new Error('package.json trên GitHub không đúng định dạng ShopFlow.');
      }
      return remote;
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('GitHub phản hồi quá thời gian.');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function check() {
    const local = await readLocalPackage();
    try {
      const remote = await fetchLatestPackage();
      return {
        ok: true, repositoryUrl, currentVersion: local.version, latestVersion: remote.version,
        updateAvailable: isNewerVersion(remote.version, local.version),
        message: isNewerVersion(remote.version, local.version) ? 'Có bản mới.' : 'ShopFlow đang ở phiên bản mới nhất.'
      };
    } catch {
      return {
        ok: false, repositoryUrl, currentVersion: local.version, latestVersion: '', updateAvailable: false,
        message: 'Chưa kiểm tra được GitHub. Kiểm tra mạng hoặc trạng thái repo công khai rồi thử lại.'
      };
    }
  }

  async function apply() {
    const status = await check();
    if (!status.ok) throw new Error(status.message);
    if (!status.updateAvailable) return { updated: false, message: status.message, currentVersion: status.currentVersion };

    const currentPackage = await readLocalPackage();
    const temporaryRoot = await mkdtemp(path.join(projectRoot, 'data', 'shopflow-update-'));
    const archivePath = path.join(temporaryRoot, 'source.zip');
    const extractPath = path.join(temporaryRoot, 'extracted');
    const backupPath = path.join(projectRoot, 'data', 'update-backups', `${currentPackage.version}-${Date.now()}-${randomBytes(3).toString('hex')}`);
    const changed = [];
    let keepBackup = false;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      let response;
      try {
        response = await fetchImpl(archiveUrl, {
          headers: { accept: 'application/zip', 'user-agent': 'ShopFlow-Ops-Updater' },
          redirect: 'follow', cache: 'no-store', signal: controller.signal
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response?.ok || new URL(response.url).hostname !== 'codeload.github.com') throw new Error('Không tải được mã nguồn từ GitHub.');
      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > MAX_ARCHIVE_BYTES) throw new Error('Gói cập nhật vượt quá giới hạn dung lượng.');
      const archive = Buffer.from(await response.arrayBuffer());
      if (!archive.length || archive.length > MAX_ARCHIVE_BYTES) throw new Error('Gói cập nhật rỗng hoặc vượt quá giới hạn dung lượng.');
      await writeFile(archivePath, archive, { flag: 'wx' });
      await mkdir(extractPath, { recursive: true });
      await expandArchive(archivePath, extractPath);

      const extracted = await readdir(extractPath, { withFileTypes: true });
      const roots = extracted.filter(entry => entry.isDirectory());
      if (roots.length !== 1 || extracted.some(entry => !entry.isDirectory())) throw new Error('Cấu trúc gói GitHub không hợp lệ.');
      const sourceRoot = path.join(extractPath, roots[0].name);
      const remotePackage = JSON.parse(await readFile(path.join(sourceRoot, 'package.json'), 'utf8'));
      const remoteLock = JSON.parse(await readFile(path.join(sourceRoot, 'package-lock.json'), 'utf8'));
      if (remotePackage.version !== status.latestVersion) throw new Error('Repo vừa đổi phiên bản. Hãy kiểm tra cập nhật lại.');
      if (!compatibleRuntime(currentPackage, remotePackage, remoteLock)) {
        throw new Error('Bản mới đổi dependency hoặc yêu cầu Node; cần cập nhật thủ công để tránh làm hỏng cài đặt hiện tại.');
      }
      for (const entry of UPDATE_FILES) {
        const source = path.join(sourceRoot, entry);
        const target = path.join(projectRoot, entry);
        const [sourceInfo, targetInfo] = await Promise.all([stat(source).catch(() => null), stat(target).catch(() => null)]);
        if (!sourceInfo || (entry === 'public' || entry === 'integrations' ? !sourceInfo.isDirectory() : !sourceInfo.isFile())) {
          throw new Error(`Gói cập nhật thiếu tệp ${entry}.`);
        }
        if (targetInfo && (entry === 'public' || entry === 'integrations' ? !targetInfo.isDirectory() : !targetInfo.isFile())) {
          throw new Error(`Kiểu tệp cài đặt không khớp: ${entry}.`);
        }
      }

      await mkdir(backupPath, { recursive: true });
      for (const entry of WORKSPACE_BACKUP_FILES) {
        const source = path.join(projectRoot, entry);
        const snapshot = path.join(backupPath, 'workspace', entry);
        const original = await stat(source).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (!original?.isFile()) continue;
        await mkdir(path.dirname(snapshot), {recursive:true});
        await cp(source, snapshot, {force:false, errorOnExist:true});
      }
      // From this point on the backup may be needed even if code rollback fails.
      keepBackup = true;
      for (const entry of UPDATE_FILES) {
        const source = path.join(sourceRoot, entry);
        const target = path.join(projectRoot, entry);
        const backup = path.join(backupPath, entry);
        const targetInfo = await stat(target).catch(() => null);
        if (targetInfo) await cp(target, backup, { recursive: true, force: false, errorOnExist: true });
        await rm(target, { recursive: true, force: true });
        try {
          await rename(source, target);
          changed.push({ target, backup, existed: Boolean(targetInfo) });
        } catch (error) {
          if (targetInfo) await cp(backup, target, { recursive: true, force: false, errorOnExist: true }).catch(() => {});
          throw error;
        }
      }
      return {
        updated: true, restartRequired: true, currentVersion: remotePackage.version,
        previousVersion: currentPackage.version, backupPath,
        message: `Đã cập nhật ShopFlow lên ${remotePackage.version}. Server sẽ tự khởi động lại.`
      };
    } catch (error) {
      for (const item of changed.reverse()) {
        await rm(item.target, { recursive: true, force: true }).catch(() => {});
        if (item.existed) await cp(item.backup, item.target, { recursive: true, force: false, errorOnExist: true }).catch(() => {});
      }
      throw error;
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true }).catch(() => {});
      if (!keepBackup) await rm(backupPath, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { check, apply, repositoryUrl };
}
