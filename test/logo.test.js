'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const { buildLogoBytes, thumbnailRGBA, zlib: helperZlib } = require('./support/helpers');
const { LogoSize, SizeDB } = require('../src/core/sizes');
const { parseLogo, serializeLogo, summarize, replaceBlock, assignBlockSize, blockToRGBA, blockThumbnail, defaultHeader, HEADER_SIZE } = require('../src/core/logo');
const { encodeFromRGBA, decodeToRGBA } = require('../src/core/pixel');

test('logo container round-trips untouched blocks byte-for-byte', () => {
  const sizeA = new LogoSize(38, 54, 4);
  const sizeB = new LogoSize(135, 1, 4);
  const rawA = encodeFromRGBA(thumbnailRGBA(38, 54, [20, 90, 180]), sizeA);
  const rawB = encodeFromRGBA(thumbnailRGBA(135, 1, [180, 60, 20]), sizeB);
  const compressedA = zlib.deflateSync(rawA);
  const compressedB = zlib.deflateSync(rawB);
  const unknown = zlib.deflateSync(Buffer.from([1, 2, 3, 4, 5, 6]));
  const file = buildLogoBytes([compressedA, compressedB, unknown]);
  const db = new SizeDB([sizeA, sizeB]);

  const parsed = parseLogo(file, { db });
  assert.equal(parsed.mode, 'block-table');
  assert.equal(parsed.tag, 'LOGO');
  assert.equal(parsed.blocks.length, 3);
  assert.equal(parsed.blocks[0].kind, 'image');
  assert.equal(parsed.blocks[0].size.toString(), '38x54x4');
  assert.equal(parsed.blocks[1].size.toString(), '135x1x4');
  assert.equal(parsed.blocks[2].kind, 'binary');
  assert.equal(parsed.blocks[2].pending, true);

  const out = serializeLogo(parsed);
  assert.deepEqual(out, file);
  assert.deepEqual(parsed.blocks[0].raw, rawA);
  assert.deepEqual(parsed.blocks[1].raw, rawB);
});

test('modified image block is re-encoded and untouched compressed streams survive', () => {
  const sizeA = new LogoSize(38, 54, 4);
  const sizeB = new LogoSize(48, 54, 4);
  const compressedA = zlib.deflateSync(encodeFromRGBA(thumbnailRGBA(38, 54, [1, 2, 3]), sizeA));
  const compressedB = zlib.deflateSync(encodeFromRGBA(thumbnailRGBA(48, 54, [9, 8, 7]), sizeB));
  const file = buildLogoBytes([compressedA, compressedB]);
  const db = new SizeDB([sizeA, sizeB]);
  const parsed = parseLogo(file, { db });

  const replacement = thumbnailRGBA(38, 54, [250, 10, 10]);
  replaceBlock(parsed, 0, replacement, sizeA);
  const out = serializeLogo(parsed);
  assert.equal(out.readUInt32LE(4), out.length - HEADER_SIZE);

  const reparsed = parseLogo(out, { db });
  assert.equal(reparsed.blocks[0].kind, 'image');
  assert.deepEqual(reparsed.blocks[0].raw, encodeFromRGBA(replacement, sizeA));
  assert.deepEqual(reparsed.blocks[1].compressed, compressedB);
  assert.equal(summarize(parsed).modifiedCount, 1);
});

test('padding to a partition size uses the requested byte', () => {
  const size = new LogoSize(38, 54, 4);
  const compressed = zlib.deflateSync(encodeFromRGBA(thumbnailRGBA(38, 54), size));
  const file = buildLogoBytes([compressed]);
  const parsed = parseLogo(file, { db: new SizeDB([size]) });
  const target = file.length + 128;
  const padded = serializeLogo(parsed, { padTo: target, padByte: 0xff });
  assert.equal(padded.length, target);
  assert.equal(padded.subarray(-128).every((byte) => byte === 0xff), true);
  assert.throws(() => serializeLogo(parsed, { padTo: file.length - 1 }), /小于实际镜像大小/);
});

test('unknown-size block can be assigned a layout and keeps its compressed stream', () => {
  const custom = new LogoSize(4, 2, 4);
  const raw = thumbnailRGBA(4, 2, [11, 22, 33]);
  const block = encodeFromRGBA(raw, custom);
  const compressed = zlib.deflateSync(block);
  const file = buildLogoBytes([compressed]);
  const db = new SizeDB([custom]);
  const parsed = parseLogo(file, { db: new SizeDB([]) });
  assert.equal(parsed.blocks[0].pending, true);

  assignBlockSize(parsed, 0, custom);
  assert.equal(parsed.blocks[0].kind, 'image');
  assert.equal(parsed.blocks[0].size.toString(), '4x2x4');
  const out = serializeLogo(parsed);
  assert.deepEqual(out, file);
  assert.deepEqual(blockToRGBA(parsed.blocks[0]), raw);
});

