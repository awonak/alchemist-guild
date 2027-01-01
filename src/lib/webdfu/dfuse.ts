/**
 * Clean, zero-dependency TypeScript WebUSB DFU 1.1 + ST DfuSe (`0x011a`) flasher
 * tailored for Hermetic Modular's Alchemy Lab V2 (`0483:df11`, QSPI `0x90040000`).
 *
 * Based on the USB DFU 1.1 and STMicroelectronics AN3156 / UM0391 DfuSe specifications.
 */

export const STM32_DFU_VID = 0x0483;
export const STM32_DFU_PID = 0xdf11;
export const ALCHEMY_QSPI_FLASH_ADDRESS = 0x90040000;

const DFU_REQ = {
  DETACH: 0x00,
  DNLOAD: 0x01,
  UPLOAD: 0x02,
  GETSTATUS: 0x03,
  CLRSTATUS: 0x04,
  GETSTATE: 0x05,
  ABORT: 0x06,
} as const;

const DFU_STATE = {
  appIDLE: 0,
  appDETACH: 1,
  dfuIDLE: 2,
  dfuDNLOAD_SYNC: 3,
  dfuDNBUSY: 4,
  dfuDNLOAD_IDLE: 5,
  dfuMANIFEST_SYNC: 6,
  dfuMANIFEST: 7,
  dfuMANIFEST_WAIT_RESET: 8,
  dfuUPLOAD_IDLE: 9,
  dfuERROR: 10,
} as const;

const DFUSE_CMD = {
  SET_ADDRESS: 0x21,
  ERASE_PAGE: 0x41,
} as const;

export interface DfuseMemorySegment {
  start: number;
  end: number;
  sectorSize: number;
  readable: boolean;
  erasable: boolean;
  writable: boolean;
}

export interface DfuseMemoryMap {
  name: string;
  segments: DfuseMemorySegment[];
}

export type FlashPhase =
  | 'downloading'
  | 'verifying'
  | 'connecting'
  | 'erasing'
  | 'flashing'
  | 'rebooting'
  | 'done';

export interface FlashProgress {
  phase: FlashPhase;
  percent: number;
  message: string;
  bytesCompleted?: number;
  bytesTotal?: number;
}

/**
 * Parse an ST DfuSe interface alternate name string such as:
 * `@External Flash   /0x90000000/2048*04Kg` or `@Internal Flash  /0x08000000/01*128Kg`
 */
export function parseDfuseMemoryMap(interfaceName: string | null | undefined): DfuseMemoryMap | null {
  if (!interfaceName || !interfaceName.startsWith('@')) return null;
  const parts = interfaceName.split('/');
  if (parts.length < 3) return null;

  const name = parts[0].slice(1).trim();
  let addr = Number.parseInt(parts[1].trim(), 16);
  if (!Number.isFinite(addr)) return null;

  const segments: DfuseMemorySegment[] = [];
  const sectorTokens = parts[2].split(',');

  for (const token of sectorTokens) {
    const match = token.trim().match(/^(\d+)\*(\d+)([ BKMbkm])([a-gA-G])$/);
    if (!match) continue;
    const count = Number.parseInt(match[1], 10);
    const rawSize = Number.parseInt(match[2], 10);
    const multChar = match[3].toUpperCase();
    const typeChar = match[4].toLowerCase().charCodeAt(0);

    const mult = multChar === 'M' ? 1024 * 1024 : multChar === 'K' ? 1024 : 1;
    const sectorSize = rawSize * mult;
    const totalLen = count * sectorSize;

    segments.push({
      start: addr,
      end: addr + totalLen,
      sectorSize,
      readable: (typeChar & 1) !== 0,
      erasable: (typeChar & 2) !== 0,
      writable: (typeChar & 4) !== 0,
    });
    addr += totalLen;
  }

  return segments.length > 0 ? { name, segments } : null;
}

/**
 * Compute ordered unique page base addresses to erase for `[startAddress, startAddress + byteLength)`.
 */
