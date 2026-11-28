'use strict';

/**
 * Electron main process: file I/O, dialogs and IPC bridge.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const { app, BrowserWindow, dialog, ipcMain, Menu, shell, nativeTheme } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

const logoCore = require('../src/core/logo');
const bootCore = require('../src/core/bootlogo');
const lkCore = require('../src/core/lk');
const { defaultSizeDB, LogoSize } = require('../src/core/sizes');
const { decodeToRGBA } = require('../src/core/pixel');
const { CloudService } = require('./cloud');

const APP_NAME = '亿方联芯助手';
const APP_SUBTITLE = '联发科芯片镜像修改专家';
const ROOT = path.join(__dirname, '..');
const ICON = path.join(ROOT, 'build', 'icon.png');

let win = null;
let logoState = null;
let bootState = null;
let lkState = null;
let cloudService = null;

function systemLabel() {
  if (process.platform === 'win32') {
    const match = /Windows\s+(\d+)/i.exec(os.version() || '');
    if (match) return `Windows ${match[1]}`;
    return `Windows ${os.release()}`;
  }
  if (process.platform === 'darwin') return `macOS ${os.release()}`;
  return `${os.type()} ${os.release()}`;
}

function windowTitle() {
  return `${APP_NAME} v${app.getVersion()} ${systemLabel()}`;
}

app.setName(APP_NAME);

function atomicWrite(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(temp, data);
  try {
    fs.renameSync(temp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(filePath);
    } catch {
      /* ignore */
    }
    fs.renameSync(temp, filePath);
  }
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function uniqueOutput(candidate) {
  if (!fs.existsSync(candidate)) return candidate;
  const parsed = path.parse(candidate);
  for (let i = 2; i < 1000; i++) {
    const next = path.join(parsed.dir, `${parsed.name}_${i}${parsed.ext}`);
    if (!fs.existsSync(next)) return next;
  }
  throw new Error('无法生成唯一的输出文件名');
}

function blockPayload(block, maxThumb = 72) {
  const meta = logoCore.blockMeta(block);
  if (block.kind === 'image') {
    try {
      const thumb = logoCore.blockThumbnail(block, maxThumb, maxThumb);
      if (thumb) {
        meta.thumb = { data: thumb.data, width: thumb.width, height: thumb.height };
      }
    } catch {
      /* thumbnail is best-effort */
    }
  }
  return meta;
}

function logoPayload(container) {
  const summary = logoCore.summarize(container);
  summary.blocks = container.blocks.map((block) => blockPayload(block));
  return summary;
}

function readLogoFile(filePath) {
  const data = fs.readFileSync(filePath);
  const container = logoCore.parseLogo(data, { path: filePath });
  logoState = container;
  return logoPayload(container);
}

function lkPayload() {
  if (!lkState) throw new Error('尚未打开 LK 镜像');
  const { image, report } = lkState;
  return {
    image: {
      path: image.path,
      fileName: path.basename(image.path),
      fileSize: image.fileSize,
      name: image.name,
      isContainer: image.isContainer,
      payloadSize: image.payload.length,
      payloadOffset: image.payloadOffset,
      extMagic: image.extMagic,
      sizeField: image.sizeField,
      sha256: image.sha256,
    },
    arch: report.arch,
    verdict: report.verdict,
    alreadyPatched: report.alreadyPatched,
    findings: report.findings.map((finding) => ({
      category: finding.category,
      categoryLabel: finding.categoryLabel,
      displayName: finding.displayName,
      arch: finding.arch,
      kind: finding.kind,
      offset: finding.offset,
      functionStart: finding.functionStart,
      beforeHex: finding.before.toString('hex'),
      afterHex: finding.after.toString('hex'),
      confidence: finding.confidence,
      evidence: finding.evidence,
      selected: finding.selected,
      alreadyPatched: Boolean(finding.alreadyPatched),
      vendor: finding.vendor || null,
    })),
    warnings: report.warnings.map((warning) => ({ offset: warning.offset, text: warning.text, length: warning.length })),
    guardParams: report.guardParams,
    notes: report.notes,
    siblings: image.path ? lkCore.findSiblingSlots(image.path).map((item) => path.basename(item)) : [],
    backupPath: lkState.backupPath || null,
    patchedPath: lkState.patchedPath || null,
  };
}

function openLkFile(filePath) {
  const data = fs.readFileSync(filePath);
  const image = lkCore.parseLkImage(data, filePath);
  const report = lkCore.scan(image);
  lkState = { image, report, backupPath: null, patchedPath: null, patchedData: null, verify: null };
  return lkPayload();
}

