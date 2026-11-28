'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CloudService,
  makeDeviceKey,
  isNewer,
  normalizeVersion,
  normalizeCloudInfo,
  normalizeGithubRelease,
  chooseUpdate,
} = require('../electron/cloud');

function response(data, {status = 200, ok = true} = {}) {
  return {
    status,
    ok,
    text: async () => JSON.stringify(data),
  };
}

test('version comparison handles v prefix and missing segments', () => {
  assert.equal(isNewer('v1.1.0', '1.0.0'), true);
  assert.equal(isNewer('1.0.0', 'v1.0.0'), false);
  assert.equal(isNewer('1.0.1', '1.0'), true);
  assert.equal(isNewer('1.9.9', '1.10.0'), false);
  assert.equal(normalizeVersion('1.2.3'), 'v1.2.3');
  assert.equal(normalizeVersion('v1.2.3'), 'v1.2.3');
});

test('device key uses the mtk slug and the API-safe alphabet', () => {
  const key = makeDeviceKey();
  assert.match(key, /^mtk_[0-9a-f]{32}$/);
  assert.match(key, /^[A-Za-z0-9_-]{16,100}$/);
});

test('cloud info and GitHub release normalize to the same update shape', () => {
  const cloud = normalizeCloudInfo(
    {
      latest_version: 'v1.1.0',
      latest_download_url: 'https://example.test/releases/v1.1.0',
      latest_release_date: '2026-11-28',
      latest_changelog: '云更新',
    },
    '1.0.0',
  );
  assert.equal(cloud.latestVersion, 'v1.1.0');
  assert.equal(cloud.hasUpdate, true);
  assert.equal(cloud.source, 'cloud');

  const github = normalizeGithubRelease(
    {tag_name: 'v1.2.0', html_url: 'https://example.test/gh/v1.2.0', body: 'GitHub 更新'},
    '1.1.0',
  );
  assert.equal(github.latestVersion, 'v1.2.0');
  assert.equal(github.source, 'github');
  assert.equal(github.hasUpdate, true);
});

test('chooseUpdate picks the highest version and preserves optional fields', () => {
  const current = '1.0.0';
  const cloud = normalizeCloudInfo({latest_version: 'v1.1.0', latest_changelog: 'cloud'}, current);
  const github = normalizeGithubRelease({tag_name: 'v1.2.0', body: 'github'}, current);
  const chosen = chooseUpdate([cloud, github], current);
  assert.equal(chosen.available, true);
  assert.equal(chosen.latestVersion, 'v1.2.0');
  assert.equal(chosen.source, 'github');
  assert.equal(chosen.hasUpdate, true);
});

test('empty or blank popup records never produce an announcement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspire-popup-'));
  try {
    let payload = [];
    const service = new CloudService({
      app: {getPath: () => dir, getVersion: () => '1.1.0'},
      systemLabel: () => 'Windows 11',
      fetchImpl: async () => response({ok: true, data: payload}),
    });
    assert.equal(await service.getPopup(), null);
    payload = [{id: 3, title: '', content: ''}];
    assert.equal(await service.getPopup(), null);
    payload = [{id: 4, title: '公告', content: '正文'}];
    assert.equal((await service.getPopup()).id, '4');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('checkUpdate queries cloud and GitHub, caches the device key, and exposes popup data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspire-cloud-'));
  const app = {
    getPath: () => dir,
    getVersion: () => '1.0.0',
  };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('route=popup')) {
      return response({ok: true, data: [{id: 7, title: '全服公告', kind: 'text', content: '测试公告'}]});
    }
    if (url.includes('api.yfyw.top')) {
      return response({
        ok: true,
        data: {
          latest_version: 'v1.1.0',
          latest_download_url: 'https://example.test/cloud/v1.1.0',
          latest_changelog: '云端更新',
        },
      });
    }
    if (url.includes('api.github.com')) {
      return response({
        tag_name: 'v1.2.0',
        html_url: 'https://example.test/github/v1.2.0',
        body: 'GitHub 更新',
        published_at: '2026-11-28T00:00:00Z',
      });
    }
    throw new Error(`unexpected URL: ${url}`);
  };

  try {
    const service = new CloudService({app, systemLabel: () => 'Windows 11', fetchImpl});
    const update = await service.checkUpdate();
    assert.equal(update.latestVersion, 'v1.2.0');
    assert.equal(update.source, 'github');
    assert.equal(update.hasUpdate, true);
    assert.ok(calls.some((url) => url.includes('route=app_info')));
    assert.ok(calls.some((url) => url.includes('api.github.com')));

    const popup = await service.getPopup();
    assert.equal(popup.id, '7');
    assert.equal(popup.title, '全服公告');

    const state = JSON.parse(fs.readFileSync(path.join(dir, 'cloud.json'), 'utf8'));
    assert.match(state.deviceKey, /^mtk_[0-9a-f]{32}$/);
    assert.equal(state.telemetry, true);

    service.setTelemetry(false);
    assert.equal(service.getTelemetry(), false);
    const disabled = JSON.parse(fs.readFileSync(path.join(dir, 'cloud.json'), 'utf8'));
    assert.equal(disabled.telemetry, false);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
