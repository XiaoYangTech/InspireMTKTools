'use strict';

/**
 * 亿方智云客户端接口（应用 slug: mtk）.
 *
 * - 匿名在线统计：机器码 / 磁盘锚点 + 随机设备标识、电脑名与系统描述，不含文件内容或账号信息。
 * - 全服弹窗公告：popup 接口。
 * - 更新检查：app_info 为主，GitHub Releases 作为网络/后台未更新时的兜底。
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile } = require('node:child_process');

const API_BASE = 'https://api.yfyw.top/apps/mtk/api.php';
const GITHUB_LATEST = 'https://api.github.com/repos/XiaoYangTech/InspireMTKTools/releases/latest';
const GITHUB_RELEASE_PAGE = 'https://github.com/XiaoYangTech/InspireMTKTools/releases/tag';
const PING_INTERVAL_MS = 8 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const GITHUB_TIMEOUT_MS = 6000;
const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;
const LINUX_HWID_CACHE_PATHS = [
  '/var/lib/yfyw/hwid-raw',
  '/var/lib/yfyw/inspiremtktools/hwid-raw',
  '/var/lib/top.yfyw.inspiremtktools/hwid-raw',
];
const LEGACY_DEVICE_KEY_FILES = ['device.key', 'legacy-device-key'];

// yfyw-hwid-v2 / yfyw-disk-v1 的占位值：去掉分隔符后的大写形式。
const GARBAGE = new Set([
  'NONE',
  'NULL',
  'TOBEFILLEDBYOEM',
  'DEFAULTSTRING',
  'SYSTEMSERIALNUMBER',
  'NOTSPECIFIED',
  'INVALID',
  '03000200040005000006000700080009',
  '00020003000405000006000700080009',
]);

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function cleanIdentifier(value) {
  const text = String(value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!text || /^0+$/.test(text) || /^F{8,}$/.test(text)) return '';
  return GARBAGE.has(text) ? '' : text;
}

function uuidFromRawOrder(hex32) {
  const bytes = String(hex32 || '').match(/../g) || [];
  if (bytes.length !== 16) return '';
  const reverse = (part) => part.reverse().join('');
  return reverse(bytes.slice(0, 4)) + reverse(bytes.slice(4, 6)) + reverse(bytes.slice(6, 8)) + bytes.slice(8).join('');
}

function identifiersFromParts({uuid = '', board = '', bios = '', diskSerial = ''} = {}) {
  const parts = [cleanIdentifier(uuid), cleanIdentifier(board), cleanIdentifier(bios)];
  const machineCode = parts.some(Boolean) ? sha256(`yfyw-hwid-v2:${parts.join('|')}`) : '';
  const disk = cleanIdentifier(diskSerial);
  return {
    machineCode,
    diskCode: disk ? sha256(`yfyw-disk-v1:${disk}`) : '',
  };
}

function execFileText(command, args = [], timeout = 5000) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => resolve(error ? '' : String(stdout || '')),
    );
  });
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function readLinuxHwidCache(paths = LINUX_HWID_CACHE_PATHS) {
  for (const filePath of paths) {
    const lines = readText(filePath).split(/\r?\n/);
    if (lines.some((line) => line.trim())) {
      return {
        uuid: lines[0] || '',
        board: lines[1] || '',
        bios: lines[2] || '',
      };
    }
  }
  return {uuid: '', board: '', bios: ''};
}

function findLegacyDeviceKey(app) {
  if (!app || typeof app.getPath !== 'function') return '';
  const dir = app.getPath('userData');
  for (const name of LEGACY_DEVICE_KEY_FILES) {
    const value = readText(path.join(dir, name)).trim();
    if (DEVICE_KEY_PATTERN.test(value)) return value;
  }
  return '';
}

async function linuxDiskSerial(parent) {
  const disk = String(parent || '').replace(/[^0-9A-Za-z._-]/g, '');
  if (!disk) return '';
  let serial = readText(`/sys/block/${disk}/device/serial`) || readText(`/sys/block/${disk}/serial`);
  if (serial.trim()) return serial;
  serial = await execFileText('lsblk', ['-no', 'SERIAL', `/dev/${disk}`]);
  if (serial.trim()) return serial;
  const info = await execFileText('udevadm', ['info', '--query=property', `--name=/dev/${disk}`]);
  const match = info.match(/^ID_SERIAL_SHORT=(.+)$/m);
  if (match) return match[1].trim();
  try {
    for (const name of fs.readdirSync('/dev/disk/by-id')) {
      if (name.startsWith('wwn-') || name.startsWith('md-')) continue;
      const target = fs.readlinkSync(path.join('/dev/disk/by-id', name));
      if (path.basename(target) === disk) {
        const suffix = name.match(/_([^_]+)$/);
        if (suffix) return suffix[1];
      }
    }
  } catch {
    /* no by-id entries */
  }
  return '';
}

