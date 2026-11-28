'use strict';

/**
 * Resolution database and size inference for MTK logo images.
 *
 * The container stores no width/height. `sizes.txt` maps
 * `width * height * colorDepth` (the decompressed block length) to a layout.
 * When a length collides between RGB565 and BGRA8888 (e.g. 307200 bytes is
 * both 320x480x2 and 240x320x4), the alpha byte distribution decides.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const fs = require('node:fs');
const path = require('node:path');

const SIZES_PATH = path.join(__dirname, '..', 'assets', 'sizes.txt');

class LogoSize {
  constructor(width, height, colorDepth = 2) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new RangeError(`invalid size ${width}x${height}`);
    }
    if (colorDepth !== 2 && colorDepth !== 4) {
      throw new RangeError('color depth must be 2 or 4');
    }
    this.width = width;
    this.height = height;
    this.colorDepth = colorDepth;
  }

  get bpp() {
    return this.colorDepth;
  }

  get key() {
    return this.width * this.height * this.colorDepth;
  }

  get aspect() {
    return this.width / this.height;
  }

  toString() {
    return `${this.width}x${this.height}x${this.colorDepth}`;
  }

  equals(other) {
    return Boolean(other) && this.width === other.width && this.height === other.height && this.colorDepth === other.colorDepth;
  }

  toJSON() {
    return { width: this.width, height: this.height, colorDepth: this.colorDepth, key: this.key };
  }

  static parse(text) {
    const raw = String(text || '').trim().toLowerCase().replace(/\*/g, 'x').replace(/\s+/g, '');
    const parts = raw.split('x').filter(Boolean);
    if (parts.length !== 2 && parts.length !== 3) {
      throw new Error(`尺寸格式应为 WIDTHxHEIGHT[xDEPTH]：${text}`);
    }
    const width = Number(parts[0]);
    const height = Number(parts[1]);
    const depth = parts.length === 3 ? Number(parts[2]) : 2;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error(`尺寸必须为正整数：${text}`);
    }
    return new LogoSize(width, height, depth);
  }
}

function parseSizesText(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) continue;
    try {
      out.push(LogoSize.parse(trimmed));
    } catch {
      // Tolerate malformed lines from user-maintained tables.
    }
  }
  return out;
}

const COMMON_WIDTHS = new Set([240, 320, 360, 480, 540, 600, 720, 768, 800, 1080, 1200, 1280, 1440]);
const COMMON_HEIGHTS = new Set([320, 480, 568, 640, 800, 854, 960, 1024, 1280, 1334, 1440, 1600, 1920, 2340, 2400, 2560]);

function plausibility(width, height, depth) {
  let score = 0.6;
  if (width >= 16 && height >= 16) score += 0.05;
  if (width % 8 === 0 || [15, 27, 30, 32, 36, 38, 45, 48, 57, 63, 84, 102, 108, 135, 138, 163, 169, 218, 304].includes(width)) score += 0.03;
  if (height % 8 === 0 || [1, 2, 20, 24, 27, 28, 29, 36, 51, 52, 54, 64, 105, 121, 139, 480].includes(height)) score += 0.03;
  const aspect = width / height;
  if (aspect >= 0.3 && aspect <= 2.4) score += 0.04;
  if (depth === 4) score += 0.01;
  return Math.round(Math.min(0.75, score) * 10000) / 10000;
}

function factorPairs(pixels, limit = 4096, maxResults = 256) {
  if (!Number.isFinite(pixels) || pixels <= 0) return [];
  const pairs = [];
  const seen = new Set();
  if (pixels <= limit) {
    for (const [w, h] of [[1, pixels], [pixels, 1]]) {
      seen.add(`${w}x${h}`);
      pairs.push([w, h]);
    }
  }
  const upper = Math.min(Math.floor(Math.sqrt(pixels)), limit);
  for (let width = 2; width <= upper; width++) {
    if (pixels % width !== 0) continue;
    const height = pixels / width;
    if (height > limit) continue;
    for (const [w, h] of [[width, height], [height, width]]) {
      if (w < 2 || h < 2 || seen.has(`${w}x${h}`)) continue;
      seen.add(`${w}x${h}`);
      pairs.push([w, h]);
      if (pairs.length >= maxResults * 2) break;
    }
    if (pairs.length >= maxResults * 2) break;
  }
  return pairs;
}

