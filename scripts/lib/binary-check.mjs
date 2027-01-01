import { createHash } from 'node:crypto';

/**
 * STM32H750IB RAM regions valid for Initial Stack Pointer (word 0 of ARM Cortex-M7 vector table).
 * Note: ARM Cortex-M uses a full-descending stack, so `_estack` routinely equals `end` inclusive
 * (e.g. `0x20020000` in `alchemy_stm32h750ib_sram.lds`).
 */
export const STM32H7_RAM_REGIONS = [
  { name: 'DTCMRAM', start: 0x20000000, end: 0x20020000 },
  { name: 'AXI_SRAM', start: 0x24000000, end: 0x24080000 },
  { name: 'RAM_D2', start: 0x30000000, end: 0x30048000 },
  { name: 'RAM_D3', start: 0x38000000, end: 0x38010000 },
];

export const MIN_FIRMWARE_BYTES = 256;
export const MAX_BOOT_SRAM_BYTES = 512 * 1024; // 512 KiB
export const MAX_BOOT_QSPI_BYTES = 7936 * 1024; // 7.75 MiB (0x90800000 - 0x90040000)

/**
 * Compute lowercase hex SHA-256 digest for a Buffer or Uint8Array.
 * @param {Buffer | Uint8Array} data
 * @returns {string}
 */
export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Parse a `SHA256SUMS.txt` file into a map of basename -> lowercase hex digest.
 * Supports GNU coreutils text (`<hash>  <file>`) and binary (`<hash> *<file>`) formats.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) continue;
    const [, hash, rawPath] = match;
    const normalizedPath = rawPath.trim().replace(/^\.\//, '');
    const baseName = normalizedPath.split('/').pop() ?? normalizedPath;
    map.set(baseName, hash.toLowerCase());
    map.set(normalizedPath, hash.toLowerCase());
  }
  return map;
}

/**
 * Format a 32-bit unsigned integer as `0xXXXXXXXX`.
 * @param {number} value
 * @returns {string}
 */
