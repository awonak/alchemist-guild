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
 * Parse an ST DfuSe interface alternate name string, including multi-region descriptors such as
 * Alchemy Lab V2's `@Flash /0x90000000/64*4Kg/0x90040000/60*64Kg/0x90400000/60*64Kg`
 * or STM32 ROM DFU's `@Internal Flash  /0x08000000/01*128Kg`.
 */
export function parseDfuseMemoryMap(interfaceName: string | null | undefined): DfuseMemoryMap | null {
  if (!interfaceName || !interfaceName.startsWith('@')) return null;
  const parts = interfaceName.split('/');
  if (parts.length < 3) return null;

  const name = parts[0].slice(1).trim();
  const segments: DfuseMemorySegment[] = [];

  for (let idx = 1; idx + 1 < parts.length; idx += 2) {
    let addr = Number.parseInt(parts[idx].trim(), 16);
    if (!Number.isFinite(addr)) continue;

    const sectorTokens = parts[idx + 1].split(',');
    for (const token of sectorTokens) {
      const match = token.trim().match(/^(\d+)\*(\d+)([ BKMbkm])([a-gA-G])$/);
      if (!match) continue;
      const count = Number.parseInt(match[1], 10);
      const rawSize = Number.parseInt(match[2], 10);
      const multChar = match[3].toUpperCase();
      const perms = match[4].toLowerCase().charCodeAt(0) - 96; // 'a' (1) .. 'g' (7)

      const mult = multChar === 'M' ? 1024 * 1024 : multChar === 'K' ? 1024 : 1;
      const sectorSize = rawSize * mult;
      const totalLen = count * sectorSize;

      segments.push({
        start: addr >>> 0,
        end: (addr + totalLen) >>> 0,
        sectorSize,
        readable: (perms & 1) !== 0,
        erasable: (perms & 2) !== 0,
        writable: (perms & 4) !== 0,
      });
      addr += totalLen;
    }
  }

  return segments.length > 0 ? { name, segments } : null;
}

/**
 * Compute ordered unique page base addresses to erase for `[startAddress, startAddress + byteLength)`.
 * Only sectors overlapped by the firmware binary are included (never touches `< 0x90040000` presets).
 */
