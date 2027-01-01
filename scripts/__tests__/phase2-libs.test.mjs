import assert from 'node:assert/strict';
import test from 'node:test';
import {
  JACK_GRID_BOTTOM_ROW,
  JACK_GRID_TOP_ROW,
  parseFirmwareSurface,
  renderInlineMarkdown,
} from '../../src/lib/descriptor.ts';
import {
  ALCHEMY_SERIAL_PID,
  ALCHEMY_SERIAL_VID,
  HOSTLINK_CMD,
  HOSTLINK_REBOOT_MODE,
  crc32,
  decodeHostLinkFrame,
  encodeHostLinkFrame,
} from '../../src/lib/hostlink.ts';
import {
  ALCHEMY_QSPI_FLASH_ADDRESS,
  computeErasePages,
  parseDfuseMemoryMap,
} from '../../src/lib/webdfu/dfuse.ts';

test('parseFirmwareSurface builds 3-page Paradox performance model and column-major jack grid', () => {
  const surface = parseFirmwareSurface({
    dv: 1,
    module: { id: 'paradox', name: 'Paradox', fw: '0.2.1', board: 'v2' },
    components: [
      {
        id: 'pager',
        kind: 'pager',
        pages: 3,
        pots: 6,
        pageNames: ['who is (VaR)', 'who is (RnD)', 'here?'],
        pageColors: ['#007498', '#e81602', '#8820ff'],
        fields: [
          {
            id: 'who.a.var',
            name: 'A',
            type: 'f32',
            page: 0,
            pot: 0,
            def: 0.5,
            disp: { kind: 'linear', lo: 0, hi: 127 },
          },
          {
            id: 'here.mix',
            name: 'Mix',
            type: 'f32',
            page: 2,
            pot: 3,
            def: 0,
            disp: { kind: 'norm' },
          },
        ],
      },
    ],
    buttons: [
      {
        id: 'b1',
        name: 'Page / Lock',
        role: 'modal',
        actions: [{ gesture: 'tap', label: 'Cycle pages' }],
      },
    ],
    jacks: [
      {
        id: 'J1',
        name: 'Audio In L',
        short: 'IN L',
        sig: 'audio-in',
        see: ['here.mix'],
      },
      {
        id: 'J3',
        name: 'A CV',
        short: 'A',
        sig: 'cv-bi',
        see: ['who.a.var'],
      },
    ],
  });

  assert.equal(surface.hasPerformancePager, true);
  assert.equal(surface.isSettingsSurfaceFallback, false);
  assert.equal(surface.pages.length, 3);
  assert.equal(surface.pages[0].accentColor, '#007498');
  assert.equal(surface.pages[0].pots[0]?.rangeSummary, '0 – 127');
  assert.equal(surface.jacks[0].shortLabel, 'IN L');
  assert.equal(surface.jacks[2].signalLabel, '±5 V CV');
  assert.equal(surface.seeTargets['here.mix']?.hardwareId, 'P4');
  assert.deepEqual(JACK_GRID_TOP_ROW, [1, 3, 5, 7, 9]);
  assert.deepEqual(JACK_GRID_BOTTOM_ROW, [2, 4, 6, 8, 10]);
});

test('parseFirmwareSurface handles Athanor no-pager settings fallback + stateful ButtonBank modes', () => {
  const surface = parseFirmwareSurface({
    dv: 1,
    module: { id: 'athanor', name: 'Athanor', fw: '0.8.0', board: 'v2' },
    components: [
      {
        id: 'settings',
        kind: 'settings',
        pageNames: ['Setup'],
        gestures: [{ page: 0, pot: 2, name: 'Preset Slot' }],
        fields: [
          {
            id: 'in.mono',
            name: 'Mono input',
            type: 'enum',
            page: 0,
            pot: 4,
            zones: 2,
            def: 0,
            disp: { kind: 'enum', labels: ['Off', 'On'] },
          },
        ],
      },
      {
        id: 'buttons',
        kind: 'buttons',
        fields: [
          {
            id: 'time.variant',
            name: 'Row 1 effect',
            type: 'enum',
            zones: 3,
            def: 0,
            disp: { kind: 'enum', labels: ['Speed', 'Age', 'Interval'] },
          },
        ],
      },
    ],
  });

  assert.equal(surface.hasPerformancePager, false);
  assert.equal(surface.isSettingsSurfaceFallback, true);
  assert.equal(surface.pages.length, 1);
  assert.equal(surface.pages[0].pots[2]?.isGesture, true);
  assert.equal(surface.modeControls.length, 1);
  assert.equal(surface.modeControls[0].defaultOption, 'Speed');
  assert.equal(surface.hasDeclaredJacks, false);
});