function ok(value) {
  return { ok: true, ...value };
}

function fail(error) {
  return {
    ok: false,
    error: {
      message: error && error.message ? error.message : String(error),
      code: (error && error.code) || 'ERROR',
    },
  };
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      return fail(error);
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    backgroundColor: '#f5f5f5',
    title: windowTitle(),
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });

  win.webContents.on('console-message', (...args) => {
    const event = args[0];
    if (event && typeof event === 'object' && 'message' in event) {
      console.log(`[renderer:${event.level ?? ''}] ${event.message}`);
    } else {
      console.log(`[renderer] ${args[2] ?? ''}`);
    }
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[renderer gone]', details);
  });

  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });

  const shotArg = process.argv.find((arg) => arg.startsWith('--screenshot='));
  if (shotArg) {
    const target = shotArg.slice('--screenshot='.length);
    const argValue = (name) => {
      const found = process.argv.find((arg) => arg.startsWith(`--${name}=`));
      return found ? found.slice(name.length + 3) : null;
    };
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          // Screenshot mode: keep transient snackbars/progress out of docs images.
          await win.webContents.executeJavaScript(`(() => { const style = document.createElement('style'); style.textContent = '#snackbar, #progress { display: none !important; }'; document.head.appendChild(style); })()`);
          const page = argValue('page');
          if (page) await win.webContents.executeJavaScript(`window.__inspireTest && window.__inspireTest.showPage(${JSON.stringify(page)})`);
          const themeArg = argValue('theme');
          if (themeArg) {
            await win.webContents.executeJavaScript(`(() => {
              const dark = document.body.classList.contains('dark');
              if ((${JSON.stringify(themeArg)} === 'dark') !== dark) document.querySelector('#themeToggle').click();
            })()`);
          }
          const logoPath = argValue('open-logo');
          const lkPath = argValue('open-lk');
          const bootPath = argValue('open-boot');
          if (logoPath) await win.webContents.executeJavaScript(`window.__inspireTest && window.__inspireTest.openLogoPath(${JSON.stringify(logoPath)})`);
          if (lkPath) await win.webContents.executeJavaScript(`window.__inspireTest && window.__inspireTest.openLkPath(${JSON.stringify(lkPath)})`);
          if (bootPath) await win.webContents.executeJavaScript(`window.__inspireTest && window.__inspireTest.openBootPath(${JSON.stringify(bootPath)})`);
          const selectBlock = argValue('select-block');
          if (selectBlock) await win.webContents.executeJavaScript(`window.__inspireTest && window.__inspireTest.selectBlock(${Number(selectBlock)})`);
          if (argValue('assign-size')) await win.webContents.executeJavaScript('void window.__inspireTest.assignSelectedSize()');
          if (argValue('apply-lk')) {
            const offsets = await win.webContents.executeJavaScript(`window.__inspireTest.state.lk ? window.__inspireTest.state.lk.findings.filter((f) => !f.alreadyPatched).map((f) => f.offset) : []`);
            const result = await win.webContents.executeJavaScript(`window.api.lk.apply(${JSON.stringify(offsets)}, { clearWarningText: ${argValue('clear-text') === '1' ? 'true' : 'false'} })`);
            fs.writeFileSync(path.join(ROOT, 'test', 'tmp', 'lk_apply_result.json'), JSON.stringify(result, null, 2));
            console.log('[apply-lk]', JSON.stringify(result));
            if (result && result.ok) {
              const verify = await win.webContents.executeJavaScript('window.api.lk.verify()');
              fs.writeFileSync(path.join(ROOT, 'test', 'tmp', 'lk_verify_result.json'), JSON.stringify(verify, null, 2));
              console.log('[verify-lk]', JSON.stringify(verify));
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 1600));
          await win.webContents.executeJavaScript(`document.querySelector('#snackbar') && document.querySelector('#snackbar').classList.add('hidden')`);
          const image = await win.webContents.capturePage();
          fs.writeFileSync(target, image.toPNG());
          console.log('[screenshot]', target);
        } catch (error) {
          console.error('[screenshot failed]', error);
        } finally {
          app.quit();
        }
      }, 900);
    });
  }
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'light';
  cloudService = new CloudService({
    app,
    systemLabel,
    screenshotMode: process.argv.some((arg) => arg.startsWith('--screenshot=')),
  });
  createWindow();
  cloudService.start();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (cloudService) cloudService.stop();
});

