import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_BOOT_SRAM_BYTES,
  parseSha256Sums,
  sha256Hex,
  verifyFirmwareBinary,
} from '../lib/binary-check.mjs';

function makeMockBinary({
  size = 4096,
  sp = 0x20020000,
  resetHandler = 0x24000201,
} = {}) {
  const buf = Buffer.alloc(size, 0x00);
  if (size >= 4) buf.writeUInt32LE(sp >>> 0, 0);
  if (size >= 8) buf.writeUInt32LE(resetHandler >>> 0, 4);
  return buf;
}

test('verifyFirmwareBinary accepts valid BOOT_SRAM image with _estack = 0x20020000 and matching SHA-256', () => {
  const bin = makeMockBinary({ size: 8192, sp: 0x20020000, resetHandler: 0x24000181 });
  const digest = sha256Hex(bin);
  const sums = `${digest}  paradox-v0.2.1.bin\n1111111111111111111111111111111111111111111111111111111111111111  paradox-v0.2.1.elf\n`;

  const res = verifyFirmwareBinary(bin, {
    assetName: 'paradox-v0.2.1.bin',
    expectedAssetDigest: `sha256:${digest}`,
    sha256SumsText: sums,
  });

  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);
  assert.equal(res.bootMode, 'BOOT_SRAM');
  assert.equal(res.spRegion, 'DTCMRAM');
  assert.equal(res.sha256, digest);
});

test('verifyFirmwareBinary accepts valid BOOT_QSPI image at 0x90040000+', () => {
  const bin = makeMockBinary({ size: 600 * 1024, sp: 0x24080000, resetHandler: 0x90040201 });
  const res = verifyFirmwareBinary(bin);

  assert.equal(res.valid, true);
  assert.equal(res.bootMode, 'BOOT_QSPI');
  assert.equal(res.spRegion, 'AXI_SRAM');
});

test('verifyFirmwareBinary rejects STM32 internal flash (0x08000000) binaries', () => {
  const bin = makeMockBinary({ size: 4096, sp: 0x20020000, resetHandler: 0x08000201 });
  const res = verifyFirmwareBinary(bin);

  assert.equal(res.valid, false);
  assert.match(res.errors.join('\n'), /STM32 internal flash/);
});

test('verifyFirmwareBinary rejects missing Thumb bit, invalid SP, oversized BOOT_SRAM, and SHA-256 mismatch', () => {
  const noThumb = verifyFirmwareBinary(
    makeMockBinary({ size: 1024, sp: 0x20020000, resetHandler: 0x24000200 }),
  );
  assert.equal(noThumb.valid, false);
  assert.match(noThumb.errors.join('\n'), /Thumb bit/);

  const badSp = verifyFirmwareBinary(
    makeMockBinary({ size: 1024, sp: 0x10000000, resetHandler: 0x24000201 }),
  );
  assert.equal(badSp.valid, false);
  assert.match(badSp.errors.join('\n'), /Initial SP/);

  const tooBigSram = verifyFirmwareBinary(
    makeMockBinary({ size: MAX_BOOT_SRAM_BYTES + 4, sp: 0x20020000, resetHandler: 0x24000201 }),
  );
  assert.equal(tooBigSram.valid, false);
  assert.match(tooBigSram.errors.join('\n'), /exceeds the 512 KiB maximum/);

  const bin = makeMockBinary();
  const badSha = verifyFirmwareBinary(bin, {
    assetName: 'fw.bin',
    expectedAssetDigest: `sha256:${'0'.repeat(64)}`,
  });
  assert.equal(badSha.valid, false);
  assert.match(badSha.errors.join('\n'), /SHA-256 mismatch/);
});

test('parseSha256Sums handles both text and binary asterisk lines', () => {
  const h1 = 'a'.repeat(64);
  const h2 = 'b'.repeat(64);
  const map = parseSha256Sums(`${h1}  ./athanor-v0.8.0.bin\n${h2} *athanor-v0.8.0.elf\n`);
  assert.equal(map.get('athanor-v0.8.0.bin'), h1);
  assert.equal(map.get('athanor-v0.8.0.elf'), h2);
});
