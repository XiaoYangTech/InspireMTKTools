'use strict';

/**
 * MTK LOGO partition container: 512-byte header + block table + zlib blocks.
 *
 * Layout:
 *   0x000  u32 magic 0x58881688
 *   0x004  u32 payload length
 *   0x008  char[8] tag ("LOGO", "LK", ...)
 *   0x200  u32 block count
 *   0x204  u32 payload length
 *   0x208  u32 offsets[count] (relative to 0x200)
 *   ...    zlib streams
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const path = require('node:path');
const { LogoSize, defaultSizeDB } = require('./sizes');
const { decodeToRGBA, encodeFromRGBA, makeThumbnail } = require('./pixel');

const HEADER_SIZE = 512;
const MAGIC = 0x58881688;
const MAX_BLOCKS = 1 << 16;

function isMtkImage(data) {
  return Buffer.isBuffer(data) && data.length >= 4 && data.readUInt32LE(0) === MAGIC;
}

function decodeTag(header) {
  return header.subarray(8, 16).toString('latin1').replace(/\0+$/, '');
}

function defaultHeader(tag = 'LOGO') {
  const header = Buffer.alloc(HEADER_SIZE, 0xff);
  header.writeUInt32LE(MAGIC, 0);
  header.fill(0, 16, 40);
  header.write(tag.slice(0, 8).padEnd(8, '\0'), 8, 8, 'latin1');
  return header;
}

function looksLikeBlockTable(blob) {
  const available = blob.length - HEADER_SIZE;
  if (available < 8) return false;
  const count = blob.readUInt32LE(HEADER_SIZE);
  const tableLen = blob.readUInt32LE(HEADER_SIZE + 4);
  const headerLen = blob.readUInt32LE(4);
  if (headerLen > available) return false;
  if (count === 0) return headerLen === 8 && tableLen === 8;
  if (count > MAX_BLOCKS) return false;
  if (count > (available - 8) / 4) return false;
  const tableEnd = 8 + 4 * count;
  const effective = tableLen >= 8 && tableLen <= available ? tableLen : headerLen;
  if (tableEnd > effective) return false;
  let previous = blob.readUInt32LE(HEADER_SIZE + 8);
  if (previous !== tableEnd) return false;
  for (let i = 1; i < count; i++) {
    const offset = blob.readUInt32LE(HEADER_SIZE + 8 + i * 4);
    if (offset <= previous || offset >= effective) return false;
    previous = offset;
  }
  return true;
}

class LogoError extends Error {
  constructor(message, code = 'LOGO_ERROR') {
    super(message);
    this.name = 'LogoError';
    this.code = code;
  }
}

function decompressBlock(raw) {
  try {
    return { data: zlib.inflateSync(raw), ok: true };
  } catch {
    try {
      // Some vendor images are truncated; inflate what is decodable.
      return { data: zlib.inflateSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH }), ok: true };
    } catch {
      return { data: null, ok: false };
    }
  }
}

/**
 * @param {Buffer} data
 * @param {{path?:string, db?:import('./sizes').SizeDB}} options
 */
