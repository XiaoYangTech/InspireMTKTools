'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readBootLogo, writeBootLogo } = require('../src/core/bootlogo');
const { decodeToRGBA, encodeFromRGBA, rgb565ToRgb888, rgb888ToRgb565 } = require('../src/core/pixel');
const { LogoSize } = require('../src/core/sizes');

test('boot_logo round-trips RGB565 bytes', () => {
  const width = 240;
  const height = 320;
  const size = new LogoSize(width, height, 2);
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = (i * 3) & 0xff;
    rgba[i * 4 + 1] = (i * 5) & 0xff;
    rgba[i * 4 + 2] = (i * 7) & 0xff;
    rgba[i * 4 + 3] = 255;
  }
  const raw = writeBootLogo(rgba, width, height);
  assert.equal(raw.length, size.key);
  const parsed = readBootLogo(raw);
  assert.equal(parsed.size.toString(), '240x320x2');
  assert.deepEqual(parsed.rgba, decodeToRGBA(raw, size));
});

test('RGB565 helpers use the original linear scaling', () => {
  assert.deepEqual(rgb565ToRgb888(0xf800), [248, 0, 0]);
  assert.deepEqual(rgb565ToRgb888(0x07e0), [0, 252, 0]);
  assert.deepEqual(rgb565ToRgb888(0x001f), [0, 0, 248]);
  assert.deepEqual(rgb565ToRgb888(0x8410), [128, 128, 128]);
  assert.equal(rgb888ToRgb565(248, 0, 0), 0xf800);
  assert.equal(rgb888ToRgb565(255, 255, 255), 0xffff);
});

test('pixel conversion is stable for the whole RGB565 value range', () => {
  const size = new LogoSize(256, 256, 2);
  const raw = Buffer.alloc(256 * 256 * 2);
  for (let i = 0; i < 256 * 256; i++) raw.writeUInt16LE(i, i * 2);
  const rgba = decodeToRGBA(raw, size);
  assert.deepEqual(encodeFromRGBA(rgba, size), raw);
});

test('BGRA encode/decode preserves alpha', () => {
  const size = new LogoSize(2, 1, 4);
  const rgba = Buffer.from([10, 20, 30, 40, 200, 210, 220, 230]);
  const raw = encodeFromRGBA(rgba, size);
  assert.deepEqual(raw, Buffer.from([30, 20, 10, 40, 220, 210, 200, 230]));
  assert.deepEqual(decodeToRGBA(raw, size), rgba);
});
