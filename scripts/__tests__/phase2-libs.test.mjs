import assert from 'node:assert/strict';
import test from 'node:test';
import {
  JACK_GRID_BOTTOM_ROW,
  JACK_GRID_TOP_ROW,
  parseFirmwareSurface,
  renderInlineMarkdown,
} from '../../src/lib/descriptor.ts';
import {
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

test('DfuSe memory map parser and erase page planner cover QSPI 0x90040000', () => {
  const map = parseDfuseMemoryMap('@External Flash   /0x90000000/2048*04Kg');
  assert.ok(map);
  assert.equal(map.name, 'External Flash');
  assert.equal(map.segments[0].start, 0x90000000);
  assert.equal(map.segments[0].sectorSize, 4096);
  assert.equal(map.segments[0].erasable, true);
  assert.equal(map.segments[0].writable, true);

  const pages = computeErasePages(map, ALCHEMY_QSPI_FLASH_ADDRESS, 10000);
  assert.deepEqual(pages, [0x90040000, 0x90041000, 0x90042000]);
});