async function collectIdentifiers(platform = process.platform) {
  try {
    if (platform === 'win32') {
      const script = [
        '$ErrorActionPreference = "SilentlyContinue";',
        '$p = Get-CimInstance Win32_ComputerSystemProduct;',
        '$b = Get-CimInstance Win32_BaseBoard;',
        '$bio = Get-CimInstance Win32_BIOS;',
        '$d = "";',
        'try { $d = (Get-Partition -DriveLetter C | Get-Disk).SerialNumber } catch {}',
        'Write-Output $p.UUID; Write-Output $b.SerialNumber; Write-Output $bio.SerialNumber; Write-Output $d',
      ].join(' ');
      const output = await execFileText('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], 15000);
      const lines = output.split(/\r?\n/).map((line) => line.trim());
      return identifiersFromParts({
        uuid: lines[0] || '',
        board: lines[1] || '',
        bios: lines[2] || '',
        diskSerial: lines[3] || '',
      });
    }

    if (platform === 'darwin') {
      const ioreg = await execFileText('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
      const uuid = (ioreg.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/) || [])[1] || '';
      const plist = await execFileText('diskutil', ['info', '-plist', '/']);
      const diskSerial = (plist.match(/<key>MediaUUID<\/key>\s*<string>([^<]+)<\/string>/) || [])[1] || '';
      return identifiersFromParts({uuid, diskSerial});
    }

    const cache = readLinuxHwidCache();
    const uuidRaw = cache.uuid || readText('/sys/class/dmi/id/product_uuid');
    const board = cache.board || readText('/sys/class/dmi/id/board_serial');
    const bios = cache.bios || readText('/sys/class/dmi/id/product_serial');
    let diskSerial = '';
    const source = (await execFileText('findmnt', ['-no', 'SOURCE', '/'])).trim();
    if (source.startsWith('/dev/')) {
      const parent = (await execFileText('lsblk', ['-no', 'PKNAME', source])).trim();
      if (parent) diskSerial = await linuxDiskSerial(parent);
    }
    return identifiersFromParts({
      uuid: uuidFromRawOrder(cleanIdentifier(uuidRaw)),
      board,
      bios,
      diskSerial,
    });
  } catch {
    return {machineCode: '', diskCode: ''};
  }
}

function makeDeviceKey() {
  return `mtk_${crypto.randomBytes(16).toString('hex')}`;
}

function isNewer(latest, current) {
  const a = String(latest || '').replace(/^v/i, '').split('.').map((part) => Number.parseInt(part, 10));
  const b = String(current || '').replace(/^v/i, '').split('.').map((part) => Number.parseInt(part, 10));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = Number.isFinite(a[i]) ? a[i] : 0;
    const bv = Number.isFinite(b[i]) ? b[i] : 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

function normalizeVersion(version) {
  const value = String(version || '').trim().replace(/^v/i, '');
  return value ? `v${value}` : '';
}

function compareVersions(a, b) {
  if (isNewer(a, b)) return 1;
  if (isNewer(b, a)) return -1;
  return 0;
}

function normalizeCloudInfo(info, currentVersion) {
  if (!info || typeof info !== 'object') return null;
  const latest = normalizeVersion(info.latest_version);
  if (!latest) return null;
  const page = String(info.latest_download_url || '').trim() || `${GITHUB_RELEASE_PAGE}/${latest}`;
  return {
    latestVersion: latest,
    pageUrl: page,
    releaseDate: info.latest_release_date || null,
    changelog: String(info.latest_changelog || ''),
    source: 'cloud',
    hasUpdate: isNewer(latest, currentVersion),
  };
}

function normalizeGithubRelease(release, currentVersion) {
  if (!release || typeof release !== 'object' || !release.tag_name) return null;
  const latest = normalizeVersion(release.tag_name);
  if (!latest) return null;
  return {
    latestVersion: latest,
    pageUrl: String(release.html_url || '').trim() || `${GITHUB_RELEASE_PAGE}/${latest}`,
    releaseDate: release.published_at ? String(release.published_at).slice(0, 10) : null,
    changelog: String(release.body || ''),
    source: 'github',
    hasUpdate: isNewer(latest, currentVersion),
  };
}

function chooseUpdate(candidates, currentVersion) {
  const valid = candidates.filter(Boolean);
  if (!valid.length) {
    return { available: false, hasUpdate: false, currentVersion, latestVersion: null };
  }
  let best = valid[0];
  for (const candidate of valid.slice(1)) {
    if (compareVersions(candidate.latestVersion, best.latestVersion) > 0) best = candidate;
  }
  return {
    ...best,
    available: true,
    currentVersion,
    hasUpdate: isNewer(best.latestVersion, currentVersion),
  };
}

class CloudService {
  constructor({
    app,
    systemLabel,
    screenshotMode = false,
    baseUrl = API_BASE,
    githubLatestUrl = GITHUB_LATEST,
    fetchImpl = globalThis.fetch,
  }) {
    this.app = app;
    this.systemLabel = systemLabel;
    this.screenshotMode = Boolean(screenshotMode);
    this.baseUrl = baseUrl;
    this.githubLatestUrl = githubLatestUrl;
    this.fetch = fetchImpl;
    this.timer = null;
    this.identifierPromise = null;
    this.statePath = path.join(app.getPath('userData'), 'cloud.json');
    this.state = this.readState();
    this.writeState();
  }

  readState() {
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
    } catch {
      saved = {};
    }
    const savedKey = DEVICE_KEY_PATTERN.test(String(saved.deviceKey || '')) ? String(saved.deviceKey) : '';
    const legacyKey = findLegacyDeviceKey(this.app);
    const deviceKey = savedKey || legacyKey || makeDeviceKey();
    const previousDeviceKey = DEVICE_KEY_PATTERN.test(String(saved.previousDeviceKey || ''))
      ? String(saved.previousDeviceKey)
      : legacyKey && legacyKey !== deviceKey
        ? legacyKey
        : '';
    return {
      deviceKey,
      previousDeviceKey,
      telemetry: saved.telemetry !== false,
    };
  }

  writeState() {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(this.state), { encoding: 'utf8', mode: 0o600 });
      try {
        fs.renameSync(temp, this.statePath);
      } catch {
        try {
          fs.unlinkSync(this.statePath);
        } catch {
          /* ignore */
        }
        fs.renameSync(temp, this.statePath);
      }
    } catch {
      /* 云端功能不可用时不阻塞应用 */
    }
  }

  getTelemetry() {
    return this.state.telemetry;
  }

  setTelemetry(enabled) {
    this.state.telemetry = Boolean(enabled);
    this.writeState();
    if (this.state.telemetry) {
      this.start();
    } else {
      this.stop();
    }
    return this.state.telemetry;
  }

  start() {
    if (this.screenshotMode || !this.state.telemetry || this.timer) return;
    void this.ping();
    this.timer = setInterval(() => void this.ping(), PING_INTERVAL_MS);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async request(urlOrRoute, { method = 'GET', body = null, timeout = REQUEST_TIMEOUT_MS, headers = {}, raw = false } = {}) {
    if (typeof this.fetch !== 'function') throw new Error('网络模块不可用');
    const url = /^https?:\/\//i.test(urlOrRoute)
      ? urlOrRoute
      : `${this.baseUrl}?route=${encodeURIComponent(urlOrRoute)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await this.fetch(url, {
        method,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      let payload = null;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
      if (!response.ok || !payload || (!raw && payload.ok !== true)) {
        const message = payload && payload.error && payload.error.message ? payload.error.message : `HTTP ${response.status}`;
        throw new Error(message);
      }
      return raw ? payload : payload.data;
    } finally {
      clearTimeout(timer);
    }
  }

  getIdentifiers() {
    if (!this.identifierPromise) {
      this.identifierPromise = collectIdentifiers().catch(() => ({machineCode: '', diskCode: ''}));
    }
    return this.identifierPromise;
  }

  getDeviceName() {
    const hostname = String(os.hostname() || process.env.COMPUTERNAME || process.env.HOSTNAME || '').trim();
    return (hostname || '未知设备').slice(0, 80);
  }

  async ping() {
    if (this.screenshotMode || !this.state.telemetry) return null;
    try {
      const identifiers = await this.getIdentifiers();
      const previous = this.state.previousDeviceKey && this.state.previousDeviceKey !== this.state.deviceKey
        ? this.state.previousDeviceKey
        : '';
      const body = {
        device_key: this.state.deviceKey,
        os: String(this.systemLabel ? this.systemLabel() : `${process.platform} ${process.arch}`).slice(0, 80),
        device_name: this.getDeviceName(),
        app_version: normalizeVersion(this.app.getVersion()),
        ...(previous ? {previous_device_key: previous} : {}),
        ...(identifiers.machineCode ? {machine_code: identifiers.machineCode} : {}),
        ...(identifiers.diskCode ? {disk_code: identifiers.diskCode} : {}),
      };
      const result = await this.request('client_ping', {method: 'POST', body});
      if (previous) {
        this.state.previousDeviceKey = '';
        this.writeState();
      }
      return result;
    } catch {
      return null;
    }
  }

  async getPopup() {
    if (this.screenshotMode) return null;
    try {
      const data = await this.request('popup');
      const list = Array.isArray(data) ? data : data ? [data] : [];
      const item = list[0];
      if (!item) return null;
      const title = String(item.title || '').trim();
      const content = String(item.content || '').trim();
      // 没有实际公告内容时绝不弹空窗。
      if (!title && !content) return null;
      return {
        id: String(item.id ?? ''),
        title: title || '全服公告',
        kind: item.kind === 'url' ? 'url' : 'text',
        content,
        updatedAt: item.updated_at || item.created_at || null,
      };
    } catch {
      return null;
    }
  }

  async getCloudInfo() {
    try {
      const info = await this.request('app_info');
      return normalizeCloudInfo(info, this.app.getVersion());
    } catch {
      return null;
    }
  }

  async getGithubLatest() {
    try {
      const release = await this.request(this.githubLatestUrl, {
        timeout: GITHUB_TIMEOUT_MS,
        raw: true,
        headers: {
          'User-Agent': 'InspireMTKTools-Desktop',
          Accept: 'application/vnd.github+json',
        },
      });
      return normalizeGithubRelease(release, this.app.getVersion());
    } catch {
      return null;
    }
  }

  async checkUpdate() {
    if (this.screenshotMode) {
      return { available: false, hasUpdate: false, currentVersion: this.app.getVersion(), latestVersion: null };
    }
    const [cloud, github] = await Promise.allSettled([this.getCloudInfo(), this.getGithubLatest()]);
    return chooseUpdate(
      [cloud.status === 'fulfilled' ? cloud.value : null, github.status === 'fulfilled' ? github.value : null],
      this.app.getVersion(),
    );
  }
}

module.exports = {
  API_BASE,
  GITHUB_LATEST,
  PING_INTERVAL_MS,
  CloudService,
  makeDeviceKey,
  cleanIdentifier,
  uuidFromRawOrder,
  identifiersFromParts,
  collectIdentifiers,
  readLinuxHwidCache,
  findLegacyDeviceKey,
  linuxDiskSerial,
  isNewer,
  normalizeVersion,
  compareVersions,
  normalizeCloudInfo,
  normalizeGithubRelease,
  chooseUpdate,
};