export function hex32(value) {
  return `0x${(value >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Validate an Alchemy Lab V2 (STM32H750IB / Daisy bootloader) `.bin` image:
 * - Size > 256 B and within detected SRAM (512 KiB) or QSPI (7.75 MiB) bounds
 * - ARM Cortex-M7 vector-table sanity check (Initial SP in STM32H7 RAM, Thumb Reset_Handler in SRAM or QSPI)
 * - Optional SHA-256 verification against GitHub asset digest and/or `SHA256SUMS.txt`
 *
 * @param {Buffer | Uint8Array} input
 * @param {{
 *   assetName?: string,
 *   expectedAssetDigest?: string | null,
 *   sha256SumsText?: string | null,
 * }} [options]
 */
export function verifyFirmwareBinary(input, options = {}) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const errors = [];
  const warnings = [];
  const byteLength = buf.byteLength;
  const sha256 = sha256Hex(buf);

  if (byteLength <= MIN_FIRMWARE_BYTES) {
    errors.push(
      `Binary is too small (${byteLength} bytes; must be > ${MIN_FIRMWARE_BYTES} bytes to hold an ARM vector table and code).`,
    );
  }

  let initialSp = null;
  let resetHandler = null;
  let spRegion = null;
  let bootMode = null;

  if (byteLength >= 8) {
    initialSp = buf.readUInt32LE(0);
    resetHandler = buf.readUInt32LE(4);

    if ((initialSp & 0x3) !== 0) {
      errors.push(`Vector word 0 (Initial SP = ${hex32(initialSp)}) is not 4-byte aligned.`);
    }

    const matchedRam = STM32H7_RAM_REGIONS.find(
      (region) => initialSp > region.start && initialSp <= region.end,
    );
    if (!matchedRam) {
      errors.push(
        `Vector word 0 (Initial SP = ${hex32(initialSp)}) does not point into a valid STM32H750 RAM region (DTCM 0x20000000–0x20020000, AXI SRAM 0x24000000–0x24080000, D2 0x30000000–0x30048000, D3 0x38000000–0x38010000).`,
      );
    } else {
      spRegion = matchedRam.name;
    }

    if ((resetHandler & 0x1) !== 1) {
      errors.push(
        `Vector word 1 (Reset_Handler = ${hex32(resetHandler)}) does not have the ARM Cortex-M Thumb bit (bit 0) set.`,
      );
    }

    const resetAddr = (resetHandler & ~0x1) >>> 0;
    if (resetAddr >= 0x24000000 && resetAddr < 0x24080000) {
      bootMode = 'BOOT_SRAM';
      if (byteLength > MAX_BOOT_SRAM_BYTES) {
        errors.push(
          `BOOT_SRAM binary size (${byteLength} bytes) exceeds the 512 KiB maximum (${MAX_BOOT_SRAM_BYTES} bytes).`,
        );
      } else if (byteLength > 480 * 1024) {
        warnings.push(
          `Binary size (${Math.round(byteLength / 1024)} KiB) exceeds the standard 480 KiB Alchemy SDK SRAM linker region (up to 512 KiB custom linker limit allowed).`,
        );
      }
    } else if (resetAddr >= 0x90040000 && resetAddr < 0x90800000) {
      bootMode = 'BOOT_QSPI';
      if (byteLength > MAX_BOOT_QSPI_BYTES) {
        errors.push(
          `BOOT_QSPI binary size (${byteLength} bytes) exceeds the 7.75 MiB maximum (${MAX_BOOT_QSPI_BYTES} bytes).`,
        );
      }
    } else if (resetAddr >= 0x08000000 && resetAddr < 0x08020000) {
      errors.push(
        `Vector word 1 (Reset_Handler = ${hex32(resetHandler)}) targets STM32 internal flash (0x08000000) rather than the Alchemy Lab bootloader SRAM (0x24000000) or QSPI (0x90040000) region. Build with APP_TYPE=BOOT_SRAM or APP_TYPE=BOOT_QSPI.`,
      );
    } else {
      errors.push(
        `Vector word 1 (Reset_Handler = ${hex32(resetHandler)}) does not reside in STM32H750 AXI SRAM (0x24000000–0x2407FFFF) or QSPI flash (0x90040000–0x907FFFFF).`,
      );
    }
  }

  // Verify GitHub Release asset digest (`sha256:<hex>`) if present
  if (options.expectedAssetDigest) {
    const cleaned = options.expectedAssetDigest.trim().replace(/^sha256:/i, '').toLowerCase();
    if (/^[a-f0-9]{64}$/.test(cleaned)) {
      if (cleaned !== sha256) {
        errors.push(
          `SHA-256 mismatch against GitHub Release asset digest: expected ${cleaned}, got ${sha256}.`,
        );
      }
    } else {
      warnings.push(`Unrecognized GitHub asset digest format "${options.expectedAssetDigest}" (skipped).`);
    }
  }

  // Verify against SHA256SUMS.txt if present on the release
  if (options.sha256SumsText) {
    const sums = parseSha256Sums(options.sha256SumsText);
    const assetName = options.assetName ?? '';
    const expectedFromSums = sums.get(assetName);
    if (expectedFromSums) {
      if (expectedFromSums !== sha256) {
        errors.push(
          `SHA-256 mismatch against SHA256SUMS.txt for "${assetName}": expected ${expectedFromSums}, got ${sha256}.`,
        );
      }
    } else if (assetName) {
      warnings.push(`SHA256SUMS.txt is attached to the release but contains no entry for "${assetName}".`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    sha256,
    byteLength,
    bootMode,
    spRegion,
    initialSp: initialSp !== null ? hex32(initialSp) : null,
    resetHandler: resetHandler !== null ? hex32(resetHandler) : null,
  };
}