function parseLogo(data, options = {}) {
  if (!Buffer.isBuffer(data)) data = Buffer.from(data);
  if (data.length < HEADER_SIZE) {
    if (isMtkImage(data)) {
      throw new LogoError(`文件被截断：只有 ${data.length} 字节，MTK 头需要 ${HEADER_SIZE} 字节`, 'TRUNCATED');
    }
    throw new LogoError(`不是 MTK LOGO 镜像（文件过小：${data.length} 字节，magic 不符）`, 'NOT_MTK');
  }
  if (!isMtkImage(data)) {
    const magic = data.readUInt32LE(0);
    throw new LogoError(`不是 MTK LOGO 镜像：magic=0x${magic.toString(16).toUpperCase().padStart(8, '0')}，期望 0x58881688`, 'NOT_MTK');
  }

  const header = Buffer.from(data.subarray(0, HEADER_SIZE));
  const tag = decodeTag(header);
  const available = data.length - HEADER_SIZE;
  const headerDataLen = header.readUInt32LE(4);
  if (headerDataLen > available) {
    throw new LogoError(`dataLen=${headerDataLen} 超出文件可用数据 ${available} 字节，文件可能被截断`, 'CORRUPT');
  }

  const db = options.db || defaultSizeDB();
  const warnings = [];
  const base = {
    header,
    tag,
    sourcePath: options.path || null,
    fileSize: data.length,
    originalData: data,
    warnings,
    trailing: Buffer.alloc(0),
  };

  if (!looksLikeBlockTable(data)) {
    if (tag.toUpperCase() === 'LOGO') {
      throw new LogoError('LOGO 容器的块表损坏或偏移非法', 'CORRUPT');
    }
    const payload = data.subarray(HEADER_SIZE, HEADER_SIZE + headerDataLen);
    warnings.push(`payload 不是 LOGO 块表，已按 raw 模式原样保留（tag=${tag || '<空>'}）`);
    return {
      ...base,
      mode: 'raw',
      blocks: [
        {
          index: 0,
          kind: 'binary',
          size: null,
          raw: Buffer.from(payload),
          compressed: null,
          modified: false,
          decompressedOk: false,
          pending: false,
          rawContainer: true,
        },
      ],
      trailing: Buffer.from(data.subarray(HEADER_SIZE + headerDataLen)),
      sha256: crypto.createHash('sha256').update(data).digest('hex'),
    };
  }

  const count = data.readUInt32LE(HEADER_SIZE);
  const tableDataLen = data.readUInt32LE(HEADER_SIZE + 4);
  let payloadEnd = headerDataLen;
  if (tableDataLen !== headerDataLen) {
    if (tableDataLen >= 8 && tableDataLen <= available) {
      payloadEnd = tableDataLen;
      warnings.push(`dataLen 不一致：头部声明 ${headerDataLen} 字节，块表声明 ${tableDataLen} 字节；已按块表继续解析`);
    } else {
      warnings.push(`dataLen 不一致：块表声明 ${tableDataLen} 字节，头部声明 ${headerDataLen} 字节；已按头部长度继续解析`);
    }
  }
  if (count > MAX_BLOCKS) throw new LogoError(`块数量异常：${count}`, 'CORRUPT');
  const tableEnd = 8 + 4 * count;
  if (tableEnd > payloadEnd) throw new LogoError(`块表需要 ${tableEnd} 字节，但 payload 仅 ${payloadEnd} 字节`, 'CORRUPT');

  const offsets = [];
  for (let i = 0; i < count; i++) offsets.push(data.readUInt32LE(HEADER_SIZE + 8 + i * 4));
  if (count) {
    if (offsets[0] !== tableEnd) throw new LogoError(`首个块偏移应为 ${tableEnd}，实际为 ${offsets[0]}`, 'CORRUPT');
    for (let i = 1; i < count; i++) {
      if (offsets[i] <= offsets[i - 1]) throw new LogoError(`块偏移未严格递增：offsets[${i}]`, 'CORRUPT');
      if (offsets[i] >= payloadEnd) throw new LogoError(`块偏移越界：offsets[${i}]`, 'CORRUPT');
    }
  }

  const blocks = new Array(count);
  const knownSizes = [];
  const knownByLength = new Map();
  const deferred = [];

  // First pass: decompress everything and resolve the sizes that are known.
  for (let index = 0; index < count; index++) {
    const start = offsets[index];
    const end = index + 1 < count ? offsets[index + 1] : payloadEnd;
    const compressed = Buffer.from(data.subarray(HEADER_SIZE + start, HEADER_SIZE + end));
    const inflated = decompressBlock(compressed);
    if (!inflated.ok) {
      blocks[index] = {
        index,
        kind: 'binary',
        size: null,
        raw: null,
        compressed,
        modified: false,
        decompressedOk: false,
        pending: false,
      };
      if (compressed.length) warnings.push(`第 ${index} 块不是有效的 zlib 数据，已按二进制块原样保留`);
      continue;
    }
    const raw = inflated.data;
    if (!raw.length) {
      blocks[index] = { index, kind: 'binary', size: null, raw, compressed, modified: false, decompressedOk: true, pending: false };
      continue;
    }
    const resolved = db.resolve(raw.length, raw, knownSizes);
    if (resolved.size) {
      blocks[index] = {
        index,
        kind: 'image',
        size: resolved.size,
        raw,
        compressed,
        modified: false,
        decompressedOk: true,
        pending: false,
        sizeAmbiguous: resolved.ambiguous,
        sizeReason: resolved.reason,
      };
      knownSizes.push(resolved.size);
      knownByLength.set(raw.length, resolved.size);
    } else {
      deferred.push({ index, raw, compressed });
    }
  }

  // Second pass: unknown lengths get the same size as an identical block or a
  // sibling layout, otherwise the best factor-pair candidate for live preview.
  for (const entry of deferred) {
    const inferred = db.inferLayout(entry.raw.length, entry.raw, {
      neighbors: knownSizes,
      known: [...knownByLength.values()],
    });
    if (inferred.size) {
      blocks[entry.index] = {
        index: entry.index,
        kind: 'image',
        size: inferred.size,
        raw: entry.raw,
        compressed: entry.compressed,
        modified: false,
        decompressedOk: true,
        pending: true,
        autoSize: true,
        sizeAmbiguous: inferred.ambiguous,
        sizeReason: inferred.reason,
      };
      knownSizes.push(inferred.size);
      knownByLength.set(entry.raw.length, inferred.size);
      const source = inferred.reason === 'same-length' ? '按相同长度' : inferred.reason === 'neighbor' ? '按其它块宽高' : '自动';
      warnings.push(`第 ${entry.index} 块尺寸未知，已${source}匹配为 ${inferred.size}，请在预览中确认`);
    } else {
      blocks[entry.index] = {
        index: entry.index,
        kind: 'binary',
        size: null,
        raw: entry.raw,
        compressed: entry.compressed,
        modified: false,
        decompressedOk: true,
        pending: true,
      };
      warnings.push(`第 ${entry.index} 块解压后 ${entry.raw.length} 字节无法自动匹配，请手动指定分辨率`);
    }
  }

  return {
    ...base,
    mode: 'block-table',
    blocks,
    trailing: Buffer.from(data.subarray(HEADER_SIZE + payloadEnd)),
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
  };
}

