'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildAarch64Lk, buildArm32Lk, mtkContainer } = require('./support/helpers');
const lk = require('../src/core/lk');

test('AArch64 scanner finds the warning dispatcher and dm-verity function', () => {
  const image = lk.parseLkImage(buildAarch64Lk(), 'lk_a.img');
  assert.equal(image.isContainer, true);
  assert.equal(image.payloadOffset, 0x200);
  assert.equal(lk.detectArch(image), lk.ARCH_AARCH64);

  const report = lk.scan(image);
  assert.equal(report.arch, lk.ARCH_AARCH64);
  assert.equal(report.verdict, 'supported-aarch64');
  const byCategory = Object.fromEntries(report.findings.map((finding) => [finding.category, finding]));
  assert.ok(byCategory.orange_state, 'orange_state finding');
  assert.ok(byCategory.dm_verity, 'dm_verity finding');
  assert.equal(byCategory.orange_state.offset, 0x200 + 0x1000);
  assert.equal(byCategory.dm_verity.offset, 0x200 + 0x1400);
  assert.ok(byCategory.orange_state.confidence >= 0.9);
  assert.ok(byCategory.orange_state.evidence.some((line) => line.includes('5,000,000')));
  assert.equal(report.warnings.length, 4);
  assert.ok(report.guardParams['androidboot.verifiedbootstate']);
});

test('AArch64 patch applies, verifies and is detected as already patched', () => {
  const image = lk.parseLkImage(buildAarch64Lk(), 'lk_a.img');
  const report = lk.scan(image);
  const { data, changes } = lk.applyPatches(image, report);
  assert.equal(data.length, image.data.length);
  assert.deepEqual(data.subarray(0, 0x200), image.data.subarray(0, 0x200));
  assert.equal(data.subarray(0x200 + 0x1000, 0x200 + 0x1008).toString('hex'), 'e0031f2ac0035fd6');
  assert.equal(data.subarray(0x200 + 0x1400, 0x200 + 0x1408).toString('hex'), 'e0031f2ac0035fd6');
  assert.ok(changes.length >= 2);

  const verify = lk.verifyPatch(image, data, report);
  assert.equal(verify.patchOk, true);
  assert.equal(verify.sizeSame, true);
  assert.equal(verify.headerSame, true);
  assert.equal(verify.guardCountsSame, true);
  assert.deepEqual(verify.unexpectedChanges, []);
  assert.equal(verify.appliedCount, 2);
  assert.ok(verify.disasmAfter.includes('0x1200: mov w0, wzr'));

  const patchedImage = lk.parseLkImage(data, 'lk_a_patched.img');
  const rescan = lk.scan(patchedImage);
  assert.equal(rescan.alreadyPatched, true);
  assert.equal(rescan.verdict, 'already-patched');
  assert.ok(rescan.findings.every((finding) => finding.alreadyPatched && finding.selected === false));
});

test('clearing warning text keeps kernel parameters intact', () => {
  const image = lk.parseLkImage(buildAarch64Lk(), 'lk_a.img');
  const report = lk.scan(image);
  const { data, changes } = lk.applyPatches(image, report, { clearWarningText: true });
  assert.ok(changes.some((line) => line.includes('warning_text')));
  const verify = lk.verifyPatch(image, data, report);
  assert.equal(verify.patchOk, true);
  assert.equal(verify.guardCountsSame, true);
  assert.equal(verify.residualWarnings, 0);
  assert.equal(data.includes(Buffer.from('androidboot.verifiedbootstate=orange')), true);
});

test('ARM32 signatures include the OPPO fastboot patch from lkpatcher', () => {
  const image = lk.parseLkImage(buildArm32Lk(), 'lk_b.img');
  assert.equal(lk.detectArch(image), lk.ARCH_ARM32);
  const report = lk.scan(image);
  const fastboot = report.findings.filter((finding) => finding.category === 'fastboot');
  assert.equal(fastboot.length, 1);
  assert.ok(fastboot.some((finding) => finding.offset === 0x200 + 0x100));
  const orange = report.findings.find((finding) => finding.category === 'orange_state');
  assert.equal(orange.offset, 0x200 + 0x200);

  const onlyFastboot = lk.applyPatches(image, report, { categories: ['fastboot'] });
  const verify = lk.verifyPatch(image, onlyFastboot.data, report);
  assert.equal(verify.patchOk, true);
  assert.equal(verify.appliedCount, 1);
  assert.equal(onlyFastboot.data.subarray(0x200 + 0x100, 0x200 + 0x104).toString('hex'), '00207047');
  // The orange signature must still be present when only fastboot was selected.
  assert.equal(onlyFastboot.data.includes(Buffer.from('08b50a4b7b441b681b68022b', 'hex')), true);
});

test('duplicate ARM32 signatures require manual confirmation', () => {
  const payload = Buffer.concat([Buffer.from('2de9f04fadf5ac5d', 'hex'), Buffer.alloc(32), Buffer.from('2de9f04fadf5ac5d', 'hex')]);
  const image = lk.parseLkImage(mtkContainer(payload), 'dup.img');
  const report = lk.scan(image);
  const findings = report.findings.filter((finding) => finding.category === 'fastboot' && finding.kind === 'signature');
  assert.equal(findings.length, 2);
  assert.ok(findings.every((finding) => finding.selected === false));
  assert.ok(report.notes.some((note) => note.includes('不唯一')));
});

test('raw LK payload is parsed and scanned without the 512-byte header', () => {
  const container = buildArm32Lk();
  const raw = container.subarray(0x200);
  const image = lk.parseLkImage(raw, null);
  assert.equal(image.isContainer, false);
  assert.equal(image.payloadOffset, 0);
  const report = lk.scan(image);
  assert.ok(report.findings.some((finding) => finding.offset < 0x200));
});

test('invalid and truncated LK inputs fail safely', () => {
  assert.throws(() => lk.parseLkImage(Buffer.alloc(0)), /为空/);
  assert.throws(() => lk.parseLkImage(Buffer.from('not an lk image at all, just text')), /不是有效的 LK/);
  const header = Buffer.alloc(512, 0);
  header.writeUInt32LE(lk.MTK_MAGIC, 0);
  header.writeUInt32LE(999999, 4);
  assert.throws(() => lk.parseLkImage(Buffer.concat([header, Buffer.alloc(10)])), /截断/);
});

test('header bytes are never modified by patching', () => {
  const image = lk.parseLkImage(buildAarch64Lk(), 'lk.img');
  const report = lk.scan(image);
  const { data } = lk.applyPatches(image, report, { clearWarningText: true });
  assert.deepEqual(data.subarray(0, 0x200), image.header);
  assert.equal(data.readUInt32LE(4), image.header.readUInt32LE(4));
});
