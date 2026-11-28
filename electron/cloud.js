'use strict';

/**
 * 亿方智云客户端接口（应用 slug: mtk）.
 *
 * - 匿名在线统计：随机设备标识 + 系统描述，不含文件内容或账号信息。
 * - 全服弹窗公告：popup 接口。
 * - 更新检查：app_info 为主，GitHub Releases 作为网络/后台未更新时的兜底。
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const API_BASE = 'https://api.yfyw.top/apps/mtk/api.php';
const GITHUB_LATEST = 'https://api.github.com/repos/XiaoYangTech/InspireMTKTools/releases/latest';
const GITHUB_RELEASE_PAGE = 'https://github.com/XiaoYangTech/InspireMTKTools/releases/tag';
const PING_INTERVAL_MS = 8 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const GITHUB_TIMEOUT_MS = 6000;
const DEVICE_KEY_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;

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
    const deviceKey = DEVICE_KEY_PATTERN.test(String(saved.deviceKey || '')) ? String(saved.deviceKey) : makeDeviceKey();
    return {
      deviceKey,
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

  async ping() {
    if (this.screenshotMode || !this.state.telemetry) return null;
    try {
      return await this.request('client_ping', {
        method: 'POST',
        body: {
          device_key: this.state.deviceKey,
          os: String(this.systemLabel ? this.systemLabel() : `${process.platform} ${process.arch}`).slice(0, 80),
          device_name: '亿方联芯助手桌面端',
        },
      });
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
  isNewer,
  normalizeVersion,
  compareVersions,
  normalizeCloudInfo,
  normalizeGithubRelease,
  chooseUpdate,
};