function encodeBlock(block, preserveBinary = true) {
  if (block.kind === 'image') {
    if (!block.modified && block.compressed) return block.compressed;
    return zlib.deflateSync(block.raw, { level: 9 });
  }
  if (preserveBinary && block.compressed && !block.modified) return block.compressed;
  return block.raw || block.compressed || Buffer.alloc(0);
}

function serializeLogo(container, { padTo = null, padByte = 0x00 } = {}) {
  let result;
  if (container.mode === 'raw') {
    result = Buffer.concat([container.header, container.blocks[0].raw]);
  } else {
    const count = container.blocks.length;
    const encoded = container.blocks.map((block) => encodeBlock(block));
    const dataLen = 8 + 4 * count + encoded.reduce((sum, item) => sum + item.length, 0);
    const header = Buffer.from(container.header);
    header.writeUInt32LE(MAGIC, 0);
    header.writeUInt32LE(dataLen, 4);
    const parts = [header, Buffer.alloc(8)];
    parts[1].writeUInt32LE(count, 0);
    parts[1].writeUInt32LE(dataLen, 4);
    if (count) {
      const table = Buffer.alloc(4 * count);
      let running = 8 + 4 * count;
      for (let i = 0; i < count; i++) {
        table.writeUInt32LE(running, i * 4);
        running += encoded[i].length;
      }
      parts.push(table);
    }
    parts.push(...encoded);
    result = Buffer.concat(parts);
  }

  if (padTo !== null && padTo !== undefined) {
    const target = Number(padTo);
    if (!Number.isInteger(target) || target < 0) throw new LogoError('填充目标大小必须为非负整数', 'PAD');
    if (!Number.isInteger(padByte) || padByte < 0 || padByte > 255) throw new LogoError('填充字节必须在 0..255', 'PAD');
    if (result.length > target) {
      throw new LogoError(`目标大小 ${target} 字节小于实际镜像大小 ${result.length} 字节，无法填充`, 'PAD');
    }
    if (result.length < target) result = Buffer.concat([result, Buffer.alloc(target - result.length, padByte)]);
  }
  return result;
}