// ---------------------------------------------------------------------------
// App / shell
// ---------------------------------------------------------------------------

handle('app:info', () => ok({
  version: app.getVersion(),
  name: APP_NAME,
  subtitle: APP_SUBTITLE,
  systemVersion: systemLabel(),
  title: APP_NAME,
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  platform: process.platform,
  license: 'GPL-3.0-or-later',
  paths: { github: 'https://github.com/XiaoYangTech/InspireMTKTools', cnb: 'https://cnb.cool/InspireWorks/InspireMTKTools' },
}));

handle('app:open-external', (url) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('只允许打开 http/https 链接');
  return shell.openExternal(url);
});

// ---------------------------------------------------------------------------
// 亿方智云：匿名统计 / 公告 / 更新检查
// ---------------------------------------------------------------------------

function requireCloud() {
  if (!cloudService) throw new Error('云端服务尚未就绪');
  return cloudService;
}

handle('cloud:state', () => ok({telemetry: requireCloud().getTelemetry()}));

handle('cloud:popup', async () => ok({popup: await requireCloud().getPopup()}));

handle('cloud:check-update', async () => ok(await requireCloud().checkUpdate()));

handle('cloud:telemetry', (enabled) => {
  if (typeof enabled !== 'boolean') throw new Error('统计开关参数无效');
  return ok({telemetry: requireCloud().setTelemetry(enabled)});
});

handle('app:show-item', (target) => {
  if (typeof target !== 'string' || !fs.existsSync(target)) throw new Error('路径不存在');
  shell.showItemInFolder(target);
  return true;
});

// ---------------------------------------------------------------------------
// Logo container
// ---------------------------------------------------------------------------

handle('logo:open-dialog', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '打开 MTK Logo 镜像',
    properties: ['openFile'],
    filters: [
      { name: 'MTK Logo 镜像', extensions: ['bin', 'img'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return ok({ canceled: true });
  return ok({ data: readLogoFile(result.filePaths[0]) });
});

handle('logo:open-path', (filePath) => {
  if (typeof filePath !== 'string' || !fs.existsSync(filePath)) throw new Error('文件不存在');
  return ok({ data: readLogoFile(filePath) });
});

handle('logo:close', () => {
  logoState = null;
  return ok({});
});

handle('logo:block', (index) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const block = logoState.blocks[index];
  if (!block) throw new Error(`块索引越界：${index}`);
  const meta = logoCore.blockMeta(block);
  if (block.kind !== 'image') return ok({ meta, rgba: null });
  const rgba = logoCore.blockToRGBA(block);
  return ok({ meta, rgba, width: block.size.width, height: block.size.height });
});

handle('logo:replace', (index, rgba, options = {}) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const block = logoState.blocks[index];
  if (!block) throw new Error(`块索引越界：${index}`);
  const buffer = Buffer.from(rgba);
  let size = block.size;
  if (options.size) size = new LogoSize(Number(options.size.width), Number(options.size.height), Number(options.size.colorDepth));
  if (!size) throw new Error('该块尚未指定分辨率');
  logoCore.replaceBlock(logoState, index, buffer, size);
  return ok({ meta: blockPayload(block) });
});

handle('logo:assign-size', (index, width, height, colorDepth) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const size = new LogoSize(Number(width), Number(height), Number(colorDepth));
  logoCore.assignBlockSize(logoState, index, size);
  return ok({ meta: blockPayload(logoState.blocks[index]) });
});

handle('logo:candidates', (index) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const block = logoState.blocks[index];
  if (!block || !block.raw) return ok({ candidates: [] });
  const neighbors = logoState.blocks.filter((item) => item.kind === 'image' && item.size).map((item) => item.size);
  const db = defaultSizeDB();
  const aspects = neighbors.map((item) => item.aspect).sort((a, b) => a - b);
  const aspectHint = aspects.length ? aspects[Math.floor(aspects.length / 2)] : null;
  const candidates = db.candidates(block.raw.length, { aspectHint, neighbors }).map((candidate) => ({
    width: candidate.size.width,
    height: candidate.size.height,
    colorDepth: candidate.size.colorDepth,
    text: candidate.size.toString(),
    score: Math.round(candidate.score * 100) / 100,
    reason: candidate.reason,
  }));
  return ok({ length: block.raw.length, candidates });
});