test('unknown-size blocks auto-match a sibling size and stay previewable', () => {
  const known = new LogoSize(38, 54, 4);
  const rawKnown = encodeFromRGBA(thumbnailRGBA(38, 54, [30, 90, 200]), known);
  const unknown = new LogoSize(38, 54, 2);
  const rawUnknown = Buffer.alloc(unknown.key, 0x5a);
  const file = buildLogoBytes([zlib.deflateSync(rawKnown), zlib.deflateSync(rawUnknown)]);
  const parsed = parseLogo(file, { db: new SizeDB([known]) });
  assert.equal(parsed.blocks[0].kind, 'image');
  assert.equal(parsed.blocks[1].kind, 'image');
  assert.equal(parsed.blocks[1].size.toString(), '38x54x2');
  assert.equal(parsed.blocks[1].autoSize, true);
  assert.equal(parsed.blocks[1].pending, true);
  assert.deepEqual(blockToRGBA(parsed.blocks[1]), decodeToRGBA(rawUnknown, unknown));
  assert.deepEqual(serializeLogo(parsed), file);
});

test('identical unknown lengths reuse the first inferred layout', () => {
  const raw = Buffer.alloc(100 * 100 * 4, 0x33);
  const file = buildLogoBytes([zlib.deflateSync(raw), zlib.deflateSync(raw)]);
  const parsed = parseLogo(file, { db: new SizeDB([]) });
  assert.equal(parsed.blocks[0].kind, 'image');
  assert.equal(parsed.blocks[1].kind, 'image');
  assert.equal(parsed.blocks[0].autoSize, true);
  assert.equal(parsed.blocks[1].autoSize, true);
  assert.equal(parsed.blocks[0].size.toString(), parsed.blocks[1].size.toString());
  assert.ok(parsed.blocks[0].size.width >= 8 && parsed.blocks[0].size.height >= 8);
});

test('240x320x4 vertical BGRA is preferred over 320x480x2 for 307200 bytes', () => {
  const length = 240 * 320 * 4;
  assert.equal(length, 320 * 480 * 2);
  const raw = Buffer.alloc(length);
  for (let i = 0; i < length; i += 4) {
    raw[i] = i & 0xff;
    raw[i + 1] = (i >> 8) & 0xff;
    raw[i + 2] = (i >> 16) & 0xff;
    raw[i + 3] = 255;
  }
  const compressed = zlib.deflateSync(raw);
  const file = buildLogoBytes([compressed]);
  const parsed = parseLogo(file);
  assert.equal(parsed.blocks[0].kind, 'image');
  assert.equal(parsed.blocks[0].size.toString(), '240x320x4');
  assert.equal(parsed.blocks[0].size.colorDepth, 4);

  const random = Buffer.alloc(length);
  for (let i = 0; i < length; i++) random[i] = (i * 37) & 0xff;
  const parsedRandom = parseLogo(buildLogoBytes([zlib.deflateSync(random)]));
  assert.equal(parsedRandom.blocks[0].size.toString(), '320x480x2');
});

test('raw MTK container (tag LK) is preserved opaquely', () => {
  const payload = Buffer.alloc(4096);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 13) & 0xff;
  const header = defaultHeader('LK');
  header.writeUInt32LE(payload.length, 4);
  const file = Buffer.concat([header, payload]);
  const parsed = parseLogo(file);
  assert.equal(parsed.mode, 'raw');
  assert.equal(parsed.blocks.length, 1);
  assert.equal(parsed.blocks[0].rawContainer, true);
  assert.deepEqual(serializeLogo(parsed), file);
});

test('thumbnails are bounded and non-empty', () => {
  const size = new LogoSize(38, 54, 4);
  const raw = encodeFromRGBA(thumbnailRGBA(38, 54), size);
  const file = buildLogoBytes([zlib.deflateSync(raw)]);
  const parsed = parseLogo(file, { db: new SizeDB([size]) });
  const thumb = blockThumbnail(parsed.blocks[0], 64, 64);
  assert.ok(thumb.width <= 64 && thumb.height <= 64);
  assert.equal(thumb.data.length, thumb.width * thumb.height * 4);
});