/** Fraction of alpha bytes equal to 0x00 or 0xFF (BGRA candidates). */
function alphaValidity(raw, length) {
  if (length % 4 !== 0 || raw.length < 4) return 0;
  const total = Math.min(Math.floor(length / 4), 65536);
  const step = Math.max(1, Math.floor(length / 4 / total));
  let checked = 0;
  let valid = 0;
  for (let i = 0; i < length / 4 && checked < total; i += step) {
    const a = raw[i * 4 + 3];
    if (a === 0 || a === 255) valid++;
    checked++;
  }
  return checked ? valid / checked : 0;
}

class SizeDB {
  constructor(sizes = []) {
    this.sizes = [];
    this.byKey = new Map();
    for (const size of sizes) this.add(size);
  }

  add(size) {
    if (!(size instanceof LogoSize)) size = LogoSize.parse(String(size));
    this.sizes.push(size);
    const list = this.byKey.get(size.key) || [];
    if (!list.some((item) => item.equals(size))) list.push(size);
    this.byKey.set(size.key, list);
  }

  exact(length) {
    return (this.byKey.get(length) || []).slice();
  }

  /**
   * Resolve a decompressed block length to a layout.
   * @param {number} length
   * @param {Buffer} raw decompressed bytes
   * @param {LogoSize[]} neighbors known layouts in the same image
   * @returns {{size: LogoSize|null, ambiguous: boolean, reason: string}}
   */
  resolve(length, raw, neighbors = []) {
    const exact = this.exact(length);
    if (exact.length === 0) return { size: null, ambiguous: false, reason: 'not-in-size-table' };
    if (exact.length === 1) return { size: exact[0], ambiguous: false, reason: 'exact' };

    const bgra = exact.filter((s) => s.colorDepth === 4);
    const rgb = exact.filter((s) => s.colorDepth === 2);
    const bgraLikely = length % 4 === 0 && alphaValidity(raw, length) >= 0.9;

    const choose = (list) => {
      if (!list.length) return null;
      const neighborMatch = list.find((s) => neighbors.some((n) => n.width === s.width && n.height === s.height && n.colorDepth === s.colorDepth));
      if (neighborMatch) return neighborMatch;
      const sameAspect = list.find((s) => neighbors.some((n) => Math.abs(n.aspect - s.aspect) < 0.01));
      if (sameAspect) return sameAspect;
      return list.slice().sort((a, b) => plausibility(b.width, b.height, b.colorDepth) - plausibility(a.width, a.height, a.colorDepth))[0];
    };

    if (bgraLikely && bgra.length) {
      return { size: choose(bgra), ambiguous: exact.length > 1, reason: 'alpha-bgra' };
    }
    if (rgb.length) {
      return { size: choose(rgb), ambiguous: exact.length > 1, reason: 'rgb565' };
    }
    if (bgra.length) {
      return { size: choose(bgra), ambiguous: true, reason: 'bgra-only' };
    }
    return { size: exact[0], ambiguous: true, reason: 'exact-multiple' };
  }

  /**
   * Infer a layout for a block whose length is not in the size table.
   * Reuses an identical length or a sibling's width/height first, then falls
   * back to factor-pair candidates. `auto` marks the result as an unconfirmed
   * guess that the UI lets the user adjust.
   */
  inferLayout(length, raw, { neighbors = [], known = [] } = {}) {
    const exact = this.exact(length);
    if (exact.length) {
      const resolved = this.resolve(length, raw, neighbors);
      return {
        size: resolved.size,
        auto: false,
        ambiguous: resolved.ambiguous,
        reason: resolved.reason,
        candidates: this.candidates(length, { neighbors }),
      };
    }
    for (const knownSize of known) {
      if (knownSize instanceof LogoSize && knownSize.key === length) {
        return { size: knownSize, auto: true, ambiguous: false, reason: 'same-length', candidates: [] };
      }
    }
    for (const neighbor of neighbors) {
      if (!(neighbor instanceof LogoSize)) continue;
      for (const depth of [2, 4]) {
        if (neighbor.width * neighbor.height * depth === length) {
          return {
            size: new LogoSize(neighbor.width, neighbor.height, depth),
            auto: true,
            ambiguous: false,
            reason: 'neighbor',
            candidates: [],
          };
        }
      }
    }
    const aspects = neighbors.filter((item) => item instanceof LogoSize).map((item) => item.aspect).sort((a, b) => a - b);
    const aspectHint = aspects.length ? aspects[Math.floor(aspects.length / 2)] : null;
    const candidates = this.candidates(length, { aspectHint, neighbors });
    const viable = candidates.filter((candidate) => candidate.size.width >= 8 && candidate.size.height >= 8 && candidate.score >= 0.62);
    if (viable.length) {
      return { size: viable[0].size, auto: true, ambiguous: true, reason: 'inferred', candidates };
    }
    return { size: null, auto: false, ambiguous: false, reason: 'no-candidate', candidates };
  }