test('renderInlineMarkdown escapes raw HTML tags while formatting backticks and bold', () => {
  const html = renderInlineMarkdown('Blends `<script>alert(1)</script>` into **Mix**.');
  assert.equal(
    html,
    'Blends <code class="inline-code">&lt;script&gt;alert(1)&lt;/script&gt;</code> into <strong>Mix</strong>.',
  );
});

test('HostLink COBS + CRC32 framing round-trips REBOOT bootloader packet', () => {
  const check = crc32(new TextEncoder().encode('123456789'));
  assert.equal(check, 0xcbf43926);

  const wire = encodeHostLinkFrame(
    HOSTLINK_CMD.reboot,
    42,
    Uint8Array.of(HOSTLINK_REBOOT_MODE.bootloader),
  );
  assert.equal(wire[wire.length - 1], 0x00);
  // Zero delimiter must not appear anywhere before the final byte
  assert.equal(wire.subarray(0, wire.length - 1).includes(0x00), false);

  const decoded = decodeHostLinkFrame(wire.subarray(0, wire.length - 1));
  assert.ok(decoded);
  assert.equal(decoded.type, HOSTLINK_CMD.reboot);
  assert.equal(decoded.seq, 42);
  assert.deepEqual(Array.from(decoded.body), [HOSTLINK_REBOOT_MODE.bootloader]);
});

test('DfuSe memory map parser and erase page planner cover Alchemy Lab multi-region QSPI 0x90040000', () => {
  // Exact FLASH_INT_STR from hermetic-modular/alchemy-lab-bootloader/shared/dfu.cpp
  const alchemyMap = parseDfuseMemoryMap(
    '@Flash /0x90000000/64*4Kg/0x90040000/60*64Kg/0x90400000/60*64Kg',
  );
  assert.ok(alchemyMap);
  assert.equal(alchemyMap.name, 'Flash');
  assert.equal(alchemyMap.segments.length, 3);
  assert.equal(alchemyMap.segments[0].start, 0x90000000);
  assert.equal(alchemyMap.segments[0].end, 0x90040000);
  assert.equal(alchemyMap.segments[0].sectorSize, 4096);
  assert.equal(alchemyMap.segments[1].start, 0x90040000);
  assert.equal(alchemyMap.segments[1].end, 0x90400000);
  assert.equal(alchemyMap.segments[1].sectorSize, 65536);
  assert.equal(alchemyMap.segments[2].start, 0x90400000);
  assert.equal(alchemyMap.segments[2].end, 0x907c0000);

  // 276,312-byte Paradox binary occupies exactly 5 × 64 KiB sectors starting at 0x90040000
  // and never touches the 0x90000000–0x9003FFFF preset storage region.
  const alchemyPages = computeErasePages(alchemyMap, ALCHEMY_QSPI_FLASH_ADDRESS, 276312);
  assert.deepEqual(alchemyPages, [
    0x90040000,
    0x90050000,
    0x90060000,
    0x90070000,
    0x90080000,
  ]);
  assert.ok(alchemyPages.every((addr) => addr >= ALCHEMY_QSPI_FLASH_ADDRESS));

  // Fallback when interfaceName is unavailable also uses 64 KiB sectors
  const fallbackPages = computeErasePages(null, ALCHEMY_QSPI_FLASH_ADDRESS, 276312);
  assert.deepEqual(fallbackPages, alchemyPages);

  // HostLink WebSerial filter matches STMicroelectronics / libDaisy USB CDC (0483:5740)
  assert.equal(ALCHEMY_SERIAL_VID, 0x0483);
  assert.equal(ALCHEMY_SERIAL_PID, 0x5740);
});
