'use strict';

/**
 * Pixel format conversion for MTK logo images.
 *
 * bpp=2: little-endian u16 RGB565, no row padding.
 * bpp=4: .NET Format32bppArgb bytes, i.e. B,G,R,A per pixel.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** @typedef {{width:number,height:number,colorDepth:number,key:number}} SizeLike */

function assertSize(size) {
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height)) {
    throw new TypeError('size must have integer width/height');
  }
  if (![2, 4].includes(size.colorDepth)) {
    throw new RangeError('color depth must be 2 (RGB565) or 4 (BGRA8888)');
  }
}

/**
 * Decode a raw block into tightly packed RGBA.
 * @param {Buffer|Uint8Array} raw
 * @param {SizeLike} size
 * @returns {Buffer}
 */
function decodeToRGBA(raw, size) {
  assertSize(size);
  const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const expected = size.width * size.height * size.colorDepth;
  if (data.length !== expected) {
    throw new RangeError(`raw length ${data.length} does not match ${size.width}x${size.height}x${size.colorDepth} (${expected})`);
  }
  const pixels = size.width * size.height;
  const out = Buffer.allocUnsafe(pixels * 4);
  if (size.colorDepth === 4) {
    // File order is B,G,R,A -> swap to R,G,B,A.
    for (let i = 0; i < pixels; i++) {
      const p = i * 4;
      out[p] = data[p + 2];
      out[p + 1] = data[p + 1];
      out[p + 2] = data[p];
      out[p + 3] = data[p + 3];
    }
    return out;
  }
  for (let i = 0; i < pixels; i++) {
    const value = data.readUInt16LE(i * 2);
    const p = i * 4;
    out[p] = ((value >> 11) & 0x1f) << 3;
    out[p + 1] = ((value >> 5) & 0x3f) << 2;
    out[p + 2] = (value & 0x1f) << 3;
    out[p + 3] = 0xff;
  }
  return out;
}

/**
 * Encode tightly packed RGBA into a logo block (BGRA or RGB565).
 * @param {Buffer|Uint8Array} rgba
 * @param {SizeLike} size
 * @returns {Buffer}
 */
function encodeFromRGBA(rgba, size) {
  assertSize(size);
  const data = Buffer.isBuffer(rgba) ? rgba : Buffer.from(rgba);
  const count = size.width * size.height;
  if (data.length !== count * 4) {
    throw new RangeError(`RGBA length ${data.length} does not match ${size.width}x${size.height}`);
  }
  if (size.colorDepth === 4) {
    const out = Buffer.allocUnsafe(count * 4);
    for (let i = 0; i < count; i++) {
      const p = i * 4;
      out[p] = data[p + 2];
      out[p + 1] = data[p + 1];
      out[p + 2] = data[p];
      out[p + 3] = data[p + 3];
    }
    return out;
  }
  const out = Buffer.allocUnsafe(count * 2);
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const value = ((data[p] >> 3) << 11) | ((data[p + 1] >> 2) << 5) | (data[p + 2] >> 3);
    out.writeUInt16LE(value, i * 2);
  }
  return out;
}

/** Decode one RGB565 value to [r,g,b]. */
function rgb565ToRgb888(value) {
  return [((value >> 11) & 0x1f) << 3, ((value >> 5) & 0x3f) << 2, (value & 0x1f) << 3];
}

/** Encode r,g,b to RGB565. */
function rgb888ToRgb565(r, g, b) {
  return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
}

/**
 * Downscale RGBA with a box filter for block-list thumbnails.
 * @param {Buffer} rgba
 * @param {number} width
 * @param {number} height
 * @param {number} maxW
 * @param {number} maxH
 * @returns {{data:Buffer,width:number,height:number}}
 */
function makeThumbnail(rgba, width, height, maxW = 72, maxH = 72) {
  const scale = Math.min(maxW / width, maxH / height, 1);
  const tw = Math.max(1, Math.round(width * scale));
  const th = Math.max(1, Math.round(height * scale));
  const out = Buffer.allocUnsafe(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const sy0 = Math.floor((y * height) / th);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * height) / th));
    for (let x = 0; x < tw; x++) {
      const sx0 = Math.floor((x * width) / tw);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * width) / tw));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        let p = (sy * width + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          r += rgba[p];
          g += rgba[p + 1];
          b += rgba[p + 2];
          a += rgba[p + 3];
          p += 4;
          n++;
        }
      }
      const q = (y * tw + x) * 4;
      out[q] = Math.round(r / n);
      out[q + 1] = Math.round(g / n);
      out[q + 2] = Math.round(b / n);
      out[q + 3] = Math.round(a / n);
    }
  }
  return { data: out, width: tw, height: th };
}

/**
 * Exact-size scale for images with transparent padding (contain) or centre crop (cover)
 * is done in the renderer with canvas; core only accepts already-sized RGBA.
 */
module.exports = {
  decodeToRGBA,
  encodeFromRGBA,
  rgb565ToRgb888,
  rgb888ToRgb565,
  makeThumbnail,
};
