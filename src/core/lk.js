'use strict';

/**
 * MTK LK bootloader parsing, warning patch scanning, application and verification.
 *
 * Two engines:
 *  - ARM32 Thumb-2 exact signatures (orange/red/dm-verity + OPPO fastboot unlock
 *    signatures integrated from R0rt1z2/lkpatcher).
 *  - AArch64 heuristic: decode ADRP+ADD string references without capstone,
 *    walk back to the function prologue, classify warning dispatchers and patch
 *    the entry to `mov w0, wzr; ret`.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ARM32_RULES, AARCH64, PATCH_ARM32_HEX, PATCH_AARCH64_HEX, CATEGORIES, CATEGORY_LABELS } = require('./lk-rules');

const MTK_MAGIC = 0x58881688;
const LK_EXT_MAGIC = 0x58891689;
const HEADER_SIZE = 0x200;
const MAX_FILE_SIZE = 128 * 1024 * 1024;
const ARCH_ARM32 = 'arm32-thumb';
const ARCH_AARCH64 = 'aarch64';
const ARCH_UNKNOWN = 'unknown';
const PATCH_ARM32 = Buffer.from(PATCH_ARM32_HEX, 'hex');
const PATCH_AARCH64 = Buffer.from(PATCH_AARCH64_HEX, 'hex');
const DISPLAY_NAMES = {
  orange_state: '开机状态警告分发器（Orange / Red State）',
  red_state: 'Red State 验证失败警告函数',
  dm_verity: 'dm-verity 校验警告函数',
  fastboot: 'OPPO/Realme Fastboot 解锁补丁',
};


class LkError extends Error {
  constructor(message, code = 'LK_ERROR') {
    super(message);
    this.name = 'LkError';
    this.code = code;
  }
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function u32(data, offset) {
  return data.readUInt32LE(offset);
}

function signExtend(value, bits) {
  const shift = 32 - bits;
  return (value << shift) >> shift;
}

// ---------------------------------------------------------------------------
// Minimal AArch64 decoders (enough for prologue / ADRP+ADD / cmp / delay)
// ---------------------------------------------------------------------------

function decodeAdrp(insn, pc) {
  if (((insn & 0x9f000000) >>> 0) !== 0x90000000) return null;
  const rd = insn & 0x1f;
  const immlo = (insn >>> 29) & 0x3;
  const immhi = (insn >>> 5) & 0x7ffff;
  let imm = (immhi << 2) | immlo;
  imm = signExtend(imm, 21);
  const page = ((pc & ~0xfff) + imm * 4096) >>> 0;
  return { rd, page };
}

function decodeAddImm(insn) {
  if (((insn & 0xff000000) >>> 0) !== 0x91000000) return null;
  return {
    rd: insn & 0x1f,
    rn: (insn >>> 5) & 0x1f,
    imm: ((insn >>> 10) & 0xfff) << (((insn >>> 22) & 1) ? 12 : 0),
  };
}

function decodeBl(insn, pc) {
  if (((insn & 0xfc000000) >>> 0) !== 0x94000000) return null;
  return (pc + signExtend(insn & 0x3ffffff, 26) * 4) >>> 0;
}

function decodeB(insn, pc) {
  if (((insn & 0xfc000000) >>> 0) !== 0x14000000) return null;
  return (pc + signExtend(insn & 0x3ffffff, 26) * 4) >>> 0;
}

function decodeCmp(insn) {
  const sf = insn >>> 31;
  const base = sf ? 0xf1000000 : 0x71000000;
  if (((insn & 0xff000000) >>> 0) !== base) return null;
  if ((insn & 0x1f) !== 0x1f) return null;
  return {
    reg: `w${(insn >>> 5) & 0x1f}`,
    imm: ((insn >>> 10) & 0xfff) << (((insn >>> 22) & 1) ? 12 : 0),
  };
}

function decodeMovz(insn) {
  if (((insn & 0xff800000) >>> 0) !== 0x52800000) return null;
  const hw = (insn >>> 21) & 0x3;
  return {
    rd: insn & 0x1f,
    value: (((insn >>> 5) & 0xffff) << (hw * 16)) >>> 0,
    hw,
  };
}

function decodeMovk(insn) {
  if (((insn & 0xff800000) >>> 0) !== 0x72800000) return null;
  const hw = (insn >>> 21) & 0x3;
  return {
    rd: insn & 0x1f,
    imm: (insn >>> 5) & 0xffff,
    shift: hw * 16,
  };
}

function isAarch64Prologue(word) {
  if (((word & 0xffc07fff) >>> 0) === 0xa9807bfd && ((word >>> 15) & 0x7f) !== 0) return true;
  if (((word & 0xffc003ff) >>> 0) === 0xd10003ff && ((word >>> 10) & 0xfff) !== 0) return true;
  return false;
}

function isTerminal(word) {
  if (((word & 0xfffffc1f) >>> 0) === 0xd65f0000) return true;
  if (((word & 0xfffffc1f) >>> 0) === 0xd61f0000) return true;
  return false;
}

function formatInstruction(insn, address) {
  const adrp = decodeAdrp(insn, address);
  if (adrp) return `adrp x${adrp.rd}, #0x${adrp.page.toString(16)}`;
  const add = decodeAddImm(insn);
  if (add) return `add x${add.rd}, x${add.rn}, #0x${add.imm.toString(16)}`;
  const bl = decodeBl(insn, address);
  if (bl !== null) return `bl #0x${bl.toString(16)}`;
  const b = decodeB(insn, address);
  if (b !== null) return `b #0x${b.toString(16)}`;
  const cmp = decodeCmp(insn);
  if (cmp) return `cmp ${cmp.reg}, #${cmp.imm}`;
  const movz = decodeMovz(insn);
  if (movz) return `mov w${movz.rd}, #0x${movz.value.toString(16)}`;
  const movk = decodeMovk(insn);
  if (movk) return `movk w${movk.rd}, #0x${movk.imm.toString(16)}${movk.shift ? `, lsl #${movk.shift}` : ''}`;
  if (((insn & 0xfffffc1f) >>> 0) === 0xd65f0000) return 'ret';
  if (((insn & 0xffc07fff) >>> 0) === 0xa9807bfd) {
    const imm = signExtend((insn >>> 15) & 0x7f, 7) * 8;
    return `stp x29, x30, [sp, #${imm}]!`;
  }
  if (((insn & 0xffc003ff) >>> 0) === 0xd10003ff) return `sub sp, sp, #${(insn >>> 10) & 0xfff}`;
  if (((insn & 0xffc00000) >>> 0) === 0xf9400000) return `ldr x${insn & 0x1f}, [x${(insn >>> 5) & 0x1f}, #0x${((insn >>> 10) & 0xfff) * 8}]`;
  return `.word 0x${insn.toString(16).padStart(8, '0')}`;
}

function aarch64PrologueOffsets(payload, limit = 0x10000) {
  const results = [];
  const end = Math.min(payload.length - 4, limit);
  for (let pc = 0; pc <= end; pc += 4) {
    if (isAarch64Prologue(payload.readUInt32LE(pc))) results.push(pc);
  }
  return results;
}

function thumbPrologueOffsets(payload, limit = 0x400) {
  const patterns = [Buffer.from([0x2d, 0xe9]), Buffer.from([0x08, 0xb5]), Buffer.from([0xf0, 0xb5]), Buffer.from([0x0f, 0xb5]), Buffer.from([0x10, 0xb5]), Buffer.from([0x38, 0xb5])];
  const end = Math.min(payload.length, limit);
  for (const pattern of patterns) {
    let index = payload.indexOf(pattern, 0);
    while (index >= 0 && index < end) {
      if (index % 2 === 0) return index;
      index = payload.indexOf(pattern, index + 1);
    }
  }
  return -1;
}

function looksLikeMtkHeader(data) {
  if (data.length < HEADER_SIZE) return false;
  const ext = u32(data, 0x30);
  if (ext === LK_EXT_MAGIC || ext === MTK_MAGIC) return true;
  const name = data.subarray(8, 20).toString('latin1').split('\0')[0].trim().toLowerCase();
  return ['lk', 'lk_a', 'lk_b', 'bootloader'].includes(name);
}

function looksLikePayloadCode(payload) {
  if (payload.length < 16) return false;
  if (aarch64PrologueOffsets(payload, Math.min(payload.length, 0x10000)).length) return true;
  if (thumbPrologueOffsets(payload, Math.min(payload.length, 0x400)) >= 0) return true;
  for (const text of new Set([...AARCH64.warningRefTexts, ...AARCH64.warningDisplayTexts])) {
    if (text && payload.indexOf(Buffer.from(text, 'utf8')) >= 0) return true;
  }
  return false;
}

function parseLkImage(data, filePath = null) {
  if (!Buffer.isBuffer(data)) data = Buffer.from(data);
  if (!data.length) throw new LkError('文件为空（0 字节），不是有效的 LK 镜像', 'EMPTY');
  if (data.length > MAX_FILE_SIZE) throw new LkError(`文件过大（${data.length} 字节），上限 128 MiB`, 'TOO_LARGE');

  if (data.length >= HEADER_SIZE && u32(data, 0) === MTK_MAGIC) {
    const header = Buffer.from(data.subarray(0, HEADER_SIZE));
    const size = u32(header, 4);
    const available = data.length - HEADER_SIZE;
    if (size === 0) throw new LkError('LK 头部 size 字段为 0，文件可能已损坏', 'BAD_HEADER');
    if (size > available) {
      throw new LkError(`LK 头部声明 size=${size} 字节，但 512 字节头之后只剩 ${available} 字节，文件可能被截断`, 'TRUNCATED');
    }
    return {
      path: filePath,
      data,
      header,
      payload: data.subarray(HEADER_SIZE, HEADER_SIZE + size),
      payloadOffset: HEADER_SIZE,
      isContainer: true,
      sha256: sha256(data),
      name: header.subarray(8, 20).toString('latin1').split('\0')[0] || 'lk',
      extMagic: u32(header, 0x30),
      sizeField: size,
      fileSize: data.length,
    };
  }

  if (data.length >= HEADER_SIZE && looksLikeMtkHeader(data)) {
    throw new LkError(`不是有效的 MTK LK 镜像：magic=0x${u32(data, 0).toString(16)}，期望 0x58881688`, 'BAD_MAGIC');
  }
  if (!looksLikePayloadCode(data)) {
    throw new LkError('不是有效的 LK 镜像：既没有 MTK 512 字节头，内容也不像 ARM 引导代码', 'NOT_LK');
  }
  return {
    path: filePath,
    data,
    header: null,
    payload: data,
    payloadOffset: 0,
    isContainer: false,
    sha256: sha256(data),
    name: 'lk',
    extMagic: null,
    sizeField: null,
    fileSize: data.length,
  };
}

function detectArch(image) {
  const payload = image.payload;
  if (payload.length < 8) return ARCH_UNKNOWN;
  if (aarch64PrologueOffsets(payload, Math.min(payload.length, 0x10000)).length) return ARCH_AARCH64;
  // Already-patched LK images may have lost all warning-function prologues.
  // A 4-byte aligned `mov w0, wzr; ret` is a strong AArch64 signal.
  for (let pc = 0; pc + PATCH_AARCH64.length <= payload.length && pc < 0x10000; pc += 4) {
    if (payload.subarray(pc, pc + PATCH_AARCH64.length).equals(PATCH_AARCH64)) return ARCH_AARCH64;
  }
  for (const rule of ARM32_RULES) {
    if (payload.indexOf(rule.patternBuffer) >= 0) return ARCH_ARM32;
  }
  if (thumbPrologueOffsets(payload, Math.min(payload.length, 0x10000)) >= 0) return ARCH_ARM32;
  if (payload.length >= 16) {
    const first = payload.readUInt32LE(0);
    if (
      ((first & 0x9f000000) >>> 0) === 0x90000000 ||
      ((first & 0xfc000000) >>> 0) === 0x94000000 ||
      ((first & 0xfc000000) >>> 0) === 0x14000000 ||
      isAarch64Prologue(first) ||
      ((first & 0xfffffc1f) >>> 0) === 0xd65f0000 ||
      ((first & 0xffc003ff) >>> 0) === 0xd10003ff
    ) {
      return ARCH_AARCH64;
    }
  }
  return ARCH_UNKNOWN;
}

function findOccurrences(payload, text) {
  const needle = Buffer.from(text, 'utf8');
  const out = [];
  let from = 0;
  while (needle.length) {
    const index = payload.indexOf(needle, from);
    if (index < 0) break;
    out.push(index);
    from = index + 1;
  }
  return out;
}

function collectWarningOccurrences(payload) {
  const byOffset = new Map();
  for (const text of AARCH64.warningDisplayTexts) {
    for (const offset of findOccurrences(payload, text)) {
      const previous = byOffset.get(offset);
      if (!previous || text.length > previous.length) byOffset.set(offset, text);
    }
  }
  return [...byOffset.entries()].map(([offset, text]) => ({ offset, text })).sort((a, b) => a.offset - b.offset);
}

function mergeWarningSpans(occurrences) {
  const spans = occurrences
    .map((occ) => ({ start: occ.offset, end: occ.offset + Buffer.byteLength(occ.text, 'utf8'), text: occ.text }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const selected = [];
  for (const span of spans) {
    if (selected.some((item) => item.start <= span.start && span.end <= item.end)) continue;
    selected.push(span);
  }
  return selected;
}

const GUARD_RE = /androidboot\.[A-Za-z0-9_]+/g;
const GUARD_EXTRA = ['verifiedbootstate', 'veritymode', 'androidboot.atm'];

function collectGuardParams(image) {
  const payload = image.payload;
  const text = payload.toString('latin1');
  const result = {};
  let match;
  GUARD_RE.lastIndex = 0;
  while ((match = GUARD_RE.exec(text)) !== null) {
    const token = match[0];
    let value = token;
    const end = match.index + token.length;
    if (text[end] === '=') {
      let stop = text.indexOf('\0', end);
      if (stop < 0) stop = Math.min(text.length, end + 128);
      value = text.slice(match.index, stop);
    }
    const list = result[token] || (result[token] = []);
    if (list.length < 50) list.push(`0x${(image.payloadOffset + match.index).toString(16)}: ${value}`);
  }
  for (const literal of GUARD_EXTRA) {
    let from = 0;
    while (true) {
      const index = text.indexOf(literal, from);
      if (index < 0) break;
      const list = result[literal] || (result[literal] = []);
      if (list.length < 50) list.push(`0x${(image.payloadOffset + index).toString(16)}: ${literal}`);
      from = index + 1;
    }
  }
  return result;
}

function guardSignature(payload) {
  const signature = { 'androidboot.': countBuffer(payload, 'androidboot.') };
  for (const literal of GUARD_EXTRA) signature[literal] = countBuffer(payload, literal);
  return signature;
}

function countBuffer(payload, text) {
  const needle = Buffer.from(text, 'latin1');
  let count = 0;
  let from = 0;
  while (needle.length) {
    const index = payload.indexOf(needle, from);
    if (index < 0) break;
    count++;
    from = index + 1;
  }
  return count;
}

// ---------------------------------------------------------------------------
// AArch64 scanning
// ---------------------------------------------------------------------------

function stringRefsAarch64(payload, occurrenceMap) {
  const refs = [];
  const callers = new Map();
  const adrpPages = new Map();
  for (let pc = 0; pc + 4 <= payload.length; pc += 4) {
    const insn = payload.readUInt32LE(pc);
    const adrp = decodeAdrp(insn, pc);
    if (adrp) {
      adrpPages.set(adrp.rd, adrp.page);
      continue;
    }
    const bl = decodeBl(insn, pc);
    if (bl !== null) {
      callers.set(bl, (callers.get(bl) || 0) + 1);
      continue;
    }
    const add = decodeAddImm(insn);
    if (add && adrpPages.has(add.rn)) {
      const base = adrpPages.get(add.rn);
      const target = (base + add.imm) >>> 0;
      let text = occurrenceMap.get(target);
      if (!text) {
        for (let delta = 1; delta <= AARCH64.refDeltaMax; delta++) {
          text = occurrenceMap.get(target - delta);
          if (text) break;
        }
      }
      if (text) refs.push({ address: pc, target, text });
      adrpPages.delete(add.rd);
    }
  }
  return { refs, callers };
}

function findFunctionStart(payload, refAddress, maxBacktrack) {
  let address = refAddress & ~3;
  const limit = Math.max(0, address - maxBacktrack);
  while (address >= limit) {
    if (address + PATCH_AARCH64.length <= payload.length && payload.subarray(address, address + PATCH_AARCH64.length).equals(PATCH_AARCH64)) {
      return { start: address, patched: true };
    }
    if (address >= 4 && address - 4 + PATCH_AARCH64.length <= payload.length && payload.subarray(address - 4, address - 4 + PATCH_AARCH64.length).equals(PATCH_AARCH64)) {
      return { start: address - 4, patched: true };
    }
    if (address + 4 <= payload.length) {
      const word = payload.readUInt32LE(address);
      if (isAarch64Prologue(word)) return { start: address, patched: false };
      if (isTerminal(word)) return null;
    }
    address -= 4;
  }
  return null;
}

function groupRefsByFunction(payload, refs) {
  const groups = new Map();
  const patchedStarts = new Set();
  let unmatched = 0;
  for (const ref of refs) {
    const located = findFunctionStart(payload, ref.address, AARCH64.maxBacktrack);
    if (!located) {
      unmatched++;
      continue;
    }
    const list = groups.get(located.start) || [];
    list.push(ref);
    groups.set(located.start, list);
    if (located.patched) patchedStarts.add(located.start);
  }
  for (const list of groups.values()) list.sort((a, b) => a.address - b.address);
  return { groups, patchedStarts, unmatched };
}

function functionFeatures(payload, start, end) {
  const headLines = [];
  const tailLines = [];
  const cmpChain = [];
  const delayValues = [];
  const registers = new Map();
  let count = 0;
  for (let pc = start; pc + 4 <= end; pc += 4) {
    if (++count > 4096) break;
    const insn = payload.readUInt32LE(pc);
    const line = `0x${pc.toString(16)}: ${formatInstruction(insn, pc)}`;
    if (headLines.length < 6) headLines.push(line);
    tailLines.push(line);
    if (tailLines.length > 4) tailLines.shift();

    const cmp = decodeCmp(insn);
    if (cmp) cmpChain.push({ reg: cmp.reg, imm: cmp.imm, address: pc });

    const movz = decodeMovz(insn);
    if (movz) {
      registers.set(movz.rd, movz.value);
      if (AARCH64.delayConstants.has(movz.value)) delayValues.push({ value: movz.value, address: pc, line });
      continue;
    }
    const movk = decodeMovk(insn);
    if (movk) {
      const previous = registers.get(movk.rd) || 0;
      const value = ((previous & ~(0xffff << movk.shift)) | ((movk.imm & 0xffff) << movk.shift)) >>> 0;
      registers.set(movk.rd, value);
      if (AARCH64.delayConstants.has(value)) delayValues.push({ value, address: pc, line });
    }
  }
  return { headLines, tailLines, cmpChain, delayValues, instructionCount: count };
}

function containsAny(texts, tokens) {
  const lowered = texts.map((text) => text.toLowerCase());
  return tokens.some((token) => lowered.some((text) => text.includes(token)));
}

function buildAarch64Evidence(image, funcStart, refs, features, delay, delayCount, callers, nextStart) {
  const base = image.payloadOffset;
  const evidence = [`函数入口：文件 0x${(base + funcStart).toString(16)}（payload +0x${funcStart.toString(16)}）`];
  for (const line of features.headLines.slice(0, 4)) evidence.push(`函数头反汇编 ${line}`);
  for (const ref of refs.slice(0, 8)) {
    const text = ref.text.replace(/\n/g, ' ').slice(0, 48);
    evidence.push(`字符串引用：${JSON.stringify(text)}（payload +0x${ref.target.toString(16)}，引用指令 payload +0x${ref.address.toString(16)}）`);
  }
  if (features.cmpChain.length) {
    evidence.push(`状态比较链：${features.cmpChain.slice(0, 6).map((item) => `cmp ${item.reg},#${item.imm}`).join(' / ')}`);
  }
  if (delay !== null) {
    const total = delay * Math.max(1, delayCount);
    evidence.push(`延时常量：${Math.max(1, delayCount)} × ${delay.toLocaleString('en-US')} µs = ${total.toLocaleString('en-US')} µs（约 ${(total / 1e6).toFixed(1)} 秒）`);
  }
  if (features.tailLines.length) evidence.push(`函数尾部反汇编 ${features.tailLines[features.tailLines.length - 1]}`);
  evidence.push(`调用者数量：${callers}`);
  if (nextStart !== null) evidence.push(`函数区间：payload +0x${funcStart.toString(16)} .. +0x${nextStart.toString(16)}`);
  return evidence;
}

function scanAarch64(image, notes) {
  const payload = image.payload;
  const base = image.payloadOffset;
  const occurrences = collectWarningOccurrences(payload);
  const occurrenceMap = new Map();
  for (const occ of occurrences) occurrenceMap.set(occ.offset, occ.text);
  if (!occurrenceMap.size) {
    notes.push('未找到已知的 LK 警告字符串（Orange/Red/dm-verity 等），无法启发式定位警告函数');
    return { findings: [], patchedCandidates: [], refCount: 0 };
  }
  const { refs, callers } = stringRefsAarch64(payload, occurrenceMap);
  if (!refs.length) {
    notes.push('找到警告字符串，但未找到 adrp+add 引用它们的代码（可能已清除引用或厂商定制）');
    return { findings: [], patchedCandidates: [], refCount: 0 };
  }
  const { groups, patchedStarts, unmatched } = groupRefsByFunction(payload, refs);
  if (unmatched) notes.push(`有 ${unmatched} 处警告字符串引用未能定位函数入口`);
  if (!groups.size) {
    notes.push('未能根据字符串引用定位到任何警告函数（fail-safe：不提供自动补丁）');
    return { findings: [], patchedCandidates: [], refCount: refs.length };
  }

  const ordered = [...groups.keys()].sort((a, b) => a - b);
  const findings = [];
  const patchedCandidates = [];
  for (let position = 0; position < ordered.length; position++) {
    const funcStart = ordered[position];
    const groupRefs = groups.get(funcStart);
    const texts = [...new Set(groupRefs.map((ref) => ref.text.replace(/\n/g, ' ')))];
    const nextStart = position + 1 < ordered.length ? ordered[position + 1] : null;
    let windowEnd = nextStart === null ? payload.length : Math.min(payload.length, nextStart);
    windowEnd = Math.min(windowEnd, funcStart + 0x2000);
    const features = functionFeatures(payload, funcStart, windowEnd);

    const delays = features.delayValues.map((item) => item.value);
    let primaryDelay = null;
    for (const candidate of [5000000, 5000, 100000, 200000, 3200000]) {
      if (delays.includes(candidate)) {
        primaryDelay = candidate;
        break;
      }
    }
    const delayCount = primaryDelay === null ? 0 : delays.filter((value) => value === primaryDelay).length;
    const hasOrange = containsAny(texts, AARCH64.orangeTokens);
    const hasRed = containsAny(texts, AARCH64.redTokens);
    const dmTextCount = texts.filter((text) => containsAny([text], AARCH64.dmTokens)).length;
    let category = null;
    let confidence = 0;
    if (hasOrange) {
      const strong = hasRed || (primaryDelay !== null && primaryDelay >= 5000) || features.cmpChain.length >= 2;
      if (strong && hasRed && (primaryDelay === 5000000 || primaryDelay === 5000) && features.cmpChain.length >= 2) {
        category = 'orange_state';
        confidence = AARCH64.confidence.orangeFull;
      } else if (strong) {
        category = 'orange_state';
        confidence = AARCH64.confidence.orange;
      } else {
        category = 'orange_state';
        confidence = AARCH64.confidence.orangeWeak;
      }
    } else if (hasRed && dmTextCount < 2) {
      category = 'red_state';
      confidence = AARCH64.confidence.red;
    } else if (dmTextCount >= 2) {
      category = 'dm_verity';
      const strongDelay = [100000, 200000, 3200000].includes(primaryDelay);
      confidence = strongDelay ? AARCH64.confidence.dmFull : AARCH64.confidence.dm;
    } else if (dmTextCount === 1 && [100000, 200000, 3200000].includes(primaryDelay)) {
      category = 'dm_verity';
      confidence = AARCH64.confidence.dmWeak;
    } else {
      notes.push(`跳过 payload +0x${funcStart.toString(16)} 的函数：引用警告字符串但未匹配警告分发器/Red/dm-verity 结构`);
      continue;
    }
    if (confidence < AARCH64.minConfidence) {
      notes.push(`跳过 payload +0x${funcStart.toString(16)} 的函数：置信度 ${confidence.toFixed(2)} 低于阈值`);
      continue;
    }
    const offset = base + funcStart;
    if (offset + PATCH_AARCH64.length > image.data.length) {
      notes.push(`函数入口 0x${offset.toString(16)} 超出文件范围，已跳过`);
      continue;
    }
    const isPatched = patchedStarts.has(funcStart);
    const evidence = buildAarch64Evidence(image, funcStart, groupRefs, features, primaryDelay, delayCount, callers.get(funcStart) || 0, nextStart);
    if (isPatched) evidence.push('候选入口已是补丁字节 e0 03 1f 2a c0 03 5f d6（mov w0,wzr; ret），该警告函数可能已经打过补丁');
    const finding = {
      category,
      categoryLabel: CATEGORY_LABELS[category],
      displayName: DISPLAY_NAMES[category],
      arch: ARCH_AARCH64,
      kind: 'heuristic',
      offset,
      functionStart: offset,
      before: Buffer.from(image.data.subarray(offset, offset + PATCH_AARCH64.length)),
      after: Buffer.from(PATCH_AARCH64),
      confidence: Math.round(confidence * 100) / 100,
      evidence,
      selected: !isPatched && confidence >= AARCH64.minSelectedConfidence,
      alreadyPatched: isPatched,
    };
    if (isPatched) patchedCandidates.push(finding);
    else findings.push(finding);
  }
  return { findings, patchedCandidates, refCount: refs.length };
}

// ---------------------------------------------------------------------------
// ARM32 scanning
// ---------------------------------------------------------------------------

function scanArm32(image, notes) {
  const payload = image.payload;
  const base = image.payloadOffset;
  const findings = [];
  const seen = new Map();
  for (const rule of ARM32_RULES) {
    const positions = [];
    let index = payload.indexOf(rule.patternBuffer);
    while (index >= 0) {
      positions.push(index);
      index = payload.indexOf(rule.patternBuffer, index + 1);
    }
    const label = rule.description ? `${rule.category}（${rule.description}）` : rule.category;
    if (!positions.length) {
      notes.push(`未命中：${label} 特征码 ${rule.pattern.slice(0, 12)}…`);
      continue;
    }
    const unique = positions.length === 1;
    if (!unique) notes.push(`${label} 特征码命中 ${positions.length} 处（不唯一，需人工确认具体补丁点）`);
    for (const position of positions) {
      const offset = base + position;
      if (position + 4 > payload.length) continue;
      const confidence = unique ? 0.98 : 0.5;
      const existing = seen.get(offset);
      if (existing) {
        if (confidence > existing.confidence) Object.assign(existing, { confidence, selected: unique });
        continue;
      }
      const evidence = [
        `精确特征码命中：${rule.pattern}（payload +0x${position.toString(16)}）`,
        `类别：${rule.category}；引擎：ARM32 Thumb-2 字节匹配`,
        `说明：${rule.description}`,
        `来源：${rule.source}`,
      ];
      if (!unique) evidence.push(`注意：同一特征码在镜像中共命中 ${positions.length} 处，需人工确认后才可应用`);
      const finding = {
        category: rule.category,
        categoryLabel: CATEGORY_LABELS[rule.category],
        displayName: rule.description || DISPLAY_NAMES[rule.category],
        arch: ARCH_ARM32,
        kind: 'signature',
        offset,
        functionStart: offset,
        before: Buffer.from(image.data.subarray(offset, offset + 4)),
        after: Buffer.from(rule.patchBuffer),
        confidence,
        evidence,
        selected: unique,
        alreadyPatched: false,
        vendor: rule.vendor || null,
      };
      seen.set(offset, finding);
      findings.push(finding);
    }
  }
  findings.sort((a, b) => a.offset - b.offset);
  return findings;
}

function detectAlreadyPatchedArm32(image) {
  const payload = image.payload;
  for (const rule of ARM32_RULES) {
    if (rule.patternBuffer.length <= 4) continue;
    const remainder = rule.patternBuffer.subarray(4);
    let index = payload.indexOf(remainder);
    while (index >= 0) {
      if (index >= 4 && payload.subarray(index - 4, index).equals(rule.patchBuffer)) return true;
      index = payload.indexOf(remainder, index + 1);
    }
  }
  return false;
}

function aarch64PatchByteHint(image) {
  const payload = image.payload;
  let count = 0;
  for (let pc = 0; pc + PATCH_AARCH64.length <= payload.length; pc += 4) {
    if (payload.subarray(pc, pc + PATCH_AARCH64.length).equals(PATCH_AARCH64)) count++;
  }
  return count ? `payload 中存在 ${count} 处 mov w0,wzr; ret 字节（AArch64 常见自然函数结尾，不能据此判定已打补丁）` : null;
}

// ---------------------------------------------------------------------------
// Scan / apply / verify
// ---------------------------------------------------------------------------

function scan(image) {
  const arch = detectArch(image);
  const occurrences = collectWarningOccurrences(image.payload);
  const warningStrings = mergeWarningSpans(occurrences).map((span) => ({
    offset: image.payloadOffset + span.start,
    text: span.text,
    length: span.end - span.start,
  }));
  const guardParams = collectGuardParams(image);
  const notes = [];
  let findings = [];
  let patchedCandidates = [];

  if (arch === ARCH_AARCH64) {
    const result = scanAarch64(image, notes);
    findings = result.findings;
    patchedCandidates = result.patchedCandidates;
  } else if (arch === ARCH_ARM32) {
    findings = scanArm32(image, notes);
  } else {
    notes.push('无法识别 LK 架构（既不像 AArch64，也不像 ARM32 Thumb）；本工具不会修改未知架构的镜像（fail-safe）');
  }

  findings.sort((a, b) => a.offset - b.offset || a.category.localeCompare(b.category));
  let alreadyPatched = false;
  let allFindings = findings;
  if (arch === ARCH_AARCH64) {
    if (patchedCandidates.length && !findings.length) {
      alreadyPatched = true;
      allFindings = patchedCandidates;
      notes.push('警告函数入口处已是补丁字节（mov w0,wzr; ret）：该镜像似乎已经打过 LK 警告补丁，无需重复处理');
    } else if (patchedCandidates.length && findings.length) {
      notes.push(`${patchedCandidates.length} 个候选入口已是补丁字节（已跳过），其余 ${findings.length} 个候选正常`);
    } else if (!findings.length) {
      const hint = aarch64PatchByteHint(image);
      if (hint) notes.push(`${hint}；fail-safe：不提供自动补丁`);
    }
  } else if (arch === ARCH_ARM32 && !findings.length && detectAlreadyPatchedArm32(image)) {
    alreadyPatched = true;
    notes.push('特征码剩余字节紧跟补丁字节（movs r0,#0; bx lr）：该镜像似乎已经打过 LK 警告补丁，无需重复处理');
  }

  if ([ARCH_AARCH64, ARCH_ARM32].includes(arch) && !warningStrings.length) {
    notes.push('未在镜像中找到已知警告文本（可能已被清除，或厂商使用了不同的提示文本）');
  }
  if (image.isContainer && image.extMagic !== null && image.extMagic !== LK_EXT_MAGIC) {
    notes.push(`头部扩展 magic=0x${image.extMagic.toString(16).toUpperCase()} 不是常见新版 LK 值 0x58891689，已按通用 MTK 分区镜像处理`);
  }
  if (arch === ARCH_ARM32 && findings.some((item) => item.category === 'fastboot')) {
    notes.push('OPPO Fastboot 解锁补丁来自 lkpatcher：通过改写 oplusreserve 解锁位检查函数强制返回 0；仅适用于匹配该特征码的 ARM32 LK。');
  }

  let verdict;
  if (alreadyPatched) verdict = 'already-patched';
  else if (allFindings.length) verdict = `supported-${arch}`;
  else verdict = 'unsupported';

  return {
    arch,
    findings: allFindings,
    warnings: warningStrings,
    guardParams,
    alreadyPatched,
    verdict,
    notes,
    refCount: 0,
  };
}

function diffRanges(before, after) {
  const ranges = [];
  const common = Math.min(before.length, after.length);
  let start = null;
  for (let i = 0; i < common; i++) {
    if (before[i] !== after[i]) {
      if (start === null) start = i;
    } else if (start !== null) {
      ranges.push([start, i]);
      start = null;
    }
  }
  if (start !== null) ranges.push([start, common]);
  if (before.length !== after.length) ranges.push([common, Math.max(before.length, after.length)]);
  return ranges;
}

function rangeInsideAny([start, end], ranges) {
  return ranges.some(([a, b]) => start >= a && end <= b);
}

function warningRanges(report) {
  return report.warnings.map((warning) => [warning.offset, warning.offset + warning.length]);
}

function applyPatches(image, report, { categories = null, clearWarningText = false, textRanges = null } = {}) {
  let allowed = null;
  if (categories !== null && categories !== undefined) {
    allowed = [...categories];
    const unknown = allowed.filter((item) => !CATEGORIES.includes(item));
    if (unknown.length) throw new LkError(`未知补丁类别：${unknown.join(', ')}`, 'BAD_CATEGORY');
  }
  const data = Buffer.from(image.data);
  const changes = [];
  const patchRanges = [];
  for (const finding of report.findings) {
    if (!finding.selected) continue;
    if (allowed && !allowed.includes(finding.category)) continue;
    const start = finding.offset;
    const end = start + finding.after.length;
    if (start < image.payloadOffset || end > data.length) throw new LkError(`补丁位置越界：0x${start.toString(16)}`, 'OUT_OF_RANGE');
    const current = data.subarray(start, end);
    if (current.equals(finding.after)) {
      changes.push(`跳过 ${finding.category} @0x${start.toString(16)}：已经是补丁状态`);
      continue;
    }
    if (!current.equals(finding.before)) {
      throw new LkError(`补丁点 0x${start.toString(16)} 的当前字节 ${current.toString('hex')} 与扫描结果 ${finding.before.toString('hex')} 不一致，请重新扫描`, 'STALE_SCAN');
    }
    finding.after.copy(data, start);
    patchRanges.push([start, end]);
    changes.push(`${finding.category} @0x${start.toString(16)}：${finding.before.toString('hex')} -> ${finding.after.toString('hex')}`);
  }

  const clearedRanges = [];
  if (clearWarningText) {
    const ranges = textRanges || warningRanges(report);
    if (!ranges.length) changes.push('未找到可清空的警告文本区间（已跳过）');
    for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
      if (start < image.payloadOffset || end > data.length || end <= start) throw new LkError(`警告文本区间越界：0x${start.toString(16)}`, 'OUT_OF_RANGE');
      if (patchRanges.some(([a, b]) => !(end <= a || start >= b))) throw new LkError('警告文本区间与补丁区间重叠，已拒绝', 'OVERLAP');
      const current = data.subarray(start, end);
      if (!current.toString('latin1').replace(/\0/g, '').length) continue;
      data.fill(0, start, end);
      clearedRanges.push([start, end]);
      changes.push(`warning_text @0x${start.toString(16)}：清空 ${end - start} 字节警告文本`);
    }
  }

  if (image.isContainer && !data.subarray(0, HEADER_SIZE).equals(image.header)) {
    throw new LkError('补丁意外改动了前 0x200 字节 MTK 头，已拒绝', 'HEADER_CHANGED');
  }
  const beforeGuard = guardSignature(image.payload);
  const afterGuard = guardSignature(data.subarray(image.payloadOffset, image.payloadOffset + image.payload.length));
  const guardDiff = Object.keys({ ...beforeGuard, ...afterGuard }).filter((key) => beforeGuard[key] !== afterGuard[key]);
  if (guardDiff.length) {
    throw new LkError(`补丁会改变内核启动参数出现次数（${guardDiff.join(', ')}），已拒绝`, 'GUARD_CHANGED');
  }
  return { data, changes, patchRanges, clearedRanges };
}

function disasmPatched(arch, start) {
  if (arch === ARCH_AARCH64) return [`0x${start.toString(16)}: mov w0, wzr`, `0x${(start + 4).toString(16)}: ret`];
  return [`0x${start.toString(16)}: movs r0, #0`, `0x${(start + 2).toString(16)}: bx lr`];
}

function verifyPatch(image, newData, report) {
  const sameSize = newData.length === image.data.length;
  const headerSame = !image.isContainer || (sameSize && newData.subarray(0, HEADER_SIZE).equals(image.header));
  const newPayload = sameSize ? newData.subarray(image.payloadOffset, image.payloadOffset + image.payload.length) : Buffer.alloc(0);
  const guardCountsSame = sameSize && JSON.stringify(guardSignature(image.payload)) === JSON.stringify(guardSignature(newPayload));
  const changed = sameSize ? diffRanges(image.data, newData) : [];
  const expected = [...report.findings.filter((item) => item.selected).map((item) => [item.offset, item.offset + item.after.length]), ...warningRanges(report)];
  const unexpected = changed.filter((range) => !rangeInsideAny(range, expected));
  const instructionChecks = [];
  const disasmAfter = [];
  let appliedCount = 0;
  for (const finding of report.findings) {
    if (!finding.selected) continue;
    const start = finding.offset;
    const end = start + finding.after.length;
    if (end > newData.length) {
      instructionChecks.push(false);
      continue;
    }
    const current = newData.subarray(start, end);
    if (current.equals(finding.before)) continue;
    appliedCount++;
    const byteOk = current.equals(finding.after);
    instructionChecks.push(byteOk);
    if (byteOk) disasmAfter.push(...disasmPatched(report.arch, start));
  }
  const residualWarnings = collectWarningOccurrences(newPayload).length;
  const patchOk = Boolean(sameSize && headerSame && guardCountsSame && !unexpected.length && instructionChecks.every(Boolean));
  return {
    sizeSame: sameSize,
    headerSame,
    guardCountsSame,
    changedRanges: changed,
    disasmAfter,
    residualWarnings,
    patchOk,
    arch: report.arch,
    patchCount: instructionChecks.length,
    appliedCount,
    instructionChecks,
    expectedRanges: expected,
    unexpectedChanges: unexpected,
    sha256Before: image.sha256,
    sha256After: sha256(newData),
  };
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------

function backupPath(filePath) {
  const parsed = path.parse(filePath);
  return path.join(parsed.dir, `${parsed.name}_original_backup${parsed.ext}`);
}

function patchedPath(filePath) {
  const parsed = path.parse(filePath);
  return path.join(parsed.dir, `${parsed.name}_patched${parsed.ext}`);
}

function uniquePath(candidate) {
  if (!fs.existsSync(candidate)) return candidate;
  const parsed = path.parse(candidate);
  for (let i = 2; i < 1000; i++) {
    const next = path.join(parsed.dir, `${parsed.name}_${i}${parsed.ext}`);
    if (!fs.existsSync(next)) return next;
  }
  throw new LkError('无法生成唯一的备份文件名', 'BACKUP');
}

function saveBackup(image, backupDir = null) {
  if (!image.path) throw new LkError('当前镜像没有源文件路径，无法生成备份', 'NO_PATH');
  let target = backupDir ? path.join(backupDir, path.basename(backupPath(image.path))) : backupPath(image.path);
  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target);
    if (existing.equals(image.data)) return target;
    target = uniquePath(target);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, image.data);
  return target;
}

function findSiblingSlots(filePath) {
  const dir = path.dirname(filePath);
  const self = path.basename(filePath).toLowerCase();
  const re = /^lk(?:[_-]?[ab2])?\.(img|bin)$/i;
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.toLowerCase() !== self && re.test(name))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

module.exports = {
  MTK_MAGIC,
  LK_EXT_MAGIC,
  HEADER_SIZE,
  ARCH_ARM32,
  ARCH_AARCH64,
  ARCH_UNKNOWN,
  PATCH_ARM32,
  PATCH_AARCH64,
  CATEGORIES,
  CATEGORY_LABELS,
  LkError,
  parseLkImage,
  detectArch,
  scan,
  applyPatches,
  verifyPatch,
  diffRanges,
  backupPath,
  patchedPath,
  saveBackup,
  findSiblingSlots,
  // exported for tests / evidence
  decodeAdrp,
  decodeAddImm,
  decodeBl,
  decodeMovz,
  decodeMovk,
  decodeCmp,
  formatInstruction,
  guardSignature,
  collectWarningOccurrences,
  aarch64PrologueOffsets,
};