export function computeErasePages(
  memoryMap: DfuseMemoryMap | null,
  startAddress: number,
  byteLength: number,
): number[] {
  if (byteLength <= 0) return [];
  const endAddress = startAddress + byteLength;
  const pages: number[] = [];

  if (!memoryMap || memoryMap.segments.length === 0) {
    // Fallback for Alchemy Lab V2 bootloader QSPI erase (64 KiB sectors in shared/dfu.cpp)
    const fallbackSector = 65536;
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
  vendorId?: number;
  productId?: number;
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

async function readUsbStringDescriptor(
  device: WebUsbDevice,
  stringIndex: number,
): Promise<string | null> {
  if (!stringIndex) return null;
  try {
    const res = await device.controlTransferIn(
      {
        requestType: 'standard',
        recipient: 'device',
        request: 0x06, // GET_DESCRIPTOR
        value: (0x03 << 8) | (stringIndex & 0xff), // STRING
        index: 0x0409, // English (US)
      },
      255,
    );
    if (res.status !== 'ok' || !res.data || res.data.byteLength < 2) return null;
    const len = Math.min(res.data.getUint8(0), res.data.byteLength);
    if (len < 2 || res.data.getUint8(1) !== 0x03) return null;
    let out = '';
    for (let i = 2; i + 1 < len; i += 2) {
      out += String.fromCharCode(res.data.getUint16(i, true));
    }
    return out || null;
  } catch {
    return null;
  }
}

/**
 * Read USB configuration descriptor bytes to discover the DFU functional descriptor's
 * `wTransferSize` and interface alternate string descriptor indices (`iInterface`).
 */
async function readDfuConfigMetadata(
  device: WebUsbDevice,
  configIndex = 0,
): Promise<{ transferSize: number; interfaceStringIndices: Map<string, number> }> {
  const interfaceStringIndices = new Map<string, number>();
  let transferSize = 1024;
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
      return { transferSize, interfaceStringIndices };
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
    if (full.status !== 'ok' || !full.data) {
      return { transferSize, interfaceStringIndices };
    }

    const view = full.data;
    let offset = 0;
    while (offset + 2 <= view.byteLength) {
      const bLength = view.getUint8(offset);
      const bDescriptorType = view.getUint8(offset + 1);
      if (bLength === 0) break;
      // 0x04 = Interface Descriptor (bInterfaceNumber @ +2, bAlternateSetting @ +3, iInterface @ +8)
      if (bDescriptorType === 0x04 && offset + 9 <= view.byteLength) {
        const ifaceNum = view.getUint8(offset + 2);
        const altSetting = view.getUint8(offset + 3);
        const iInterface = view.getUint8(offset + 8);
        if (iInterface > 0) {
          interfaceStringIndices.set(`${ifaceNum}:${altSetting}`, iInterface);
        }
      }
      // 0x21 = DFU Functional Descriptor (9 bytes; wTransferSize at offset + 5)
      if (bDescriptorType === 0x21 && offset + 7 <= view.byteLength) {
        const size = view.getUint16(offset + 5, true);
        if (size >= 64 && size <= 4096) {
          transferSize = size;
        }
      }
      offset += bLength;
    }
  } catch {
    // Fall back to safe 1024-byte transfer size
  }
  return { transferSize, interfaceStringIndices };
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
 * Alchemy Lab V2 in DFU mode (`0483:df11`), prepare only the overlapping firmware sectors
 * at `0x90040000` (preserving QSPI presets at `0x90000000`), write the image, and trigger
 * manifestation reboot.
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

  const usb = (
    navigator as unknown as {
      usb: {
        getDevices?: () => Promise<WebUsbDevice[]>;
        requestDevice: (opts: {
          filters: Array<{ vendorId: number; productId: number }>;
        }) => Promise<WebUsbDevice>;
      };
    }
  ).usb;

  // 1. Reuse an already-permitted Alchemy Lab DFU device if exactly one is connected;
  // otherwise prompt via WebUSB chooser while inside the click user-gesture window.
  let device: WebUsbDevice | null = null;
  if (typeof usb.getDevices === 'function') {
    try {
      const granted = await usb.getDevices();
      const matching = granted.filter(
        (d) => d.vendorId === STM32_DFU_VID && d.productId === STM32_DFU_PID,
      );
      if (matching.length === 1) {
        device = matching[0];
      }
    } catch {
      // Fall through to explicit user chooser
    }
  }

  if (!device) {
    report({
      phase: 'connecting',
      percent: 2,
      message: 'Select "Alchemy Lab" (or DFU in FS Mode) in the USB chooser…',
    });
    device = await usb.requestDevice({
      filters: [{ vendorId: STM32_DFU_VID, productId: STM32_DFU_PID }],
    });
  }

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

    const { transferSize, interfaceStringIndices } = await readDfuConfigMetadata(device, 0);

    // Locate DFU mode interface + alternate covering `targetAddress` (0x90040000)
    const candidates: Array<{
      interfaceNumber: number;
      alternateSetting: number;
      interfaceName: string | null;
      memoryMap: DfuseMemoryMap | null;
    }> = [];

    for (const iface of config.interfaces) {
      for (const alt of iface.alternates) {
        if (alt.interfaceClass === 0xfe && alt.interfaceSubclass === 0x01 && alt.interfaceProtocol === 0x02) {
          let ifaceName = alt.interfaceName ?? null;
          if (!ifaceName) {
            const strIdx = interfaceStringIndices.get(`${iface.interfaceNumber}:${alt.alternateSetting}`);
            if (strIdx) {
              ifaceName = await readUsbStringDescriptor(device, strIdx);
            }
          }
          candidates.push({
            interfaceNumber: iface.interfaceNumber,
            alternateSetting: alt.alternateSetting,
            interfaceName: ifaceName,
            memoryMap: parseDfuseMemoryMap(ifaceName),
          });
        }
      }
    }

    if (candidates.length === 0) {
      throw new Error(
        'Selected USB device has no DFU mode interface. Ensure Alchemy Lab is in bootloader mode (LED rings breathing slowly).',
      );
    }

    // Safety guard: prefer the alternate whose memory map covers `0x90040000`, and reject
    // STM32 ROM DFU internal-flash-only targets (`0x08000000`) so users cannot overwrite the bootloader.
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

    // 3. Prepare only the QSPI sectors overlapped by the firmware image at `0x90040000`
    // (never touches `< 0x90040000` preset storage or trailing sectors past the binary).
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
        message: `Preparing firmware slot (sector ${i + 1} of ${erasePages.length}; presets preserved)…`,
      });
      await sendDfuseAddressCommand(
        device,
        chosen.interfaceNumber,
        DFUSE_CMD.ERASE_PAGE,
        erasePages[i],
      );
    }

    // 4. Write `transferSize` blocks via per-block `SET_ADDRESS` + `wValue = 2` (matches ST DfuSe & HM programmer)
    const fwBytes = new Uint8Array(firmwareBuffer);
    const totalBytes = fwBytes.byteLength;
    let offset = 0;

    while (offset < totalBytes) {
      const end = Math.min(totalBytes, offset + transferSize);
      const chunk = fwBytes.subarray(offset, end);
      await sendDfuseAddressCommand(
        device,
        chosen.interfaceNumber,
        DFUSE_CMD.SET_ADDRESS,
        (targetAddress + offset) >>> 0,
      );
      await dfuDownloadBlock(device, chosen.interfaceNumber, 2, chunk);
      await pollUntilState(device, chosen.interfaceNumber, DFU_STATE.dfuDNLOAD_IDLE);

      offset = end;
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
