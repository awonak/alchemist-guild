/**
 * Minimal browser WebSerial HostLink v1 client for one-click "Reboot to DFU" on Alchemy Lab V2.
 *
 * Implements exact wire framing from `hermetic-modular/alchemy-sdk/docs/hostlink-protocol.md`:
 * - COBS-encoded frames delimited by `0x00`
 * - Header: `[proto=0x01, type, seq_lo, seq_hi, len_lo, len_hi]`
 * - Trailer: 32-bit reflected CRC-32 (`0xEDB88320`, init `0xFFFFFFFF`, xorout `0xFFFFFFFF`, LE)
 */

export const HOSTLINK_PROTO_V1 = 0x01;
export const HOSTLINK_RESP_FLAG = 0x80;
export const HOSTLINK_ERR_TYPE = 0xff;

export const HOSTLINK_CMD = {
  hello: 0x01,
  reboot: 0x40,
} as const;

export const HOSTLINK_REBOOT_MODE = {
  app: 0x00,
  bootloader: 0x01,
} as const;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * Reflected CRC-32 matching `alchemy/host_link/crc32.h`.
 */
export function crc32(bytes: Uint8Array, seed = 0): number {
  let crc = ~seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return ~crc >>> 0;
}

/**
 * COBS-encode `input` AND append the trailing `0x00` frame delimiter byte.
 */
export function cobsEncodeWithDelimiter(input: Uint8Array): Uint8Array {
  const maxOut = input.length + Math.ceil(input.length / 254) + 2;
  const out = new Uint8Array(maxOut);
  let outIdx = 0;
  let codeIdx = outIdx++;
  let code = 1;

  for (let i = 0; i < input.length; i++) {
    if (input[i] === 0) {
      out[codeIdx] = code;
      codeIdx = outIdx++;
      code = 1;
    } else {
      out[outIdx++] = input[i];
      code++;
      if (code === 0xff) {
        out[codeIdx] = code;
        codeIdx = outIdx++;
        code = 1;
      }
    }
  }

  out[codeIdx] = code;
  out[outIdx++] = 0x00; // frame delimiter
  return out.subarray(0, outIdx);
}

/**
 * COBS-decode a single non-zero frame chunk (bytes prior to the `0x00` delimiter).
 * Returns `null` if the chunk is malformed.
 */
export function cobsDecode(chunk: Uint8Array): Uint8Array | null {
  if (chunk.length === 0) return null;
  const out = new Uint8Array(chunk.length);
  let inIdx = 0;
  let outIdx = 0;

  while (inIdx < chunk.length) {
    const code = chunk[inIdx++];
    if (code === 0 || inIdx + code - 1 > chunk.length) {
      return null;
    }
    for (let i = 1; i < code; i++) {
      out[outIdx++] = chunk[inIdx++];
    }
    if (code < 0xff && inIdx < chunk.length) {
      out[outIdx++] = 0x00;
    }
  }

  return out.subarray(0, outIdx);
}

/**
 * Build a complete COBS-framed HostLink v1 request packet ready to write over USB CDC serial.
 */
export function encodeHostLinkFrame(
  type: number,
  seq: number,
  body: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const raw = new Uint8Array(6 + body.length + 4);
  const view = new DataView(raw.buffer);
  raw[0] = HOSTLINK_PROTO_V1;
  raw[1] = type & 0x7f;
  view.setUint16(2, seq & 0xffff, true);
  view.setUint16(4, body.length, true);
  raw.set(body, 6);
  const check = crc32(raw.subarray(0, 6 + body.length));
  view.setUint32(6 + body.length, check, true);
  return cobsEncodeWithDelimiter(raw);
}

export interface DecodedHostLinkFrame {
  proto: number;
  type: number;
  seq: number;
  body: Uint8Array;
}

/**
 * Decode and CRC-verify a COBS-encoded frame chunk (excluding the trailing `0x00` delimiter).
 */
export function decodeHostLinkFrame(chunk: Uint8Array): DecodedHostLinkFrame | null {
  const decoded = cobsDecode(chunk);
  if (!decoded || decoded.length < 10) return null;
  const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  const proto = decoded[0];
  const type = decoded[1];
  const seq = view.getUint16(2, true);
  const bodyLen = view.getUint16(4, true);
  if (proto !== HOSTLINK_PROTO_V1 || 6 + bodyLen + 4 !== decoded.length) {
    return null;
  }
  const expectedCrc = view.getUint32(6 + bodyLen, true);
  const actualCrc = crc32(decoded.subarray(0, 6 + bodyLen));
  if (expectedCrc !== actualCrc) {
    return null;
  }
  return {
    proto,
    type,
    seq,
    body: decoded.slice(6, 6 + bodyLen),
  };
}

export interface HostLinkHelloInfo {
  moduleId: string;
  moduleName: string;
  fwVersion: string;
}

function parseHelloBody(body: Uint8Array): HostLinkHelloInfo | null {
  // Response body: u8 status, u8 proto_ver, u32 desc_len, u32 desc_crc, u16 max_body, u16 live_size,
  // followed by length-prefixed ASCII strings: module_id, module_name, fw_version, ...
  if (body.length < 15 || body[0] !== 0) return null;
  let offset = 14;
  const decoder = new TextDecoder('utf-8');
  const readStr = (): string => {
    if (offset >= body.length) return '';
    const len = body[offset++];
    const end = Math.min(body.length, offset + len);
    const s = decoder.decode(body.subarray(offset, end));
    offset = end;
    return s;
  };
  const moduleId = readStr();
  const moduleName = readStr();
  const fwVersion = readStr();
  return { moduleId, moduleName, fwVersion };
}

export const ALCHEMY_SERIAL_VID = 0x0483; // STMicroelectronics (libDaisy USB CDC)
export const ALCHEMY_SERIAL_PID = 0x5740; // Virtual COM Port

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