export function computeErasePages(
  memoryMap: DfuseMemoryMap | null,
  startAddress: number,
  byteLength: number,
): number[] {
  const endAddress = startAddress + byteLength;
  const pages: number[] = [];

  if (!memoryMap || memoryMap.segments.length === 0) {
    // Fallback for Daisy QSPI subsector erase (4 KiB pages)
    const fallbackSector = 4096;
    const firstPage = Math.floor(startAddress / fallbackSector) * fallbackSector;
    for (let addr = firstPage; addr < endAddress; addr += fallbackSector) {
      pages.push(addr >>> 0);
    }
    return pages;
  }

  for (const seg of memoryMap.segments) {
    if (!seg.erasable) continue;
    if (seg.end <= startAddress || seg.start >= endAddress) continue;

    const firstIdx = Math.max(0, Math.floor((startAddress - seg.start) / seg.sectorSize));
    const lastOffset = Math.min(seg.end, endAddress) - 1;
    const lastIdx = Math.floor((lastOffset - seg.start) / seg.sectorSize);

    for (let i = firstIdx; i <= lastIdx; i++) {
      pages.push((seg.start + i * seg.sectorSize) >>> 0);
    }
  }

  return pages;
}

/**
 * Compute lowercase hex SHA-256 in the browser via Web Crypto (`crypto.subtle.digest`).
 */
export async function browserSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function isWebUsbSupported(): boolean {
  return typeof navigator !== 'undefined' && 'usb' in navigator;
}

// Minimal WebUSB structural typings so standard DOM TS configs compile without extra @types packages
interface WebUsbAlternate {
  alternateSetting: number;
  interfaceClass: number;
  interfaceSubclass: number;
  interfaceProtocol: number;
  interfaceName?: string | null;
}

interface WebUsbInterface {
  interfaceNumber: number;
  alternates: WebUsbAlternate[];
}

interface WebUsbConfiguration {
  configurationValue: number;
  interfaces: WebUsbInterface[];
}

