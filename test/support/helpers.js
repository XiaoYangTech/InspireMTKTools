'use strict';

const zlib = require('node:zlib');
const { defaultHeader, HEADER_SIZE, MAGIC } = require('../../src/core/logo');

function buildLogoBytes(blocks, { tag = 'LOGO', header = null, trailing = Buffer.alloc(0) } = {}) {
  const base = header ? Buffer.from(header) : defaultHeader(tag);
  const count = blocks.length;
  const dataLen = 8 + 4 * count + blocks.reduce((sum, block) => sum + block.length, 0);
  base.writeUInt32LE(MAGIC, 0);
  base.writeUInt32LE(dataLen, 4);
  const table = Buffer.alloc(4 * count);
  let running = 8 + 4 * count;
  for (let i = 0; i < count; i++) {
    table.writeUInt32LE(running, i * 4);
    running += blocks[i].length;
  }
  const head = Buffer.alloc(8);
  head.writeUInt32LE(count, 0);
  head.writeUInt32LE(dataLen, 4);
  return Buffer.concat([base, head, table, ...blocks, trailing]);
}

function thumbnailRGBA(width, height, color = [30, 120, 210]) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      rgba[p] = (color[0] + x * 6) & 0xff;
      rgba[p + 1] = (color[1] + y * 4) & 0xff;
      rgba[p + 2] = color[2];
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

// AArch64 encoders for synthetic tests.
function stpPre(imm) {
  const imm7 = (imm / 8) & 0x7f;
  return (0xa9800000 | (imm7 << 15) | (30 << 10) | (31 << 5) | 29) >>> 0;
}
function adrp(rd, immPages) {
  const imm = immPages;
  const immhi = (imm >> 2) & 0x7ffff;
  const immlo = imm & 3;
  return (0x90000000 | (immlo << 29) | (immhi << 5) | rd) >>> 0;
}
function addImm(rd, rn, imm) {
  return (0x91000000 | ((imm & 0xfff) << 10) | (rn << 5) | rd) >>> 0;
}
function cmpImm(reg, imm) {
  return (0x71000000 | ((imm & 0xfff) << 10) | (reg << 5) | 31) >>> 0;
}
function movz(rd, imm16) {
  return (0x52800000 | ((imm16 & 0xffff) << 5) | rd) >>> 0;
}
function movk(rd, imm16, shift) {
  return (0x72800000 | (((shift / 16) & 3) << 21) | ((imm16 & 0xffff) << 5) | rd) >>> 0;
}
const RET = 0xd65f03c0;

function mtkContainer(payload, { tag = 'LK', extMagic = 0x58891689 } = {}) {
  const header = Buffer.alloc(HEADER_SIZE, 0xff);
  header.writeUInt32LE(MAGIC, 0);
  header.writeUInt32LE(payload.length, 4);
  header.write(tag.padEnd(8, '\0').slice(0, 8), 8, 8, 'latin1');
  if (extMagic !== null) header.writeUInt32LE(extMagic, 0x30);
  return Buffer.concat([header, payload]);
}

/**
 * Two warning functions:
 *  0x1000: Orange + Red dispatcher, 5 s delay, cmp 1/3/2
 *  0x1400: dm-verity warning, 100,000 us delay
 */
function buildAarch64Lk({ guard = true } = {}) {
  const payload = Buffer.alloc(0x3000, 0);
  const writeFn = (offset, refs, delayLow, delayHigh, cmps) => {
    const words = [stpPre(-0x20)];
    refs.forEach((ref, index) => {
      words.push(adrp(index, 1), addImm(index, index, ref.add));
    });
    if (cmps) for (const value of cmps) words.push(cmpImm(8, value));
    words.push(movz(0, delayLow), movk(0, delayHigh, 16), RET);
    words.forEach((word, index) => payload.writeUInt32LE(word, offset + index * 4));
  };
  writeFn(0x1000, [{ add: 0 }, { add: 0x20 }], 0x4b40, 0x4c, [1, 3, 2]);
  writeFn(0x1400, [{ add: 0x60 }, { add: 0x80 }], 0x86a0, 1, null);
  Buffer.from('Orange State\0', 'utf8').copy(payload, 0x2000);
  Buffer.from('Red State\0', 'utf8').copy(payload, 0x2020);
  Buffer.from('dm-verity corruption\0', 'utf8').copy(payload, 0x2060);
  Buffer.from('Your device is corrupt.\0', 'utf8').copy(payload, 0x2080);
  if (guard) Buffer.from('androidboot.verifiedbootstate=orange\0', 'utf8').copy(payload, 0x2200);
  return mtkContainer(payload);
}

function buildArm32Lk() {
  const payload = Buffer.alloc(0x2000, 0);
  Buffer.from('2de9f04fadf5ac5d', 'hex').copy(payload, 0x100); // lkpatcher fastboot
  Buffer.from('08b50a4b7b441b681b68022b', 'hex').copy(payload, 0x200); // orange
  Buffer.from('022800d0704738b53224e0f7', 'hex').copy(payload, 0x300); // dm-verity
  Buffer.from('f0b5002489b0', 'hex').copy(payload, 0x400); // red
  Buffer.from('androidboot.verifiedbootstate=orange\0', 'utf8').copy(payload, 0x600);
  return mtkContainer(payload);
}

module.exports = {
  buildLogoBytes,
  thumbnailRGBA,
  mtkContainer,
  buildAarch64Lk,
  buildArm32Lk,
  zlib,
  stpPre,
  adrp,
  addImm,
  cmpImm,
  movz,
  movk,
  RET,
};