function blockToRGBA(block) {
  if (block.kind !== 'image' || !block.size) throw new LogoError('该块没有可用的图像尺寸', 'NOT_IMAGE');
  return decodeToRGBA(block.raw, block.size);
}

function replaceBlock(container, index, rgba, size = null) {
  const block = container.blocks[index];
  if (!block) throw new LogoError(`块索引越界：${index}`, 'INDEX');
  const target = size || block.size;
  if (!target) throw new LogoError('请先为该块指定分辨率', 'NO_SIZE');
  const expected = target.width * target.height * 4;
  if (rgba.length !== expected) throw new LogoError(`图像数据长度 ${rgba.length} 与 ${target} 不符（需要 ${expected}）`, 'BAD_PIXELS');
  block.kind = 'image';
  block.size = target;
  block.raw = encodeFromRGBA(rgba, target);
  block.modified = true;
  block.pending = false;
  block.autoSize = false;
  block.decompressedOk = true;
  return block;
}

function assignBlockSize(container, index, size) {
  const block = container.blocks[index];
  if (!block) throw new LogoError(`块索引越界：${index}`, 'INDEX');
  if (!(size instanceof LogoSize)) size = LogoSize.parse(String(size));
  if (!block.raw || block.raw.length !== size.key) {
    throw new LogoError(`尺寸 ${size} 需要 ${size.key} 字节，但该块解压后为 ${block.raw ? block.raw.length : 0} 字节`, 'SIZE_MISMATCH');
  }
  block.kind = 'image';
  block.size = size;
  block.pending = false;
  block.autoSize = false;
  block.modified = false;
  return block;
}

function blockThumbnail(block, maxW = 72, maxH = 72) {
  if (block.kind !== 'image' || !block.size) return null;
  const rgba = blockToRGBA(block);
  const thumb = makeThumbnail(rgba, block.size.width, block.size.height, maxW, maxH);
  return { data: thumb.data, width: thumb.width, height: thumb.height };
}

function blockMeta(block) {
  return {
    index: block.index,
    kind: block.kind,
    width: block.size ? block.size.width : null,
    height: block.size ? block.size.height : null,
    colorDepth: block.size ? block.size.colorDepth : null,
    sizeText: block.size ? block.size.toString() : null,
    key: block.size ? block.size.key : block.raw ? block.raw.length : null,
    compressedLen: block.compressed ? block.compressed.length : null,
    rawLen: block.raw ? block.raw.length : null,
    modified: Boolean(block.modified),
    pending: Boolean(block.pending),
    autoSize: Boolean(block.autoSize),
    decompressedOk: block.decompressedOk,
    rawContainer: Boolean(block.rawContainer),
    sizeAmbiguous: Boolean(block.sizeAmbiguous),
  };
}

function summarize(container) {
  let modified = 0;
  let pending = 0;
  let autoSized = 0;
  for (const block of container.blocks) {
    if (block.modified) modified++;
    if (block.pending) pending++;
    if (block.autoSize) autoSized++;
  }
  return {
    path: container.sourcePath,
    fileName: container.sourcePath ? path.basename(container.sourcePath) : null,
    fileSize: container.fileSize,
    mode: container.mode,
    tag: container.tag,
    count: container.blocks.length,
    dataLen: container.mode === 'raw' ? container.blocks[0].raw.length : null,
    headerDataLen: container.header.readUInt32LE(4),
    trailingLen: container.trailing.length,
    sha256: container.sha256,
    warnings: container.warnings,
    modifiedCount: modified,
    pendingCount: pending,
    autoSizedCount: autoSized,
    blocks: container.blocks.map(blockMeta),
  };
}

module.exports = {
  HEADER_SIZE,
  MAGIC,
  LogoError,
  isMtkImage,
  decodeTag,
  defaultHeader,
  parseLogo,
  serializeLogo,
  blockToRGBA,
  replaceBlock,
  assignBlockSize,
  blockThumbnail,
  blockMeta,
  summarize,
};