interface WebUsbDevice {
  productName?: string | null;
  configuration: WebUsbConfiguration | null;
  configurations: WebUsbConfiguration[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
  controlTransferIn(
    setup: {
      requestType: 'standard' | 'class' | 'vendor';
      recipient: 'device' | 'interface' | 'endpoint' | 'other';
      request: number;
      value: number;
      index: number;
    },
    length: number,
  ): Promise<{ status: string; data?: DataView }>;
  controlTransferOut(
    setup: {
      requestType: 'standard' | 'class' | 'vendor';
      recipient: 'device' | 'interface' | 'endpoint' | 'other';
      request: number;
      value: number;
      index: number;
    },
    data?: BufferSource,
  ): Promise<{ status: string; bytesWritten: number }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read USB configuration descriptor bytes to discover the DFU functional descriptor's `wTransferSize`.
 */
async function readDfuTransferSize(device: WebUsbDevice, configIndex = 0): Promise<number> {
  try {
    const header = await device.controlTransferIn(
      {
        requestType: 'standard',
        recipient: 'device',
        request: 0x06, // GET_DESCRIPTOR
        value: (0x02 << 8) | configIndex, // CONFIGURATION
        index: 0,
      },
      4,
    );
    if (header.status !== 'ok' || !header.data || header.data.byteLength < 4) {
      return 1024;
    }
    const totalLength = header.data.getUint16(2, true);
    const full = await device.controlTransferIn(
      {
        requestType: 'standard',
        recipient: 'device',
        request: 0x06,
        value: (0x02 << 8) | configIndex,
        index: 0,
      },
      totalLength,
    );
    if (full.status !== 'ok' || !full.data) return 1024;

    const view = full.data;
    let offset = 0;
    while (offset + 2 <= view.byteLength) {
      const bLength = view.getUint8(offset);
      const bDescriptorType = view.getUint8(offset + 1);
      if (bLength === 0) break;
      // 0x21 = DFU Functional Descriptor (9 bytes; wTransferSize at offset + 5)
      if (bDescriptorType === 0x21 && offset + 7 <= view.byteLength) {
        const size = view.getUint16(offset + 5, true);
        if (size >= 64 && size <= 4096) {
          return size;
        }
      }
      offset += bLength;
    }
  } catch {
    // Fall back to safe 1024-byte transfer size
  }
  return 1024;
}

async function getDfuStatus(device: WebUsbDevice, interfaceNumber: number) {
  const res = await device.controlTransferIn(
    {
      requestType: 'class',
      recipient: 'interface',
      request: DFU_REQ.GETSTATUS,
      value: 0,
      index: interfaceNumber,
    },
    6,
  );
  if (res.status !== 'ok' || !res.data || res.data.byteLength < 6) {
    throw new Error(`DFU_GETSTATUS failed (${res.status}).`);
  }
  const status = res.data.getUint8(0);
  const pollTimeout =
    res.data.getUint8(1) | (res.data.getUint8(2) << 8) | (res.data.getUint8(3) << 16);
  const state = res.data.getUint8(4);
  return { status, pollTimeout, state };
}

async function clearDfuStatus(device: WebUsbDevice, interfaceNumber: number) {
  await device.controlTransferOut({
    requestType: 'class',
    recipient: 'interface',
    request: DFU_REQ.CLRSTATUS,
    value: 0,
    index: interfaceNumber,
  });
}

async function abortDfu(device: WebUsbDevice, interfaceNumber: number) {
  await device.controlTransferOut({
    requestType: 'class',
    recipient: 'interface',
    request: DFU_REQ.ABORT,
    value: 0,
    index: interfaceNumber,
  });
}

async function dfuDownloadBlock(
  device: WebUsbDevice,
  interfaceNumber: number,
  transaction: number,
  payload?: BufferSource,
) {
  const res = await device.controlTransferOut(
    {
      requestType: 'class',
      recipient: 'interface',
      request: DFU_REQ.DNLOAD,
      value: transaction & 0xffff,
      index: interfaceNumber,
    },
    payload,
  );
  if (res.status !== 'ok') {
    throw new Error(`DFU_DNLOAD failed at block ${transaction} (${res.status}).`);
  }
}

async function pollUntilState(
  device: WebUsbDevice,
  interfaceNumber: number,
  expectedState: number,
) {
  for (let attempt = 0; attempt < 120; attempt++) {
    let st = await getDfuStatus(device, interfaceNumber);
    if (st.pollTimeout > 0) {
      await sleep(st.pollTimeout);
      if (st.state === DFU_STATE.dfuDNBUSY || st.state === DFU_STATE.dfuDNLOAD_SYNC) {
        st = await getDfuStatus(device, interfaceNumber);
      }
    }
    if (st.status !== 0) {
      throw new Error(`Device reported DFU error status ${st.status} (state ${st.state}).`);
    }
    if (st.state === expectedState) {
      return st;
    }
    if (st.state === DFU_STATE.dfuERROR) {
      throw new Error('Device entered dfuERROR state during flash operation.');
    }
    await sleep(10);
  }
  throw new Error('Timed out waiting for Alchemy Lab DFU state transition.');
}

async function sendDfuseAddressCommand(
  device: WebUsbDevice,
  interfaceNumber: number,
  cmd: number,
  address: number,
) {
  const payload = new Uint8Array(5);
  payload[0] = cmd & 0xff;
  new DataView(payload.buffer).setUint32(1, address >>> 0, true);
  await dfuDownloadBlock(device, interfaceNumber, 0, payload);
  await pollUntilState(device, interfaceNumber, DFU_STATE.dfuDNLOAD_IDLE);
}

/**
 * Download same-origin firmware `.bin`, verify its SHA-256 via Web Crypto, connect to an
 * Alchemy Lab V2 in DFU mode (`0483:df11`), erase overlapping QSPI pages at `0x90040000`,
 * flash the image, and trigger manifestation reboot.
 */
export async function flashAlchemyFirmware(options: {
  binUrl: string;
  expectedSha256: string;
  flashAddress?: number;
  onProgress?: (progress: FlashProgress) => void;
}): Promise<void> {
  if (!isWebUsbSupported()) {
    throw new Error(
      'WebUSB is not available in this browser. Use a Chromium browser (Chrome, Edge, Brave, Opera) or download the .bin below.',
    );
  }

  const targetAddress = options.flashAddress ?? ALCHEMY_QSPI_FLASH_ADDRESS;
  const report = (p: FlashProgress) => options.onProgress?.(p);

  // 1. Prompt user for USB DFU device FIRST while inside the click user-gesture activation window!
  report({
    phase: 'connecting',
    percent: 2,
    message: 'Select "Alchemy Lab" (or DFU in FS Mode) in the USB chooser…',
  });

  const usb = (
    navigator as unknown as {
      usb: {
        requestDevice: (opts: { filters: Array<{ vendorId: number; productId: number }> }) => Promise<WebUsbDevice>;
      };
    }
  ).usb;

  const device = await usb.requestDevice({
    filters: [{ vendorId: STM32_DFU_VID, productId: STM32_DFU_PID }],
  });

  // 2. Fetch same-origin `.bin` and verify SHA-256 in browser before touching QSPI flash
  report({
    phase: 'downloading',
    percent: 5,
    message: 'Fetching verified firmware binary…',
  });

  const res = await fetch(options.binUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch firmware binary (HTTP ${res.status}).`);
  }
  const firmwareBuffer = await res.arrayBuffer();

  report({
    phase: 'verifying',
    percent: 10,
    message: 'Verifying SHA-256 integrity checksum…',
  });

  const actualSha = await browserSha256Hex(firmwareBuffer);
  if (actualSha !== options.expectedSha256.toLowerCase()) {
    throw new Error(
      `Browser SHA-256 integrity check failed (expected ${options.expectedSha256.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…). Aborting flash.`,
    );
  }

  await device.open();

  let claimedInterface: number | null = null;

  try {
    const config = device.configuration ?? device.configurations[0];
    if (!config) {
      throw new Error('USB device exposes no configurations.');
    }
    if (!device.configuration) {
      await device.selectConfiguration(config.configurationValue);
    }

    // Locate DFU mode interface + alternate covering `targetAddress` (0x90040000)
    const candidates: Array<{
      interfaceNumber: number;
      alternateSetting: number;
      memoryMap: DfuseMemoryMap | null;
    }> = [];

    for (const iface of config.interfaces) {
      for (const alt of iface.alternates) {
        if (alt.interfaceClass === 0xfe && alt.interfaceSubclass === 0x01 && alt.interfaceProtocol === 0x02) {
          candidates.push({
            interfaceNumber: iface.interfaceNumber,
            alternateSetting: alt.alternateSetting,
            memoryMap: parseDfuseMemoryMap(alt.interfaceName),
          });
        }
      }
    }

    if (candidates.length === 0) {
      throw new Error(
        'Selected USB device has no DFU mode interface. Ensure Alchemy Lab is in bootloader mode (LED rings breathing slowly).',
      );
    }

    // Safety guard: if multiple alternates exist (e.g. STM32 ROM DFU exposes Internal Flash 0x08000000 + Option Bytes, NOT QSPI 0x90040000!),
    // prefer the alternate whose memory map covers `0x90040000`, and reject ROM DFU internal-flash-only targets!
    const matchingTarget = candidates.find((c) =>
      c.memoryMap?.segments.some((s) => targetAddress >= s.start && targetAddress < s.end),
    );
    const hasAnyParsedMaps = candidates.some((c) => c.memoryMap !== null);
    if (!matchingTarget && hasAnyParsedMaps) {
      throw new Error(
        'Connected device does not expose QSPI flash at 0x90040000 (looks like STM32 ROM DFU on micro-USB rather than the front-panel USB-C Alchemy Lab bootloader).',
      );
    }

    const chosen = matchingTarget ?? candidates[0];
    await device.claimInterface(chosen.interfaceNumber);
    claimedInterface = chosen.interfaceNumber;
    await device.selectAlternateInterface(chosen.interfaceNumber, chosen.alternateSetting);

    const transferSize = await readDfuTransferSize(device, 0);

    // Ensure clean `dfuIDLE` state
    let initStatus = await getDfuStatus(device, chosen.interfaceNumber);
    if (initStatus.state === DFU_STATE.dfuERROR) {
      await clearDfuStatus(device, chosen.interfaceNumber);
      initStatus = await getDfuStatus(device, chosen.interfaceNumber);
    }
    if (initStatus.state !== DFU_STATE.dfuIDLE) {
      await abortDfu(device, chosen.interfaceNumber);
      initStatus = await getDfuStatus(device, chosen.interfaceNumber);
    }
    if (initStatus.state !== DFU_STATE.dfuIDLE) {
      throw new Error(`Unable to bring DFU interface into dfuIDLE state (state=${initStatus.state}).`);
    }

    // 3. Erase overlapping QSPI pages
    const erasePages = computeErasePages(
      chosen.memoryMap,
      targetAddress,
      firmwareBuffer.byteLength,
    );

    for (let i = 0; i < erasePages.length; i++) {
      const pct = 12 + Math.round(((i + 1) / Math.max(1, erasePages.length)) * 28);
      report({
        phase: 'erasing',
        percent: pct,
        message: `Erasing QSPI sector ${i + 1} of ${erasePages.length}…`,
      });
      await sendDfuseAddressCommand(
        device,
        chosen.interfaceNumber,
        DFUSE_CMD.ERASE_PAGE,
        erasePages[i],
      );
    }

    // 4. Set base write pointer to `0x90040000` and stream `transferSize` blocks starting at wValue = 2
    await sendDfuseAddressCommand(
      device,
      chosen.interfaceNumber,
      DFUSE_CMD.SET_ADDRESS,
      targetAddress,
    );

    const fwBytes = new Uint8Array(firmwareBuffer);
    const totalBytes = fwBytes.byteLength;
    let offset = 0;
    let transaction = 2;

    while (offset < totalBytes) {
      const end = Math.min(totalBytes, offset + transferSize);
      const chunk = fwBytes.subarray(offset, end);
      await dfuDownloadBlock(device, chosen.interfaceNumber, transaction, chunk);
      await pollUntilState(device, chosen.interfaceNumber, DFU_STATE.dfuDNLOAD_IDLE);

      offset = end;
      transaction++;
      const pct = 40 + Math.round((offset / totalBytes) * 55);
      report({
        phase: 'flashing',
        percent: pct,
        message: `Flashing firmware (${Math.round((offset / totalBytes) * 100)}%)…`,
        bytesCompleted: offset,
        bytesTotal: totalBytes,
      });
    }

    // 5. Leave DFU / Manifestation reboot into `0x90040000`
    report({
      phase: 'rebooting',
      percent: 97,
      message: 'Booting newly flashed firmware on Alchemy Lab…',
    });

    await sendDfuseAddressCommand(
      device,
      chosen.interfaceNumber,
      DFUSE_CMD.SET_ADDRESS,
      targetAddress,
    );
    await dfuDownloadBlock(device, chosen.interfaceNumber, 0, new Uint8Array(0));

    try {
      await getDfuStatus(device, chosen.interfaceNumber);
    } catch {
      // Expected when STM32H750 resets out of bootloader immediately on manifestation
    }

    report({
      phase: 'done',
      percent: 100,
      message: 'Firmware flashed! Your Alchemy Lab is rebooting into the new firmware.',
      bytesCompleted: totalBytes,
      bytesTotal: totalBytes,
    });
  } finally {
    if (claimedInterface !== null) {
      try {
        await device.releaseInterface(claimedInterface);
      } catch {
        // Ignore post-reboot USB disconnect
      }
    }
    try {
      await device.close();
    } catch {
      // Ignore post-reboot USB disconnect
    }
  }
}