interface MinimalSerialPort {
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

async function readFrameWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  buffer: number[],
  expectedSeq: number,
  timeoutMs: number,
): Promise<DecodedHostLinkFrame | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const zeroIdx = buffer.indexOf(0x00);
    if (zeroIdx !== -1) {
      const chunk = Uint8Array.from(buffer.splice(0, zeroIdx + 1).slice(0, zeroIdx));
      if (chunk.length > 0) {
        const frame = decodeHostLinkFrame(chunk);
        if (frame && frame.seq === expectedSeq) {
          return frame;
        }
      }
      continue;
    }

    const remaining = Math.max(50, deadline - Date.now());
    const readResult = await Promise.race([
      reader.read(),
      new Promise<{ timeout: true }>((resolve) =>
        setTimeout(() => resolve({ timeout: true }), remaining),
      ),
    ]);

    if ('timeout' in readResult) {
      return null;
    }
    if (readResult.done) {
      return null;
    }
    if (readResult.value) {
      for (let i = 0; i < readResult.value.length; i++) {
        buffer.push(readResult.value[i]);
      }
    }
  }

  return null;
}

/**
 * Connect to a running Alchemy Lab over WebSerial (filtered to `0483:5740` STM32 CDC),
 * probe identity via `HELLO`, and command it to reboot directly into the USB DFU
 * bootloader (`REBOOT` mode `1`).
 */
export async function rebootModuleToDfu(
  onStatus?: (message: string) => void,
): Promise<{ moduleInfo: HostLinkHelloInfo | null }> {
  if (!isWebSerialSupported()) {
    throw new Error('WebSerial is not supported in this browser. Use Chrome, Edge, or hold B3 at boot.');
  }

  const serial = (
    navigator as unknown as {
      serial: {
        getPorts?: () => Promise<MinimalSerialPort[]>;
        requestPort: (opts?: {
          filters?: Array<{ usbVendorId: number; usbProductId?: number }>;
        }) => Promise<MinimalSerialPort>;
      };
    }
  ).serial;

  // Reuse an already-permitted Alchemy Lab serial port if exactly one is connected;
  // otherwise open the chooser filtered strictly to Alchemy Lab / STM32 CDC (0483:5740).
  let port: MinimalSerialPort | null = null;
  if (typeof serial.getPorts === 'function') {
    try {
      const granted = await serial.getPorts();
      const matching = granted.filter((p) => {
        const info = p.getInfo?.();
        return info?.usbVendorId === ALCHEMY_SERIAL_VID && info?.usbProductId === ALCHEMY_SERIAL_PID;
      });
      if (matching.length === 1) {
        port = matching[0];
      }
    } catch {
      // Fall through to explicit user chooser
    }
  }

  if (!port) {
    onStatus?.('Select your Alchemy Lab USB serial port…');
    port = await serial.requestPort({
      filters: [{ usbVendorId: ALCHEMY_SERIAL_VID, usbProductId: ALCHEMY_SERIAL_PID }],
    });
  }

  await port.open({ baudRate: 115200, bufferSize: 65536 });

  const rxBuffer: number[] = [];
  const reader = port.readable?.getReader() ?? null;
  const writer = port.writable?.getWriter() ?? null;

  let moduleInfo: HostLinkHelloInfo | null = null;

  try {
    if (!reader || !writer) {
      throw new Error('Serial port streams are unavailable.');
    }

    // 1. Optional HELLO handshake (with 1 timeout retry per hostlink-protocol.md §7)
    onStatus?.('Probing running firmware via HostLink…');
    for (let attempt = 1; attempt <= 2; attempt++) {
      await writer.write(encodeHostLinkFrame(HOSTLINK_CMD.hello, attempt));
      const helloResp = await readFrameWithTimeout(reader, rxBuffer, attempt, 1500);
      if (helloResp && helloResp.type === (HOSTLINK_CMD.hello | HOSTLINK_RESP_FLAG)) {
        moduleInfo = parseHelloBody(helloResp.body);
        break;
      }
    }

    // 2. Send REBOOT (mode = 1 -> DFU bootloader)
    const label = moduleInfo?.moduleName
      ? `${moduleInfo.moduleName}${moduleInfo.fwVersion ? ` v${moduleInfo.fwVersion}` : ''}`
      : 'Alchemy Lab';
    onStatus?.(`Rebooting ${label} into DFU bootloader…`);

    await writer.write(
      encodeHostLinkFrame(HOSTLINK_CMD.reboot, 3, Uint8Array.of(HOSTLINK_REBOOT_MODE.bootloader)),
    );

    try {
      const rebootResp = await readFrameWithTimeout(reader, rxBuffer, 3, 1500);
      if (
        rebootResp &&
        rebootResp.type === HOSTLINK_ERR_TYPE
      ) {
        throw new Error('Module rejected the HostLink reboot command.');
      }
      if (
        rebootResp &&
        rebootResp.type === (HOSTLINK_CMD.reboot | HOSTLINK_RESP_FLAG) &&
        rebootResp.body[0] !== 0
      ) {
        throw new Error(`Module returned HostLink status ${rebootResp.body[0]} on reboot.`);
      }
    } catch (err) {
      // Device resets ~100ms after acknowledging REBOOT; a sudden USB disconnect error is expected
      if (err instanceof Error && /rejected|HostLink status/.test(err.message)) {
        throw err;
      }
    }
  } finally {
    try {
      await reader?.cancel();
    } catch {
      // Ignore disconnect during reset
    }
    reader?.releaseLock();
    writer?.releaseLock();
    try {
      await port.close();
    } catch {
      // Port often already detached due to MCU reset
    }
  }

  return { moduleInfo };
}
