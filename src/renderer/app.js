'use strict';

/**
 * Renderer UI for 亿方联芯助手.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  page: 'logo',
  info: null,
  logo: null,
  selectedBlock: -1,
  blockMeta: null,
  selectToken: 0,
  lk: null,
  lkSelected: new Set(),
  boot: null,
  theme: localStorage.getItem('inspire-theme') || 'light',
  telemetry: true,
};

const MAX_FILE_NOTE = '只处理本地文件；不会上传任何文件内容。';
const POPUP_SEEN_KEY = 'inspire-popup-seen';
const SKIP_UPDATE_KEY = 'inspire-skip-update';

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtBytes(value) {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 2 : 1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function hex(value, width = 4) {
  if (value === null || value === undefined) return '—';
  return `0x${Number(value).toString(16).toUpperCase().padStart(width, '0')}`;
}

function shortSha(value) {
  return value ? `${value.slice(0, 12)}…${value.slice(-8)}` : '—';
}

function countBy(list, fn) {
  const map = new Map();
  for (const item of list) {
    const key = fn(item);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

function unwrap(result) {
  if (!result || result.ok !== true) {
    const error = result && result.error ? result.error : {};
    const err = new Error(error.message || '操作失败');
    err.code = error.code || 'ERROR';
    throw err;
  }
  return result;
}

let snackTimer = null;
function snackbar(message, { actionLabel = null, onAction = null, timeout = 4200 } = {}) {
  const box = $('#snackbar');
  $('#snackbarText').textContent = message;
  const action = $('#snackbarAction');
  action.classList.toggle('hidden', !actionLabel);
  action.textContent = actionLabel || '';
  action.onclick = () => {
    box.classList.add('hidden');
    if (onAction) onAction();
  };
  box.classList.remove('hidden');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => box.classList.add('hidden'), timeout);
}

let progressDepth = 0;
function beginProgress() {
  progressDepth++;
  $('#progress').classList.remove('hidden');
}
function endProgress() {
  progressDepth = Math.max(0, progressDepth - 1);
  if (!progressDepth) $('#progress').classList.add('hidden');
}
async function withProgress(task) {
  beginProgress();
  try {
    return await task();
  } finally {
    endProgress();
  }
}

async function guard(task) {
  try {
    await task();
  } catch (error) {
    console.error(error);
    snackbar(error && error.message ? error.message : String(error), { timeout: 7000 });
  }
}

function toClamped(bytes) {
  return new Uint8ClampedArray(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
}

function drawRGBA(canvas, bytes, width, height) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  ctx.putImageData(new ImageData(toClamped(bytes), width, height), 0, 0);
  fitCanvas(canvas);
}

function fitCanvas(canvas) {
  const stage = canvas.parentElement;
  if (!stage || !canvas.width || !canvas.height) return;
  const availW = Math.max(40, stage.clientWidth - 40);
  const availH = Math.max(40, stage.clientHeight - 40);
  let scale = Math.min(availW / canvas.width, availH / canvas.height);
  scale = Math.min(scale, 6);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  canvas.style.width = `${Math.max(1, Math.floor(canvas.width * scale))}px`;
  canvas.style.height = `${Math.max(1, Math.floor(canvas.height * scale))}px`;
  canvas.style.imageRendering = scale >= 2.5 ? 'pixelated' : 'auto';
}

function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('导出 PNG 失败'));
        return;
      }
      blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
    }, 'image/png');
  });
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('无法解码该图片（支持 PNG/JPEG/WebP/BMP）'));
    };
    image.src = url;
  });
}

function renderImageFit(image, width, height, fit) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, width, height);
  if (fit === 'stretch') {
    ctx.drawImage(image, 0, 0, width, height);
  } else {
    const scale = fit === 'cover' ? Math.max(width / image.width, height / image.height) : Math.min(width / image.width, height / image.height);
    const drawW = Math.max(1, Math.round(image.width * scale));
    const drawH = Math.max(1, Math.round(image.height * scale));
    ctx.drawImage(image, Math.round((width - drawW) / 2), Math.round((height - drawH) / 2), drawW, drawH);
  }
  return ctx.getImageData(0, 0, width, height);
}

function infoStrip(container, items) {
  container.innerHTML = items
    .map((item) => {
      const classes = ['v'];
      if (item.mono) classes.push('mono');
      if (item.small) classes.push('small');
      const value = item.html || esc(item.value);
      return `<div class="info-item"><span class="k">${esc(item.k)}</span><span class="${classes.join(' ')}"${item.title ? ` title="${esc(item.title)}"` : ''}>${value}</span></div>`;
    })
    .join('');
}

function checkRow(ok, label) {
  return `<div class="check-row"><span class="material-icons ${ok ? 'check-ok' : 'check-fail'}">${ok ? 'check_circle' : 'cancel'}</span><span>${esc(label)}</span></div>`;
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function showDialog({ title, body = '', actions = [], wide = false, onMount = null }) {
  const scrim = document.createElement('div');
  scrim.className = 'dialog-scrim';
  scrim.innerHTML = `
    <div class="dialog ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="dialog-title">${esc(title)}</div>
      <div class="dialog-body">${body}</div>
      <div class="dialog-actions"></div>
    </div>`;
  const root = $('#dialogRoot');
  root.appendChild(scrim);
  const actionBox = $('.dialog-actions', scrim);

  return new Promise((resolve) => {
    let closed = false;
    const finish = (value) => {
      if (closed) return;
      closed = true;
      scrim.remove();
      resolve(value);
    };
    scrim.__close = finish;

    for (const action of actions) {
      const button = document.createElement('button');
      button.className = `md-button ${action.kind || 'text'}${action.danger ? ' danger' : ''}`;
      button.innerHTML = action.icon ? `<span class="material-icons">${action.icon}</span>${esc(action.label)}` : esc(action.label);
      button.addEventListener('click', async () => {
        if (button.disabled) return;
        button.disabled = true;
        try {
          if (action.onClick) {
            const result = await action.onClick({ close: finish, button });
            if (result === false) {
              button.disabled = false;
              return;
            }
            finish(result === undefined ? null : result);
          } else {
            finish(action.value === undefined ? null : action.value);
          }
        } catch (error) {
          button.disabled = false;
          snackbar(error.message, { timeout: 6000 });
        }
      });
      actionBox.appendChild(button);
    }

    scrim.addEventListener('click', (event) => {
      if (event.target === scrim) finish(null);
    });

    if (onMount) {
      try {
        onMount(scrim, finish);
      } catch (error) {
        snackbar(error.message);
      }
    }
  });
}

async function confirmDialog({ title, message, details = '', okLabel = '确定', danger = false }) {
  const value = await showDialog({
    title,
    body: `<p>${message}</p>${details ? `<div class="code-block">${esc(details)}</div>` : ''}`,
    actions: [
      { label: '取消', kind: 'text', value: false },
      { label: okLabel, kind: danger ? 'raised danger' : 'raised', value: true },
    ],
  });
  return value === true;
}

function showResult(title, body, { wide = true, actions = [] } = {}) {
  return showDialog({
    title,
    body,
    wide,
    actions: actions.length ? actions : [{ label: '关闭', kind: 'raised', value: null }],
  });
}

function installRipple() {
  document.addEventListener('pointerdown', (event) => {
    const target = event.target.closest('.md-button, .icon-button, .nav-item, .text-button');
    if (!target || target.disabled || target.id === 'themeToggle') return;
    const rect = target.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
    target.appendChild(ripple);
    setTimeout(() => ripple.remove(), 600);
  });
}

// ---------------------------------------------------------------------------
// Navigation / theme
// ---------------------------------------------------------------------------

function showPage(name) {
  state.page = name;
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === name));
  $$('.page').forEach((page) => page.classList.toggle('active', page.id === `page-${name}`));
  $('#content').scrollTop = 0;
  requestAnimationFrame(() => {
    fitCanvas($('#previewCanvas'));
    fitCanvas($('#bootCanvas'));
  });
}

function applyTheme(theme) {
  state.theme = theme;
  document.body.classList.toggle('dark', theme === 'dark');
  const icon = $('#themeToggle .material-icons');
  if (icon) icon.textContent = theme === 'dark' ? 'light_mode' : 'dark_mode';
  localStorage.setItem('inspire-theme', theme);
}

function toggleTheme(event) {
  const next = state.theme === 'dark' ? 'light' : 'dark';
  const button = $('#themeToggle');
  const rect = button.getBoundingClientRect();
  // Always originate at the icon itself. A synthetic/keyboard click reports
  // 0,0, which would make the reveal appear to start from the top-left.
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (typeof document.startViewTransition !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    applyTheme(next);
    return;
  }
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  document.documentElement.style.setProperty('--vt-x', `${x}px`);
  document.documentElement.style.setProperty('--vt-y', `${y}px`);
  document.documentElement.style.setProperty('--vt-r', `${radius}px`);
  try {
    document.startViewTransition(() => applyTheme(next));
  } catch {
    applyTheme(next);
  }
}

// ---------------------------------------------------------------------------
// Logo page
// ---------------------------------------------------------------------------

function blockSubtitle(meta) {
  if (meta.kind === 'image') {
    const depth = meta.colorDepth === 4 ? 'BGRA8888' : 'RGB565';
    return `${depth} · 压缩 ${fmtBytes(meta.compressedLen)} · 原始 ${fmtBytes(meta.rawLen)}`;
  }
  if (meta.rawContainer) return `raw payload · ${fmtBytes(meta.rawLen)}`;
  if (meta.rawLen !== null && meta.rawLen !== undefined) return `二进制块 · 解压 ${fmtBytes(meta.rawLen)}`;
  return '无法解压的二进制块';
}

function renderLogo() {
  const data = state.logo;
  const empty = !data;
  $('#logoEmpty').classList.toggle('hidden', !empty);
  $('#logoWorkspace').classList.toggle('hidden', empty);
  $('#logoSaveBtn').disabled = empty;
  if (!data) return;

  const images = data.blocks.filter((block) => block.kind === 'image').length;
  infoStrip($('#logoInfo'), [
    { k: '文件', value: data.fileName || '（未命名）', title: data.path || '' },
    { k: '标签', value: data.tag || '—', mono: true },
    { k: '块', value: `${data.count} 块 · ${images} 图像` },
    { k: '大小', value: fmtBytes(data.fileSize) },
    { k: '模式', value: data.mode === 'raw' ? 'raw 容器' : '块容器' },
    { k: 'SHA-256', value: shortSha(data.sha256), mono: true, title: data.sha256, small: true },
    ...(data.warnings && data.warnings.length ? [{ k: '提示', value: `${data.warnings.length} 条`, title: data.warnings.join('\n') }] : []),
  ]);

  $('#logoBlockCount').textContent = String(data.blocks.length);
  renderBlockList();

  if (state.selectedBlock < 0 || state.selectedBlock >= data.count) {
    const first = data.blocks.find((block) => block.kind === 'image');
    if (first) {
      void selectBlock(first.index);
    } else {
      showPreviewPlaceholder('没有可预览的图像块');
    }
  }
}

function renderBlockList() {
  const list = $('#blockList');
  list.innerHTML = '';
  if (!state.logo) return;
  for (const block of state.logo.blocks) {
    const item = document.createElement('div');
    item.className = 'block-item';
    item.dataset.index = block.index;
    if (block.index === state.selectedBlock) item.classList.add('active');
    if (block.pending) item.classList.add('pending');

    const thumb = document.createElement('div');
    thumb.className = 'block-thumb';
    if (block.thumb) {
      const canvas = document.createElement('canvas');
      canvas.width = block.thumb.width;
      canvas.height = block.thumb.height;
      const ctx = canvas.getContext('2d');
      ctx.putImageData(new ImageData(toClamped(block.thumb.data), block.thumb.width, block.thumb.height), 0, 0);
      thumb.appendChild(canvas);
    } else {
      thumb.innerHTML = `<span class="material-icons">${block.kind === 'image' ? 'broken_image' : 'insert_drive_file'}</span>`;
    }

    const main = document.createElement('div');
    main.className = 'block-main';
    const title = document.createElement('div');
    title.className = 'block-title-row';
    const index = document.createElement('span');
    index.className = 'block-index';
    index.textContent = `#${String(block.index).padStart(2, '0')}`;
    const size = document.createElement('span');
    size.className = 'block-size';
    size.textContent = block.kind === 'image' ? block.sizeText : block.pending ? '未知尺寸' : '二进制块';
    title.append(index, size);
    if (block.modified) {
      const badge = document.createElement('span');
      badge.className = 'block-badge mini-badge modified';
      badge.textContent = '已修改';
      title.appendChild(badge);
    } else if (block.pending) {
      const badge = document.createElement('span');
      badge.className = 'block-badge mini-badge';
      badge.textContent = block.autoSize ? '自动匹配' : '待设置';
      title.appendChild(badge);
    }
    const sub = document.createElement('div');
    sub.className = 'block-sub';
    sub.textContent = blockSubtitle(block);
    main.append(title, sub);
    item.append(thumb, main);
    item.addEventListener('click', () => void guard(() => selectBlock(block.index)));
    list.appendChild(item);
  }
}

function showPreviewPlaceholder(text) {
  $('#previewCanvas').classList.add('hidden');
  const placeholder = $('#previewPlaceholder');
  placeholder.classList.remove('hidden');
  placeholder.innerHTML = `<span class="material-icons">image</span><p>${esc(text)}</p>`;
}

async function selectBlock(index) {
  if (!state.logo) return;
  const token = ++state.selectToken;
  state.selectedBlock = index;
  $$('#blockList .block-item').forEach((item) => item.classList.toggle('active', Number(item.dataset.index) === index));
  const result = unwrap(await withProgress(() => window.api.logo.block(index)));
  if (token !== state.selectToken) return;
  state.blockMeta = result.meta;
  $('#previewTitle').textContent = `预览 · 第 ${index} 块`;
  $('#replaceBtn').disabled = result.meta.kind !== 'image';
  $('#exportPngBtn').disabled = result.meta.kind !== 'image';
  $('#assignBtn').disabled = !(result.meta.pending || result.meta.kind !== 'image');
  $('#previewPlaceholder').classList.add('hidden');
  const canvas = $('#previewCanvas');
  if (result.meta.kind === 'image' && result.rgba) {
    canvas.classList.remove('hidden');
    drawRGBA(canvas, result.rgba, result.width, result.height);
  } else {
    canvas.classList.add('hidden');
    const placeholder = $('#previewPlaceholder');
    placeholder.classList.remove('hidden');
    placeholder.innerHTML = `<span class="material-icons">${result.meta.pending ? 'aspect_ratio' : 'insert_drive_file'}</span><p>${
      result.meta.pending ? '该块尺寸未知；请点击“设置尺寸”确认分辨率' : '二进制块，不可作为图像预览'
    }</p>`;
  }
  renderPreviewMeta(result.meta);
}

function renderPreviewMeta(meta) {
  const box = $('#previewMeta');
  if (!meta) {
    box.innerHTML = '<span class="muted">尚未选择图像块</span>';
    return;
  }
  const items = [];
  if (meta.kind === 'image') {
    items.push(`<span class="meta-item"><span class="material-icons">straighten</span>${meta.width} × ${meta.height}</span>`);
    items.push(`<span class="meta-item"><span class="material-icons">colorize</span>${meta.colorDepth === 4 ? 'BGRA8888' : 'RGB565'}</span>`);
    items.push(`<span class="meta-item"><span class="material-icons">compress</span>${fmtBytes(meta.compressedLen)} / ${fmtBytes(meta.rawLen)}</span>`);
  } else {
    items.push(`<span class="meta-item"><span class="material-icons">insert_drive_file</span>${meta.pending ? '未知尺寸（待设置）' : '二进制块'}</span>`);
    if (meta.rawLen !== null) items.push(`<span class="meta-item">解压 ${fmtBytes(meta.rawLen)}</span>`);
  }
  if (meta.modified) items.push('<span class="chip warn">已修改，保存后生效</span>');
  if (meta.autoSize) items.push('<span class="chip warn">自动匹配，请确认尺寸</span>');
  else if (meta.sizeAmbiguous) items.push('<span class="chip" title="同长度存在多种布局">布局自动判别</span>');
  box.innerHTML = items.join('');
}

async function openLogoDialog() {
  const result = unwrap(await withProgress(() => window.api.logo.openDialog()));
  if (result.canceled) return;
  state.logo = result.data;
  state.selectedBlock = -1;
  state.blockMeta = null;
  renderLogo();
  snackbar(`已打开 ${result.data.fileName}（${result.data.count} 块）`);
}

async function openLogoPath(path) {
  const result = unwrap(await withProgress(() => window.api.logo.openPath(path)));
  state.logo = result.data;
  state.selectedBlock = -1;
  state.blockMeta = null;
  renderLogo();
  snackbar(`已打开 ${result.data.fileName}（${result.data.count} 块）`);
}

function replaceSelectedImage() {
  const meta = state.blockMeta;
  if (!meta || meta.kind !== 'image') {
    snackbar('请选择一个图像块');
    return;
  }
  const picker = $('#imagePicker');
  picker.value = '';
  picker.onchange = () => {
    const file = picker.files && picker.files[0];
    picker.value = '';
    if (!file) return;
    void guard(async () => {
      const image = await loadImageFromFile(file);
      const fit = $('#fitMode').value;
      const data = renderImageFit(image, meta.width, meta.height, fit);
      const result = unwrap(await withProgress(() => window.api.logo.replace(meta.index, data.data, { size: { width: meta.width, height: meta.height, colorDepth: meta.colorDepth } })));
      state.logo.blocks[meta.index] = result.meta;
      renderBlockList();
      state.blockMeta = result.meta;
      drawRGBA($('#previewCanvas'), data.data, meta.width, meta.height);
      $('#previewCanvas').classList.remove('hidden');
      $('#previewPlaceholder').classList.add('hidden');
      renderPreviewMeta(result.meta);
      snackbar(`已替换第 ${meta.index} 块，保存镜像后生效`);
    });
  };
  picker.click();
}

async function assignSelectedSize() {
  const meta = state.blockMeta;
  if (!meta || (meta.kind === 'image' && !meta.pending)) {
    snackbar('请选择尺寸未知的块');
    return;
  }
  const result = unwrap(await withProgress(() => window.api.logo.candidates(meta.index)));
  const candidates = result.candidates || [];
  const current = {
    width: meta.width || (candidates[0] ? candidates[0].width : 0),
    height: meta.height || (candidates[0] ? candidates[0].height : 0),
    colorDepth: meta.colorDepth || (candidates[0] ? candidates[0].colorDepth : 2),
  };
  const defaultIndex = Math.max(
    0,
    candidates.findIndex((candidate) => candidate.width === current.width && candidate.height === current.height && candidate.colorDepth === current.colorDepth)
  );
  const rows = candidates
    .slice(0, 10)
    .map((candidate, index) => {
      const checked = index === defaultIndex;
      return `
      <label class="option-row ${checked ? 'selected' : ''}">
        <input type="radio" name="size-choice" value="${candidate.width}x${candidate.height}x${candidate.colorDepth}" ${checked ? 'checked' : ''}>
        <span>${candidate.width} × ${candidate.height} × ${candidate.colorDepth}${candidate.colorDepth === 4 ? '（BGRA）' : '（RGB565）'}</span>
        <span class="option-sub">${Math.round(candidate.score * 100)}%</span>
      </label>`;
    })
    .join('');

  const depthOptions = [2, 4]
    .map((depth) => `<option value="${depth}" ${depth === current.colorDepth ? 'selected' : ''}>${depth === 2 ? '2 · RGB565' : '4 · BGRA8888'}</option>`)
    .join('');

  const body = `
    <p>第 ${meta.index} 块尺寸未知。选择候选或手动输入宽高、色深，下方会实时预览。</p>
    <div class="size-preview">
      <canvas id="sizePreview" class="hidden"></canvas>
      <div class="size-preview-empty" id="sizePreviewEmpty">选择有效尺寸后显示预览</div>
    </div>
    <div class="dialog-list" id="sizeCandidates">${rows || '<p class="muted">没有可用的自动候选。</p>'}</div>
    <div class="field-row">
      <div class="field"><label>宽</label><input class="text-input" id="sizeWidth" type="number" min="1" value="${current.width || ''}"></div>
      <div class="field"><label>高</label><input class="text-input" id="sizeHeight" type="number" min="1" value="${current.height || ''}"></div>
      <div class="field"><label>色深</label>
        <select class="md-select" id="sizeDepth" style="width:100%;height:38px;">${depthOptions}</select>
      </div>
    </div>
    <p class="muted" id="sizeHint" style="font-size:11.5px;margin-top:8px;">宽 × 高 × 色深必须等于 ${result.length} 字节。</p>`;

  await showDialog({
    title: `设置第 ${meta.index} 块尺寸`,
    body,
    wide: true,
    actions: [
      { label: '取消', kind: 'text', value: false },
      {
        label: '使用此尺寸',
        kind: 'raised',
        onClick: async () => {
          const width = Number($('#sizeWidth').value);
          const height = Number($('#sizeHeight').value);
          const depth = Number($('#sizeDepth').value);
          if (!Number.isInteger(width) || !Number.isInteger(height) || ![2, 4].includes(depth) || width <= 0 || height <= 0) {
            snackbar('请输入有效的正整数宽高与色深');
            return false;
          }
          if (width * height * depth !== result.length) {
            snackbar(`尺寸不匹配：${width}×${height}×${depth} = ${width * height * depth} 字节，块长度为 ${result.length}`);
            return false;
          }
          const assigned = unwrap(await withProgress(() => window.api.logo.assignSize(meta.index, width, height, depth)));
          state.logo.blocks[meta.index] = assigned.meta;
          renderBlockList();
          await selectBlock(meta.index);
          snackbar(`第 ${meta.index} 块已设为 ${width}×${height}×${depth}`);
          return null;
        },
      },
    ],
    onMount: (scrim) => {
      const local = (selector) => $(selector, scrim);
      let previewToken = 0;
      let timer = null;

      const updatePreview = async () => {
        const width = Number(local('#sizeWidth').value);
        const height = Number(local('#sizeHeight').value);
        const depth = Number(local('#sizeDepth').value);
        const canvas = local('#sizePreview');
        const empty = local('#sizePreviewEmpty');
        const valid = Number.isInteger(width) && Number.isInteger(height) && [2, 4].includes(depth) && width > 0 && height > 0 && width * height * depth === result.length;
        if (!valid) {
          canvas.classList.add('hidden');
          empty.classList.remove('hidden');
          empty.textContent = `尺寸不匹配：需要 宽 × 高 × 色深 = ${result.length} 字节`;
          return;
        }
        const token = ++previewToken;
        try {
          const preview = unwrap(await window.api.logo.previewSize(meta.index, width, height, depth));
          if (token !== previewToken) return;
          canvas.classList.remove('hidden');
          empty.classList.add('hidden');
          drawRGBA(canvas, preview.rgba, preview.width, preview.height);
        } catch (error) {
          if (token !== previewToken) return;
          canvas.classList.add('hidden');
          empty.classList.remove('hidden');
          empty.textContent = error.message;
        }
      };

      const schedulePreview = () => {
        clearTimeout(timer);
        timer = setTimeout(() => void updatePreview(), 120);
      };

      $$('input[name="size-choice"]', scrim).forEach((radio) => {
        radio.addEventListener('change', () => {
          $$('.option-row', scrim).forEach((row) => row.classList.remove('selected'));
          radio.closest('.option-row').classList.add('selected');
          const [width, height, depth] = radio.value.split('x');
          local('#sizeWidth').value = width;
          local('#sizeHeight').value = height;
          local('#sizeDepth').value = depth;
          void updatePreview();
        });
      });
      ['#sizeWidth', '#sizeHeight', '#sizeDepth'].forEach((selector) => {
        local(selector).addEventListener('input', () => {
          $$('.option-row', scrim).forEach((row) => row.classList.remove('selected'));
          schedulePreview();
        });
        local(selector).addEventListener('change', schedulePreview);
      });
      void updatePreview();
    },
  });
}

async function saveLogoDialog() {
  if (!state.logo) return;
  const current = unwrap(await withProgress(() => window.api.logo.sha()));
  const original = state.logo.fileSize;
  const canPad = current.size <= original;
  const body = `
    <p>将当前修改保存为完整镜像。</p>
    <table class="kv-table">
      <tr><td>当前镜像大小</td><td>${fmtBytes(current.size)}（${current.size} 字节）</td></tr>
      <tr><td>原始文件大小</td><td>${fmtBytes(original)}（${original} 字节）</td></tr>
    </table>
    <label class="md-checkbox" style="margin-top:16px;">
      <input type="checkbox" id="padToOriginal" ${canPad ? 'checked' : 'disabled'}>
      <span class="box"></span>
      <span class="label">填充到原始文件大小 ${fmtBytes(original)}${canPad ? '' : '（当前镜像已更大，无法填充）'}</span>
    </label>
    <div class="field"><label>填充字节</label>
      <select class="md-select" id="padByte" style="width:100%;height:38px;">
        <option value="0">0x00（推荐）</option>
        <option value="255">0xFF</option>
      </select>
    </div>
    <p class="muted" style="font-size:11.5px;">${MAX_FILE_NOTE}</p>`;

  await showDialog({
    title: '保存 Logo 镜像',
    body,
    wide: true,
    actions: [
      { label: '取消', kind: 'text', value: false },
      {
        label: '选择保存位置',
        kind: 'raised',
        icon: 'save',
        onClick: async ({ close }) => {
          const padToOriginal = $('#padToOriginal').checked;
          const padByte = Number($('#padByte').value);
          const result = unwrap(await withProgress(() => window.api.logo.save({ padToOriginal, padByte })));
          close(null);
          if (result.canceled) return;
          snackbar(`已保存 ${fmtBytes(result.size)} 镜像`, {
            actionLabel: '打开目录',
            onAction: () => window.api.showItem(result.path),
          });
        },
      },
    ],
  });
}

async function exportSelectedPng() {
  const meta = state.blockMeta;
  if (!meta || meta.kind !== 'image') return;
  const png = await canvasToPng($('#previewCanvas'));
  const base = state.logo && state.logo.fileName ? state.logo.fileName.replace(/\.[^.]+$/, '') : 'logo';
  const result = unwrap(await withProgress(() => window.api.logo.savePng(png, `${base}_block${String(meta.index).padStart(3, '0')}.png`)));
  if (result && result.path) snackbar('PNG 已导出', { actionLabel: '打开目录', onAction: () => window.api.showItem(result.path) });
}

// ---------------------------------------------------------------------------
// Boot logo page
// ---------------------------------------------------------------------------

function renderBoot() {
  const data = state.boot;
  const empty = !data;
  $('#bootEmpty').classList.toggle('hidden', !empty);
  $('#bootWorkspace').classList.toggle('hidden', empty);
  $('#bootSaveBtn').disabled = empty;
  if (!data) return;
  infoStrip($('#bootInfo'), [
    { k: '文件', value: data.fileName || '（新建）', title: data.path || '' },
    { k: '分辨率', value: `${data.width} × ${data.height}` },
    { k: '格式', value: 'RGB565（2 字节/像素）' },
    { k: '长度', value: fmtBytes(data.length) },
    { k: 'SHA-256', value: shortSha(data.sha256), mono: true, title: data.sha256 || '', small: true },
  ]);
  drawRGBA($('#bootCanvas'), data.rgba, data.width, data.height);
  $('#bootMeta').innerHTML = `<span class="meta-item"><span class="material-icons">straighten</span>${data.width} × ${data.height}</span>
    <span class="meta-item"><span class="material-icons">memory</span>${fmtBytes(data.length)}</span>
    ${data.fileName ? `<span class="meta-item"><span class="material-icons">insert_drive_file</span>${esc(data.fileName)}</span>` : '<span class="chip primary">新建未保存</span>'}`;
}

async function openBootDialog() {
  const result = unwrap(await withProgress(() => window.api.boot.openDialog()));
  if (result.canceled) return;
  state.boot = result.data;
  renderBoot();
  snackbar(`已打开 ${result.data.fileName}（${result.data.width}×${result.data.height}）`);
}

async function openBootPath(path) {
  const result = unwrap(await withProgress(() => window.api.boot.openPath(path)));
  state.boot = result.data;
  renderBoot();
  snackbar(`已打开 boot_logo（${result.data.width}×${result.data.height}）`);
}

function createBootFromImage() {
  const picker = $('#imagePicker');
  picker.value = '';
  picker.onchange = () => {
    const file = picker.files && picker.files[0];
    picker.value = '';
    if (!file) return;
    void guard(async () => {
      const image = await loadImageFromFile(file);
      const guessed = image.width >= image.height ? { w: 240, h: 320 } : { w: 240, h: 320 };
      const value = await showDialog({
        title: '从图片创建 boot_logo',
        body: `
          <p>boot_logo 是裸 RGB565 数据，长度必须等于 宽 × 高 × 2。请指定目标分辨率。</p>
          <div class="field-row">
            <div class="field"><label>宽</label><input class="text-input" id="bootW" type="number" min="1" value="${guessed.w}"></div>
            <div class="field"><label>高</label><input class="text-input" id="bootH" type="number" min="1" value="${guessed.h}"></div>
          </div>
          <p class="muted" style="font-size:11.5px;">图片会被拉伸到目标分辨率；推荐常见竖屏尺寸，如 240×320、320×480。</p>`,
        actions: [
          { label: '取消', kind: 'text', value: null },
          {
            label: '创建',
            kind: 'raised',
            onClick: ({ close }) => {
              const width = Number($('#bootW').value);
              const height = Number($('#bootH').value);
              if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
                snackbar('请输入有效的宽高');
                return false;
              }
              void guard(async () => {
                const data = renderImageFit(image, width, height, 'stretch');
                const result = unwrap(await withProgress(() => window.api.boot.create(data.data, width, height)));
                state.boot = { ...result, fileName: null, path: null, sha256: null };
                renderBoot();
                snackbar(`已创建 ${width}×${height} 的 boot_logo，保存后生效`);
                close(null);
              });
              return undefined;
            },
          },
        ],
      });
      void value;
    });
  };
  picker.click();
}

async function saveBoot() {
  const result = unwrap(await withProgress(() => window.api.boot.save()));
  if (result.canceled) return;
  snackbar(`已保存 boot_logo（${fmtBytes(result.size)}）`, { actionLabel: '打开目录', onAction: () => window.api.showItem(result.path) });
}

async function exportBootPng() {
  if (!state.boot) return;
  const png = await canvasToPng($('#bootCanvas'));
  const suggested = state.boot.path ? state.boot.path.replace(/\.[^.]+$/, '.png') : 'boot_logo.png';
  const result = unwrap(await withProgress(() => window.api.savePng(png, suggested, '导出 boot_logo PNG')));
  if (result && result.path) snackbar('PNG 已导出', { actionLabel: '打开目录', onAction: () => window.api.showItem(result.path) });
}

// ---------------------------------------------------------------------------
// LK page
// ---------------------------------------------------------------------------

function renderLk() {
  const data = state.lk;
  const empty = !data;
  $('#lkEmpty').classList.toggle('hidden', !empty);
  $('#lkWorkspace').classList.toggle('hidden', empty);
  $('#lkRescanBtn').disabled = empty;
  if (!data) {
    $('#lkApplyBtn').disabled = true;
    $('#lkApplySide').disabled = true;
    $('#lkVerifyBtn').disabled = true;
    return;
  }

  const image = data.image;
  infoStrip($('#lkInfo'), [
    { k: '文件', value: image.fileName, title: image.path },
    {
      k: '架构',
      html: `<span class="chip ${data.arch === 'aarch64' ? 'primary' : data.arch === 'arm32-thumb' ? 'success' : 'warn'}">${esc(data.arch)}</span>`,
    },
    { k: '文件大小', value: fmtBytes(image.fileSize) },
    { k: 'payload', value: fmtBytes(image.payloadSize) },
    { k: '名称', value: image.name || '—', mono: true },
    { k: '扩展 magic', value: image.extMagic === null ? '—' : hex(image.extMagic, 8), mono: true },
    { k: 'SHA-256', value: shortSha(image.sha256), mono: true, title: image.sha256, small: true },
  ]);

  const findings = data.findings || [];
  const status = $('#lkStatus');
  const count = findings.filter((finding) => !finding.alreadyPatched).length;
  if (data.alreadyPatched) {
    status.className = 'status-banner success';
    status.innerHTML = `<span class="material-icons">verified</span><div><strong>该镜像似乎已经打过 LK 警告补丁</strong><div class="sub">候选入口已是指向返回 0 的补丁字节；无需重复处理。下方候选仅用于诊断。</div></div>`;
  } else if (count) {
    const categories = [...new Set(findings.map((finding) => finding.categoryLabel))].join('、');
    status.className = 'status-banner success';
    status.innerHTML = `<span class="material-icons">check_circle</span><div><strong>可修补：找到 ${count} 个补丁点</strong><div class="sub">${esc(categories)}。请确认勾选后应用；只修改补丁字节，保持 512 字节头不变。</div></div>`;
  } else {
    status.className = 'status-banner error';
    status.innerHTML = `<span class="material-icons">error_outline</span><div><strong>未找到可自动应用的补丁点</strong><div class="sub">fail-safe：工具不会修改该文件。请查看扫描日志与警告文本；不同厂商/架构可能需要手动分析。</div></div>`;
  }

  const findingBox = $('#lkFindings');
  findingBox.innerHTML = '';
  if (!findings.length) {
    findingBox.innerHTML = '<div class="preview-placeholder" style="padding:28px;"><span class="material-icons">search_off</span><p>没有补丁候选</p></div>';
  }
  for (const finding of findings) {
    const selected = state.lkSelected.has(finding.offset);
    const item = document.createElement('div');
    item.className = `finding${selected ? ' selected' : ''}${finding.alreadyPatched ? ' disabled' : ''}`;
    item.dataset.offset = finding.offset;
    const payloadOffset = finding.offset - image.payloadOffset;
    item.innerHTML = `
      <div class="finding-head">
        <label class="md-checkbox" style="margin:0;">
          <input type="checkbox" data-offset="${finding.offset}" ${selected ? 'checked' : ''} ${finding.alreadyPatched ? 'disabled' : ''}>
          <span class="box"></span>
        </label>
        <div class="finding-title">
          <div class="finding-name">
            <span class="category-chip ${finding.category}">${esc(finding.categoryLabel)}</span>
            <span>${esc(finding.displayName || finding.categoryLabel)}</span>
            ${finding.alreadyPatched ? '<span class="chip success">已补丁</span>' : ''}
            <span class="confidence"><span class="confidence-bar"><span style="width:${Math.round(finding.confidence * 100)}%"></span></span>${Math.round(finding.confidence * 100)}%</span>
          </div>
          <div class="finding-sub">
            <span class="mono">文件 ${hex(finding.offset, 6)}</span>
            <span class="mono">payload +${hex(payloadOffset, 6)}</span>
            <span>${finding.kind === 'signature' ? '精确特征码' : 'AArch64 启发式'}</span>
            <span class="mono">${esc(finding.beforeHex)} → ${esc(finding.afterHex)}</span>
          </div>
          <details class="finding-evidence">
            <summary><span class="material-icons">chevron_right</span>证据（${finding.evidence.length} 条）</summary>
            <ul class="evidence-list">${finding.evidence.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
          </details>
        </div>
      </div>`;
    const checkbox = $('input[type="checkbox"]', item);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.lkSelected.add(finding.offset);
      else state.lkSelected.delete(finding.offset);
      item.classList.toggle('selected', checkbox.checked);
      updateLkSelectionUi();
    });
    findingBox.appendChild(item);
  }

  const notes = data.notes || [];
  $('#lkNoteCount').textContent = String(notes.length);
  $('#lkNotes').innerHTML = notes.map((note) => `<li>${esc(note)}</li>`).join('') || '<li>无</li>';

  renderLkSafety();
  renderLkPaths();
  updateLkSelectionUi();
  $('#lkVerifyBtn').disabled = !data.patchedPath;
}

function renderLkSafety() {
  const data = state.lk;
  const box = $('#lkSafety');
  const warningCounts = countBy(data.warnings, (warning) => warning.text);
  const warningChips = [...warningCounts.entries()]
    .slice(0, 20)
    .map(([text, n]) => `<span class="chip" title="${esc(text)}">${esc(text.slice(0, 18))}${text.length > 18 ? '…' : ''}${n > 1 ? `<span class="count">×${n}</span>` : ''}</span>`)
    .join('');
  const guardEntries = Object.entries(data.guardParams || {});
  const guardChips = guardEntries
    .slice(0, 12)
    .map(([token, list]) => `<span class="chip" title="${esc(list.join('\n'))}">${esc(token)}${list.length > 1 ? `<span class="count">×${list.length}</span>` : ''}</span>`)
    .join('');
  const siblings = data.siblings && data.siblings.length ? `<div class="safety-block"><div class="safety-label">A/B 槽位</div><div class="chip-list">${data.siblings.map((name) => `<span class="chip warn">${esc(name)}</span>`).join('')}</div><div class="hint" style="font-size:11px;margin-top:4px;">检测到同目录其它 LK 镜像；若为 A/B 设备请两个槽位都刷写。</div></div>` : '';
  box.innerHTML = `
    <div class="safety-block">
      <div class="safety-label">警告文本（${data.warnings.length}）</div>
      <div class="chip-list">${warningChips || '<span class="muted" style="font-size:11.5px;">未找到已知警告文本</span>'}</div>
    </div>
    <div class="safety-block">
      <div class="safety-label">受保护内核参数</div>
      <div class="chip-list">${guardChips || '<span class="muted" style="font-size:11.5px;">未发现 androidboot.* 参数</span>'}</div>
      <div class="hint" style="font-size:11px;margin-top:4px;">补丁前后出现次数必须一致，否则拒绝写入。</div>
    </div>
    ${siblings}
    <div class="safety-block">
      <div class="safety-label">风险提示</div>
      <div style="font-size:11.5px;color:var(--md-on-medium);line-height:1.55;">修改 bootloader 可能导致设备无法启动。请先备份，确认设备属于你或已获授权，并优先使用 <code>fastboot flash lk</code>。A/B 设备两个槽位都要刷。</div>
    </div>`;
}

function renderLkPaths() {
  const data = state.lk;
  if (!data) return;
  const parts = [];
  if (data.backupPath) parts.push(`<div><strong>备份：</strong>${esc(data.backupPath)}</div>`);
  if (data.patchedPath) parts.push(`<div><strong>输出：</strong>${esc(data.patchedPath)}</div>`);
  $('#lkPaths').innerHTML = parts.join('') || '<span class="muted">应用补丁后会在这里显示备份与输出路径。</span>';
}

function updateLkSelectionUi() {
  const findings = state.lk ? state.lk.findings : [];
  const selectable = findings.filter((finding) => !finding.alreadyPatched);
  const count = selectable.filter((finding) => state.lkSelected.has(finding.offset)).length;
  $('#lkFindingCount').textContent = `${count} / ${selectable.length}`;
  const disabled = count === 0;
  $('#lkApplyBtn').disabled = disabled;
  $('#lkApplySide').disabled = disabled;
}

function setLkSelection(predicate) {
  if (!state.lk) return;
  state.lkSelected = new Set(state.lk.findings.filter((finding) => !finding.alreadyPatched && predicate(finding)).map((finding) => finding.offset));
  renderLk();
}

async function openLkDialog() {
  const result = unwrap(await withProgress(() => window.api.lk.openDialog()));
  if (result.canceled) return;
  state.lk = result.data;
  state.lkSelected = new Set(result.data.findings.filter((finding) => finding.selected).map((finding) => finding.offset));
  renderLk();
  snackbar(`已扫描 ${result.data.image.fileName}：${result.data.findings.length} 个候选`);
}

async function openLkPath(path) {
  const result = unwrap(await withProgress(() => window.api.lk.openPath(path)));
  state.lk = result.data;
  state.lkSelected = new Set(result.data.findings.filter((finding) => finding.selected).map((finding) => finding.offset));
  renderLk();
  snackbar(`已扫描 ${result.data.image.fileName}：${result.data.findings.length} 个候选`);
}

async function rescanLk() {
  const result = unwrap(await withProgress(() => window.api.lk.rescan()));
  state.lk = result.data;
  state.lkSelected = new Set(result.data.findings.filter((finding) => finding.selected).map((finding) => finding.offset));
  renderLk();
  snackbar('已重新扫描');
}

function verificationBody(verify) {
  const ranges = (verify.changedRanges || []).map(([a, b]) => `${hex(a, 6)} – ${hex(b, 6)}`).join('\n') || '（无）';
  return `
    <table class="kv-table">
      <tr><td>大小不变</td><td>${checkRow(verify.sizeSame, verify.sizeSame ? '是' : '否')}</td></tr>
      <tr><td>MTK 头不变</td><td>${checkRow(verify.headerSame, verify.headerSame ? '是' : '否')}</td></tr>
      <tr><td>内核参数计数不变</td><td>${checkRow(verify.guardCountsSame, verify.guardCountsSame ? '是' : '否')}</td></tr>
      <tr><td>差异范围符合预期</td><td>${checkRow(!(verify.unexpectedChanges || []).length, (verify.unexpectedChanges || []).length ? `发现 ${verify.unexpectedChanges.length} 处意外差异` : '是')}</td></tr>
      <tr><td>补丁字节检查</td><td>${checkRow(verify.patchOk, verify.patchOk ? '全部通过' : '未通过')}</td></tr>
      <tr><td>已应用补丁</td><td>${verify.appliedCount} 个</td></tr>
      <tr><td>残留警告文本</td><td>${verify.residualWarnings} 条</td></tr>
      <tr><td>SHA-256（前）</td><td class="mono">${esc(verify.sha256Before)}</td></tr>
      <tr><td>SHA-256（后）</td><td class="mono">${esc(verify.sha256After)}</td></tr>
    </table>
    <div class="safety-label" style="margin-top:14px;">差异区间</div>
    <div class="code-block">${esc(ranges)}</div>
    ${verify.disasmAfter && verify.disasmAfter.length ? `<div class="safety-label" style="margin-top:12px;">补丁后反汇编</div><div class="code-block">${esc(verify.disasmAfter.join('\n'))}</div>` : ''}`;
}

async function applyLk() {
  if (!state.lk) return;
  const offsets = [...state.lkSelected];
  if (!offsets.length) {
    snackbar('请至少勾选一个补丁点');
    return;
  }
  const clearText = $('#clearText').checked;
  const ok = await confirmDialog({
    title: '应用 LK 补丁',
    message: `将修改 ${offsets.length} 处补丁点${clearText ? '，并清空警告文本' : ''}。写入前会自动备份原文件。`,
    details: '修改 bootloader 有变砖风险。请确认设备属于你或已获得授权，并已理解 A/B 双槽需要分别刷写。',
    okLabel: '备份并应用',
    danger: true,
  });
  if (!ok) return;
  const result = unwrap(
    await withProgress(() =>
      window.api.lk.apply(offsets, {
        clearWarningText: clearText,
      })
    )
  );
  if (result.noChanges) {
    snackbar(result.message || '没有需要写入的改动');
    return;
  }
  state.lk.patchedPath = result.outputPath;
  state.lk.backupPath = result.backupPath;
  state.lk.verify = result.verify;
  renderLkPaths();
  $('#lkVerifyBtn').disabled = false;
  await showResult(
    '补丁已应用',
    `<p>输出文件与备份已写入。校验结果如下：</p>
     <div class="code-block" style="max-height:180px;">${esc((result.changes || []).join('\n'))}</div>
     <div style="margin-top:12px;">${verificationBody(result.verify)}</div>
     <p class="mono" style="font-size:11px;margin-top:10px;">输出：${esc(result.outputPath)}<br>备份：${esc(result.backupPath)}</p>`,
    {
      wide: true,
      actions: [
        { label: '打开输出目录', kind: 'text', icon: 'folder_open', onClick: () => window.api.showItem(result.outputPath) },
        { label: '完成', kind: 'raised', value: null },
      ],
    }
  );
}

async function verifyLk() {
  const result = unwrap(await withProgress(() => window.api.lk.verify()));
  await showResult(`补丁校验${result.verify.patchOk ? '通过' : '未通过'}`, verificationBody(result.verify), {
    actions: [
      result.outputPath ? { label: '打开输出目录', kind: 'text', icon: 'folder_open', onClick: () => window.api.showItem(result.outputPath) } : { label: '关闭', kind: 'text', value: null },
      { label: '关闭', kind: 'raised', value: null },
    ],
  });
}

async function restoreLk() {
  if (!state.lk) return;
  const backup = state.lk.backupPath || `${state.lk.image.path.replace(/\.[^.]+$/, '')}_original_backup${state.lk.image.path.match(/\.[^.]+$/)?.[0] || ''}`;
  const ok = await confirmDialog({
    title: '从备份还原',
    message: '将把备份内容写回原始 LK 文件。当前文件会先保存一份 _before_restore 副本。',
    details: backup,
    okLabel: '还原',
    danger: true,
  });
  if (!ok) return;
  const result = unwrap(await withProgress(() => window.api.lk.restore()));
  state.lk = result.data;
  state.lkSelected = new Set(result.data.findings.filter((finding) => finding.selected).map((finding) => finding.offset));
  renderLk();
  snackbar('已从备份还原', { actionLabel: '打开目录', onAction: () => window.api.showItem(result.restoredFrom) });
}

// ---------------------------------------------------------------------------
// Drag & drop / keyboard
// ---------------------------------------------------------------------------

function setupDragDrop() {
  const overlay = $('#dropOverlay');
  let depth = 0;
  const hint = $('#dropHint');
  window.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer || ![...event.dataTransfer.types].includes('Files')) return;
    depth++;
    const hints = { logo: '作为 MTK Logo 镜像打开', lk: '作为 LK 引导镜像打开', boot: '作为 boot_logo 打开', about: '请切换到工具页面后再拖入' };
    hint.textContent = hints[state.page] || '松开以打开';
    overlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  window.addEventListener('dragleave', (event) => {
    depth = Math.max(0, depth - 1);
    if (!depth || event.relatedTarget === null) overlay.classList.add('hidden');
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    overlay.classList.add('hidden');
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (!file) return;
    const path = window.api.pathForFile(file);
    if (!path) {
      snackbar('无法读取拖入文件的路径');
      return;
    }
    if (state.page === 'logo') void guard(() => openLogoPath(path));
    else if (state.page === 'lk') void guard(() => openLkPath(path));
    else if (state.page === 'boot') void guard(() => openBootPath(path));
    else snackbar('请先切换到「开机 Logo」「LK 引导修补」或「第二屏」页面');
  });
}

function setupKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const dialogs = $$('.dialog-scrim');
      if (dialogs.length) {
        const last = dialogs[dialogs.length - 1];
        if (last.__close) last.__close(null);
        event.preventDefault();
      }
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === 'o') {
      event.preventDefault();
      if (state.page === 'logo') void guard(openLogoDialog);
      else if (state.page === 'lk') void guard(openLkDialog);
      else if (state.page === 'boot') void guard(openBootDialog);
    } else if (event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (state.page === 'logo' && state.logo) void guard(saveLogoDialog);
      else if (state.page === 'boot' && state.boot) void guard(saveBoot);
    }
  });
}

// ---------------------------------------------------------------------------
// 亿方智云：匿名统计、全服弹窗、更新检查
// ---------------------------------------------------------------------------

function todayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function readPopupSeen() {
  try {
    const value = JSON.parse(localStorage.getItem(POPUP_SEEN_KEY) || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function popupSeenToday(id) {
  return readPopupSeen()[String(id)] === todayKey();
}

function markPopupSeen(id) {
  const seen = readPopupSeen();
  seen[String(id)] = todayKey();
  localStorage.setItem(POPUP_SEEN_KEY, JSON.stringify(seen));
}

function isUpdateSkipped(version) {
  return localStorage.getItem(SKIP_UPDATE_KEY) === String(version || '');
}

function updateChangelogText(value) {
  let text = String(value || '').trim();
  if (!text) return '暂无更新说明。';
  text = text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^---\s*$/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n');
  return text.length > 2600 ? `${text.slice(0, 2600)}\n…` : text;
}

async function showCloudPopup(popup) {
  if (!popup || (!String(popup.title || '').trim() && !String(popup.content || '').trim())) return;
  const isUrl = popup.kind === 'url' && /^https?:\/\//i.test(popup.content);
  const content = isUrl
    ? `<p class="cloud-link-preview">${esc(popup.content)}</p><p class="muted">点击「打开链接」将由系统浏览器打开。</p>`
    : `<div class="cloud-popup-text">${esc(popup.content || '暂无内容')}</div>`;
  const meta = popup.updatedAt ? `<div class="cloud-popup-meta">更新于 ${esc(popup.updatedAt)}</div>` : '';
  const actions = [];
  if (isUrl) {
    actions.push({
      label: '打开链接',
      kind: 'raised',
      icon: 'open_in_new',
      onClick: async () => {
        markPopupSeen(popup.id);
        await window.api.openExternal(popup.content);
      },
    });
  }
  actions.push({
    label: '今日不再显示',
    kind: 'text',
    onClick: () => {
      markPopupSeen(popup.id);
    },
  });
  actions.push({ label: isUrl ? '关闭' : '知道了', kind: 'text', value: null });
  await showDialog({
    title: popup.title || '全服公告',
    body: `${meta}${content}`,
    actions,
    wide: false,
  });
}

async function showUpdateDialog(update) {
  const latest = update.latestVersion || '';
  const pageUrl = /^https?:\/\//i.test(update.pageUrl || '') ? update.pageUrl : '';
  const sourceLabel = update.source === 'github' ? 'GitHub Release' : '亿方智云';
  const body = `
    <div class="cloud-update-meta">
      <span>当前 <b>v${esc(update.currentVersion || state.info?.version || '')}</b></span>
      <span class="material-icons">arrow_forward</span>
      <span>最新 <b>${esc(latest)}</b></span>
    </div>
    ${update.releaseDate ? `<div class="cloud-update-date">发布日期：${esc(update.releaseDate)} · 来源：${esc(sourceLabel)}</div>` : ''}
    <div class="cloud-changelog-label">更新说明</div>
    <pre class="cloud-changelog">${esc(updateChangelogText(update.changelog))}</pre>
    ${pageUrl ? '' : '<p class="muted">暂时没有可用的更新页地址，请稍后再试。</p>'}
  `;
  const actions = [{ label: '稍后', kind: 'text', value: null }];
  actions.push({
    label: '跳过此版本',
    kind: 'text',
    onClick: () => {
      localStorage.setItem(SKIP_UPDATE_KEY, latest);
      snackbar(`已跳过 ${latest}，更新到更高版本时会再次提示`);
    },
  });
  if (pageUrl) {
    actions.push({
      label: '前往下载',
      kind: 'raised',
      icon: 'open_in_new',
      onClick: async () => {
        await window.api.openExternal(pageUrl);
        snackbar('已在系统浏览器打开更新页');
      },
    });
  }
  await showDialog({
    title: `发现新版本 ${latest}`,
    body,
    actions,
    wide: true,
  });
}

async function initCloud() {
  if (!window.api || !window.api.cloud) return;
  try {
    const stateResult = unwrap(await window.api.cloud.state());
    state.telemetry = stateResult.telemetry !== false;
    const toggle = $('#telemetryToggle');
    if (toggle) toggle.checked = state.telemetry;
  } catch (error) {
    console.warn('[cloud] state', error.message);
  }
  await new Promise((resolve) => setTimeout(resolve, 700));
  try {
    const popupResult = unwrap(await window.api.cloud.popup());
    const announcement = popupResult.popup;
    if (
      announcement &&
      !popupSeenToday(announcement.id) &&
      (String(announcement.title || '').trim() || String(announcement.content || '').trim())
    ) {
      await showCloudPopup(announcement);
    }
  } catch (error) {
    console.warn('[cloud] popup', error.message);
  }
  try {
    const update = unwrap(await window.api.cloud.checkUpdate());
    if (update.available && update.hasUpdate && !isUpdateSkipped(update.latestVersion)) {
      await showUpdateDialog(update);
    }
  } catch (error) {
    console.warn('[cloud] update', error.message);
  }
}

async function manualCheckUpdate() {
  const button = $('#checkUpdateBtn');
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    const update = unwrap(await window.api.cloud.checkUpdate());
    if (!update.available) {
      snackbar('暂时无法检查更新，请稍后重试', {timeout: 6000});
      return;
    }
    if (!update.hasUpdate) {
      snackbar(`已是最新版本 v${state.info?.version || update.currentVersion || ''}`);
      return;
    }
    await showUpdateDialog(update);
  } finally {
    button.disabled = false;
  }
}

async function setTelemetry(enabled) {
  const result = unwrap(await window.api.cloud.setTelemetry(Boolean(enabled)));
  state.telemetry = result.telemetry !== false;
  const toggle = $('#telemetryToggle');
  if (toggle) toggle.checked = state.telemetry;
  snackbar(state.telemetry ? '匿名统计已开启' : '匿名统计已关闭');
}

// ---------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Initialisation
// ---------------------------------------------------------------------------

async function init() {
  applyTheme(state.theme);
  installRipple();

  $$('.nav-item').forEach((item) => item.addEventListener('click', () => showPage(item.dataset.page)));
  $('#aboutBtn').addEventListener('click', () => showPage('about'));
  $('#themeToggle').addEventListener('click', toggleTheme);
  const checkUpdateBtn = $('#checkUpdateBtn');
  if (checkUpdateBtn) checkUpdateBtn.addEventListener('click', () => void guard(manualCheckUpdate));
  const telemetryToggle = $('#telemetryToggle');
  if (telemetryToggle) {
    telemetryToggle.addEventListener('change', () => void guard(() => setTelemetry(telemetryToggle.checked)));
  }

  $('#logoOpenBtn').addEventListener('click', () => void guard(openLogoDialog));
  $('#logoEmptyOpen').addEventListener('click', () => void guard(openLogoDialog));
  $('#logoSaveBtn').addEventListener('click', () => void guard(saveLogoDialog));
  $('#replaceBtn').addEventListener('click', () => void guard(replaceSelectedImage));
  $('#assignBtn').addEventListener('click', () => void guard(assignSelectedSize));
  $('#exportPngBtn').addEventListener('click', () => void guard(exportSelectedPng));
  $('#logoSelectFirst').addEventListener('click', () => {
    const first = state.logo && state.logo.blocks.find((block) => block.kind === 'image');
    if (first) void guard(() => selectBlock(first.index));
  });

  $('#lkOpenBtn').addEventListener('click', () => void guard(openLkDialog));
  $('#lkEmptyOpen').addEventListener('click', () => void guard(openLkDialog));
  $('#lkRescanBtn').addEventListener('click', () => void guard(rescanLk));
  $('#lkApplyBtn').addEventListener('click', () => void guard(applyLk));
  $('#lkApplySide').addEventListener('click', () => void guard(applyLk));
  $('#lkVerifyBtn').addEventListener('click', () => void guard(verifyLk));
  $('#lkRestoreBtn').addEventListener('click', () => void guard(restoreLk));
  $('#lkSelectAll').addEventListener('click', () => setLkSelection(() => true));
  $('#lkSelectNone').addEventListener('click', () => setLkSelection(() => false));
  $('#lkSelectWarn').addEventListener('click', () => setLkSelection((finding) => finding.category !== 'fastboot'));
  $('#lkSelectFastboot').addEventListener('click', () => setLkSelection((finding) => finding.category === 'fastboot'));

  $('#bootOpenBtn').addEventListener('click', () => void guard(openBootDialog));
  $('#bootEmptyOpen').addEventListener('click', () => void guard(openBootDialog));
  $('#bootCreateBtn').addEventListener('click', () => void guard(createBootFromImage));
  $('#bootCreateEmpty').addEventListener('click', () => void guard(createBootFromImage));
  $('#bootExportBtn').addEventListener('click', () => void guard(exportBootPng));
  $('#bootSaveBtn').addEventListener('click', () => void guard(saveBoot));

  setupDragDrop();
  setupKeyboard();
  window.addEventListener('resize', () => {
    fitCanvas($('#previewCanvas'));
    fitCanvas($('#bootCanvas'));
  });

  try {
    state.info = unwrap(await window.api.info());
    $('#appVersion').textContent = `v${state.info.version}`;
    const aboutLine = $('#aboutLine');
    if (aboutLine) aboutLine.textContent = `${state.info.name} · v${state.info.version}`;
    document.title = `${state.info.name} v${state.info.version} ${state.info.systemVersion}`;
  } catch (error) {
    console.error(error);
  }
  void initCloud();
}

void init();

// Small test hook used by the screenshot/smoke harness; no effect on normal use.
window.__inspireTest = {
  showPage,
  showCloudPopup,
  showUpdateDialog,
  openLogoPath,
  openLkPath,
  openBootPath,
  state,
  selectBlock,
  assignSelectedSize,
};