  /** Candidate layouts for a decompressed length (for pending blocks). */
  candidates(length, { aspectHint = null, neighbors = [] } = {}) {
    if (!Number.isInteger(length) || length <= 0) return [];
    const result = new Map();
    const offer = (size, score, reason) => {
      const old = result.get(size.toString());
      if (!old || score > old.score) result.set(size.toString(), { size, score, reason });
    };
    const exact = this.exact(length);
    for (const size of exact) {
      let score = 1.0;
      let reason = '内置尺寸表精确匹配';
      if (exact.length > 1) {
        score = aspectHint && Math.abs(size.aspect - aspectHint) < 0.2 ? 0.98 : 0.4;
        reason = exact.length === 1 ? reason : '同长度候选（需确认）';
      }
      offer(size, score, reason);
    }
    for (const neighbor of neighbors) {
      if (!(neighbor instanceof LogoSize)) continue;
      if (neighbor.key === length) offer(neighbor, 0.9, '与相邻块分辨率一致');
      for (const depth of [2, 4]) {
        if (neighbor.width * neighbor.height * depth === length) {
          offer(new LogoSize(neighbor.width, neighbor.height, depth), 0.85, '与相邻块宽高相同、仅色深不同');
        }
      }
    }
    for (const depth of [2, 4]) {
      if (length % depth !== 0) continue;
      const pixels = length / depth;
      for (const [width, height] of factorPairs(pixels)) {
        const size = new LogoSize(width, height, depth);
        const aspect = width / height;
        if (aspectHint !== null) {
          const ratio = aspect / aspectHint;
          if (ratio < 1 / 1.5 || ratio > 1.5) continue;
          offer(size, Math.max(0.6, 0.85 - (0.25 * Math.min(Math.abs(Math.log(ratio)) / Math.log(2), 1))), '由解压长度反解，宽高比接近提示值');
        } else {
          offer(size, plausibility(width, height, depth), '由解压长度反解（像素总数因式分解）');
        }
      }
    }
    return [...result.values()].sort((a, b) => b.score - a.score || a.size.colorDepth - b.size.colorDepth || b.size.width - a.size.width).slice(0, 32);
  }
}

function bootScore(width, height) {
  let score = 0;
  if (width % 8 === 0) score += 1.5;
  if (height % 8 === 0) score += 1.0;
  if (COMMON_WIDTHS.has(width)) score += 2.0;
  if (COMMON_HEIGHTS.has(height)) score += 2.0;
  if (width % 16 === 0 && height % 16 === 0) score += 0.5;
  if (width < height) score += 0.8;
  score += Math.max(0, 1.0 - Math.abs(width / height - 0.55) * 2.0);
  return score;
}

let defaultDB = null;

function defaultSizeDB() {
  if (!defaultDB) {
    let sizes = [];
    try {
      sizes = parseSizesText(fs.readFileSync(SIZES_PATH, 'utf8'));
    } catch {
      sizes = [];
    }
    defaultDB = new SizeDB(sizes);
  }
  return defaultDB;
}

/**
 * Infer the layout of a headerless `boot_logo` (RGB565 only).
 * @param {number} length
 * @param {SizeDB} db
 */
function inferBootLogoSize(length, db = defaultSizeDB()) {
  if (!Number.isInteger(length) || length <= 0) throw new Error('boot_logo 文件为空');
  if (length % 2) throw new Error(`boot_logo 长度 ${length} 不是偶数，无法按 RGB565 解析`);
  const exact = db.exact(length).filter((s) => s.colorDepth === 2);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    return exact.slice().sort((a, b) => bootScore(b.width, b.height) - bootScore(a.width, a.height))[0];
  }
  const pixels = length / 2;
  const candidates = factorPairs(pixels)
    .filter(([w, h]) => w >= 2 && h >= 2)
    .map(([w, h]) => ({ width: w, height: h, score: bootScore(w, h) }))
    .sort((a, b) => b.score - a.score || a.width - b.width);
  if (!candidates.length || candidates[0].score <= 0) {
    throw new Error(`无法从长度 ${length} 字节推断第二屏分辨率，请手动指定宽高`);
  }
  return new LogoSize(candidates[0].width, candidates[0].height, 2);
}

module.exports = {
  LogoSize,
  SizeDB,
  parseSizesText,
  defaultSizeDB,
  inferBootLogoSize,
  alphaValidity,
  factorPairs,
  bootScore,
};
