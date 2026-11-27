'use strict';

/**
 * Legacy MTK "second screen" boot_logo: headerless RGB565 framebuffer.
 * length = width * height * 2.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const { LogoSize, defaultSizeDB, inferBootLogoSize } = require('./sizes');
const { decodeToRGBA, encodeFromRGBA } = require('./pixel');

function readBootLogo(data, size = null, db = defaultSizeDB()) {
  if (!Buffer.isBuffer(data)) data = Buffer.from(data);
  if (!data.length) throw new Error('boot_logo 文件为空（0 字节）');
  let resolved = size;
  if (!resolved) {
    resolved = inferBootLogoSize(data.length, db);
  } else if (!(resolved instanceof LogoSize)) {
    resolved = LogoSize.parse(String(resolved));
  }
  if (resolved.colorDepth !== 2) throw new Error('boot_logo 固定为 RGB565（色深 2）');
  if (resolved.key !== data.length) {
    throw new Error(`指定尺寸 ${resolved} 需要 ${resolved.key} 字节，但文件长度为 ${data.length} 字节`);
  }
  return { size: resolved, rgba: decodeToRGBA(data, resolved) };
}

function writeBootLogo(rgba, width, height) {
  const size = new LogoSize(width, height, 2);
  if (rgba.length !== width * height * 4) {
    throw new Error(`图像数据长度 ${rgba.length} 与 ${width}x${height} 不符`);
  }
  return encodeFromRGBA(rgba, size);
}

module.exports = { readBootLogo, writeBootLogo };