handle('logo:preview-size', (index, width, height, colorDepth) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const block = logoState.blocks[index];
  if (!block || !block.raw) throw new Error('该块没有可预览的数据');
  const size = new LogoSize(Number(width), Number(height), Number(colorDepth));
  if (block.raw.length !== size.key) throw new Error(`尺寸 ${size} 需要 ${size.key} 字节，但该块为 ${block.raw.length} 字节`);
  return ok({ rgba: decodeToRGBA(block.raw, size), width: size.width, height: size.height });
});

handle('logo:save', async (options = {}) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const suggested = logoState.sourcePath
    ? path.join(path.dirname(logoState.sourcePath), `${path.parse(logoState.sourcePath).name}_new${path.extname(logoState.sourcePath) || '.img'}`)
    : path.join(app.getPath('documents'), 'logo_new.img');
  const save = await dialog.showSaveDialog(win, {
    title: '保存 MTK Logo 镜像',
    defaultPath: suggested,
    filters: [
      { name: 'MTK 镜像', extensions: ['img', 'bin'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (save.canceled || !save.filePath) return ok({ canceled: true });
  const padTo = options.padToOriginal ? logoState.fileSize : null;
  const padByte = Number(options.padByte ?? 0);
  const data = logoCore.serializeLogo(logoState, { padTo, padByte });
  atomicWrite(save.filePath, data);
  return ok({ path: save.filePath, size: data.length, sha256: sha256(data) });
});


handle('app:save-png', async (pngBytes, suggestedPath, title = '导出 PNG') => {
  const save = await dialog.showSaveDialog(win, {
    title,
    defaultPath: suggestedPath || path.join(app.getPath('pictures'), 'image.png'),
    filters: [{ name: 'PNG 图像', extensions: ['png'] }],
  });
  if (save.canceled || !save.filePath) return ok({ canceled: true });
  atomicWrite(save.filePath, Buffer.from(pngBytes));
  return ok({ path: save.filePath });
});

handle('logo:save-png', async (pngBytes, suggestedName) => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const save = await dialog.showSaveDialog(win, {
    title: '导出 PNG',
    defaultPath: path.join(logoState.sourcePath ? path.dirname(logoState.sourcePath) : app.getPath('pictures'), suggestedName || 'logo.png'),
    filters: [{ name: 'PNG 图像', extensions: ['png'] }],
  });
  if (save.canceled || !save.filePath) return ok({ canceled: true });
  atomicWrite(save.filePath, Buffer.from(pngBytes));
  return ok({ path: save.filePath });
});

handle('logo:sha', () => {
  if (!logoState) throw new Error('尚未打开 Logo 镜像');
  const data = logoCore.serializeLogo(logoState);
  return ok({ sha256: sha256(data), size: data.length });
});

// ---------------------------------------------------------------------------
// Legacy boot_logo (second screen)
// ---------------------------------------------------------------------------

handle('boot:open-dialog', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '打开 boot_logo（第二屏）',
    properties: ['openFile'],
    filters: [{ name: 'boot_logo / 任意二进制', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePaths.length) return ok({ canceled: true });
  const filePath = result.filePaths[0];
  const data = fs.readFileSync(filePath);
  const parsed = bootCore.readBootLogo(data);
  bootState = { data, rgba: parsed.rgba, size: parsed.size, path: filePath };
  return ok({
    data: {
      path: filePath,
      fileName: path.basename(filePath),
      width: parsed.size.width,
      height: parsed.size.height,
      length: data.length,
      sha256: sha256(data),
      rgba: parsed.rgba,
    },
  });
});

handle('boot:open-path', (filePath) => {
  if (typeof filePath !== 'string' || !fs.existsSync(filePath)) throw new Error('文件不存在');
  const data = fs.readFileSync(filePath);
  const parsed = bootCore.readBootLogo(data);
  bootState = { data, rgba: parsed.rgba, size: parsed.size, path: filePath };
  return ok({
    data: {
      path: filePath,
      fileName: path.basename(filePath),
      width: parsed.size.width,
      height: parsed.size.height,
      length: data.length,
      sha256: sha256(data),
      rgba: parsed.rgba,
    },
  });
});

handle('boot:create', (rgba, width, height) => {
  const buffer = Buffer.from(rgba);
  const data = bootCore.writeBootLogo(buffer, Number(width), Number(height));
  bootState = { data, rgba: buffer, size: new LogoSize(Number(width), Number(height), 2), path: null };
  return ok({
    width: Number(width),
    height: Number(height),
    length: data.length,
    rgba: buffer,
  });
});

handle('boot:save', async () => {
  if (!bootState) throw new Error('尚未创建或打开 boot_logo');
  const save = await dialog.showSaveDialog(win, {
    title: '保存 boot_logo',
    defaultPath: bootState.path || path.join(app.getPath('documents'), 'boot_logo'),
    filters: [{ name: 'boot_logo', extensions: ['bin', 'img'] }, { name: '所有文件', extensions: ['*'] }],
  });
  if (save.canceled || !save.filePath) return ok({ canceled: true });
  atomicWrite(save.filePath, bootState.data);
  return ok({ path: save.filePath, size: bootState.data.length, sha256: sha256(bootState.data) });
});

// ---------------------------------------------------------------------------
// LK bootloader
// ---------------------------------------------------------------------------

handle('lk:open-dialog', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: '打开 MTK LK 引导镜像',
    properties: ['openFile'],
    filters: [
      { name: 'LK 镜像', extensions: ['img', 'bin'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return ok({ canceled: true });
  return ok({ data: openLkFile(result.filePaths[0]) });
});

handle('lk:open-path', (filePath) => {
  if (typeof filePath !== 'string' || !fs.existsSync(filePath)) throw new Error('文件不存在');
  return ok({ data: openLkFile(filePath) });
});

handle('lk:close', () => {
  lkState = null;
  return ok({});
});

handle('lk:rescan', () => {
  if (!lkState) throw new Error('尚未打开 LK 镜像');
  return ok({ data: openLkFile(lkState.image.path) });
});

handle('lk:apply', (selectedOffsets, options = {}) => {
  if (!lkState) throw new Error('尚未打开 LK 镜像');
  const { image, report } = lkState;
  if (!Array.isArray(selectedOffsets)) throw new Error('无效的选择');
  const selection = new Set(selectedOffsets.map(Number));
  for (const finding of report.findings) {
    if (finding.alreadyPatched) finding.selected = false;
    else finding.selected = selection.has(finding.offset);
  }
  const count = report.findings.filter((item) => item.selected).length;
  if (!count) throw new Error('没有选中任何补丁');
  if (!image.path) throw new Error('当前 LK 镜像没有文件路径，无法备份/写入');

  const backup = lkCore.saveBackup(image);
  const applied = lkCore.applyPatches(image, report, { clearWarningText: Boolean(options.clearWarningText) });
  if (!applied.changes.length) {
    return ok({ noChanges: true, backupPath: backup, message: '所有选中补丁已是目标状态，未写入文件' });
  }
  const verification = lkCore.verifyPatch(image, applied.data, report);
  if (!verification.patchOk) {
    throw new Error(`补丁校验失败，已拒绝写入：${JSON.stringify({ unexpected: verification.unexpectedChanges, guard: verification.guardCountsSame, header: verification.headerSame })}`);
  }
  const output = uniqueOutput(lkCore.patchedPath(image.path));
  atomicWrite(output, applied.data);
  lkState.patchedPath = output;
  lkState.patchedData = applied.data;
  lkState.verify = verification;
  lkState.backupPath = backup;
  return ok({
    outputPath: output,
    backupPath: backup,
    changes: applied.changes,
    verify: verification,
    size: applied.data.length,
    sha256: verification.sha256After,
  });
});

handle('lk:verify', () => {
  if (!lkState) throw new Error('尚未打开 LK 镜像');
  if (!lkState.patchedData) throw new Error('尚未生成补丁文件，请先应用补丁');
  const verification = lkCore.verifyPatch(lkState.image, lkState.patchedData, lkState.report);
  lkState.verify = verification;
  return ok({ verify: verification, outputPath: lkState.patchedPath });
});

handle('lk:restore', () => {
  if (!lkState) throw new Error('尚未打开 LK 镜像');
  const { image } = lkState;
  const backup = lkState.backupPath || lkCore.backupPath(image.path);
  if (!fs.existsSync(backup)) throw new Error(`找不到备份文件：${backup}`);
  const safety = uniqueOutput(path.join(path.dirname(image.path), `${path.parse(image.path).name}_before_restore${path.parse(image.path).ext}`));
  atomicWrite(safety, image.data);
  const data = fs.readFileSync(backup);
  atomicWrite(image.path, data);
  const reopened = openLkFile(image.path);
  lkState.patchedPath = null;
  lkState.patchedData = null;
  lkState.verify = null;
  lkState.backupPath = backup;
  return ok({ data: reopened, restoredFrom: backup, safetyCopy: safety });
});

handle('lk:payload', () => {
  if (!lkState) throw new Error('尚未打开 LK 镜像');
  return ok({ data: lkPayload() });
});
