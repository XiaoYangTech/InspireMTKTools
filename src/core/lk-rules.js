'use strict';

/**
 * LK patch rules.
 *
 * ARM32 signatures are public community facts and are also shipped by
 * R0rt1z2/lkpatcher (GPL-3.0-or-later). The `fastboot` category is the
 * OPPO/Realme fastboot unlock patch from lkpatcher: it forces the function
 * that checks the unlock bit in `oplusreserve` to return 0 (unlocked).
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const PATCH_ARM32_HEX = '00207047'; // movs r0, #0; bx lr
const PATCH_AARCH64_HEX = 'e0031f2ac0035fd6'; // mov w0, wzr; ret

const ARM32_RULES = [
  {
    category: 'orange_state',
    pattern: '08b50a4b7b441b681b68022b',
    description: 'A10+ 开机状态警告分发器（push; ldr; add pc; ldr; ldr; cmp #2）',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'orange_state',
    pattern: '08b50e4b7b441b681b68022b',
    description: 'A10+ 分发器变体',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'orange_state',
    pattern: '08b50a4b7b441b681b68012b',
    description: 'Android 10 以前的分发器（cmp #1）',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'orange_state',
    pattern: '08b50e4b7b441b681b68012b',
    description: 'Android 10 以前分发器变体',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'red_state',
    pattern: 'f0b5002489b0',
    description: '验证失败（Red State）警告函数',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'dm_verity',
    pattern: '30b583b002ab0022',
    description: 'dm-verity / vbmeta 检查函数',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'dm_verity',
    pattern: '022800d0704738b53224e0f7',
    description: 'dm-verity 变体',
    source: '社区公开特征码（Hovatek / lkpatcher）',
  },
  {
    category: 'fastboot',
    pattern: '2de9f04fadf5ac5d',
    description: 'OPPO/Realme Fastboot 解锁：强制 oplusreserve 解锁位检查函数返回 0',
    source: 'lkpatcher（GPL-3.0-or-later）默认 fastboot 补丁',
    vendor: 'OPPO / Realme',
  },
  {
    category: 'fastboot',
    pattern: 'f0b5adf5925d',
    description: 'OPPO/Realme Fastboot 解锁补丁变体',
    source: 'lkpatcher（GPL-3.0-or-later）默认 fastboot 补丁',
    vendor: 'OPPO / Realme',
  },
].map((rule) => ({
  ...rule,
  patternBuffer: Buffer.from(rule.pattern, 'hex'),
  patchBuffer: Buffer.from(PATCH_ARM32_HEX, 'hex'),
}));

const AARCH64 = {
  patch: Buffer.from(PATCH_AARCH64_HEX, 'hex'),
  maxBacktrack: 1024,
  refDeltaMax: 8,
  delayConstants: new Set([5000000, 5000, 100000, 200000, 3200000]),
  minConfidence: 0.6,
  minSelectedConfidence: 0.8,
  warningRefTexts: [
    'Orange State',
    'OS Not Being Verified Or Custom OS. Dismiss After 5 Seconds.',
    'Red State',
    'Device Cannot Boot. Enter Repair Mode.',
    'Dismiss After 5 Seconds.',
    'Dismiss After 5 Seconds',
    'dm-verity corruption',
    'Your device is corrupt.',
    "It can't be trusted and may not work properly.",
    'Device will continue to bootup in %ds',
    'Device will continue to bootup',
    'Device occur dm vertity corruption',
    'tran_dm_fix=1',
    'Your device has been unlocked',
    'Your device has failed verification',
    'dm-verity',
    'dm_verity',
    '5 seconds',
  ],
  warningDisplayTexts: [
    'Orange State',
    'OS Not Being Verified Or Custom OS. Dismiss After 5 Seconds.',
    'Red State',
    'Device Cannot Boot. Enter Repair Mode.',
    'Dismiss After 5 Seconds.',
    'dm-verity corruption',
    'Your device is corrupt.',
    "It can't be trusted and may not work properly.",
    'Device will continue to bootup in %ds',
    'Device occur dm vertity corruption',
    'Your device has been unlocked',
    'Your device has failed verification',
  ],
  orangeTokens: ['orange'],
  redTokens: ['red state', 'failed verification', 'device cannot boot'],
  dmTokens: ['dm-verity', 'dm_verity', 'verity', 'corrupt', "it can't be trusted", 'vertity'],
  confidence: {
    orangeFull: 0.98,
    orange: 0.9,
    orangeWeak: 0.65,
    red: 0.85,
    dmFull: 0.95,
    dm: 0.88,
    dmWeak: 0.65,
  },
};

const CATEGORY_LABELS = {
  orange_state: 'Orange / Red State 警告',
  red_state: 'Red State 警告',
  dm_verity: 'dm-verity 警告',
  fastboot: 'OPPO Fastboot 解锁',
};

const CATEGORIES = Object.keys(CATEGORY_LABELS);

module.exports = {
  PATCH_ARM32_HEX,
  PATCH_AARCH64_HEX,
  ARM32_RULES,
  AARCH64,
  CATEGORIES,
  CATEGORY_LABELS,
};
