'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { LogoSize, SizeDB, defaultSizeDB, inferBootLogoSize, alphaValidity } = require('../src/core/sizes');

test('built-in size table resolves common layouts', () => {
  const db = defaultSizeDB();
  assert.ok(db.sizes.length >= 49);
  assert.equal(db.resolve(540 * 960 * 4, Buffer.alloc(540 * 960 * 4), []).size.toString(), '540x960x4');
  assert.equal(db.resolve(38 * 54 * 4, Buffer.alloc(38 * 54 * 4), []).size.toString(), '38x54x4');
  assert.equal(db.resolve(135 * 1 * 4, Buffer.alloc(135 * 4), []).size.toString(), '135x1x4');
});

test('alpha bytes disambiguate 307200-byte layouts', () => {
  const length = 307200;
  const opaque = Buffer.alloc(length);
  for (let i = 0; i < length; i += 4) opaque[i + 3] = 255;
  assert.equal(alphaValidity(opaque, length), 1);
  assert.equal(defaultSizeDB().resolve(length, opaque, []).size.toString(), '240x320x4');

  const transparent = Buffer.from(opaque);
  for (let i = 3; i < length; i += 8) transparent[i] = 0;
  assert.ok(alphaValidity(transparent, length) > 0.9);
  assert.equal(defaultSizeDB().resolve(length, transparent, []).size.toString(), '240x320x4');

  const rgb = Buffer.alloc(length);
  for (let i = 0; i < length; i++) rgb[i] = (i * 73) & 0xff;
  assert.ok(alphaValidity(rgb, length) < 0.2);
  assert.equal(defaultSizeDB().resolve(length, rgb, []).size.toString(), '320x480x2');
});

test('unknown lengths are reported and get factor-pair candidates', () => {
  const db = defaultSizeDB();
  const length = 123456;
  assert.equal(db.resolve(length, Buffer.alloc(length), []).size, null);
  const candidates = db.candidates(length);
  assert.ok(candidates.length > 0);
  assert.ok(candidates.every((candidate) => candidate.size.key === length));
});

test('neighbour layouts win ambiguous exact matches', () => {
  const db = new SizeDB([new LogoSize(100, 100, 2), new LogoSize(50, 200, 2)]);
  const raw = Buffer.alloc(20000, 1);
  assert.equal(db.resolve(20000, raw, [new LogoSize(50, 200, 2)]).size.toString(), '50x200x2');
});

test('boot_logo size inference', () => {
  assert.equal(inferBootLogoSize(240 * 320 * 2).toString(), '240x320x2');
  assert.equal(inferBootLogoSize(320 * 480 * 2).toString(), '320x480x2');
  assert.throws(() => inferBootLogoSize(3), /不是偶数/);
  assert.throws(() => inferBootLogoSize(0), /为空/);
});

test('LogoSize parsing and keys', () => {
  assert.equal(LogoSize.parse('540x960x4').toString(), '540x960x4');
  assert.equal(LogoSize.parse('540*960').colorDepth, 2);
  assert.equal(LogoSize.parse('240x320x4').key, 307200);
  assert.throws(() => LogoSize.parse('0x320x2'));
  assert.throws(() => new LogoSize(10, 10, 3));
});
