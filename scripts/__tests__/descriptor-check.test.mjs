import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDescriptor } from '../lib/descriptor-check.mjs';

test('validateDescriptor validates full Paradox-shaped HostLink dv:1 descriptor + additive module links', () => {
  const paradoxSample = {
    dv: 1,
    module: {
      id: 'paradox',
      name: 'Paradox',
      fw: '0.2.1',
      git: '93c4924-dirty',
      sdk: '0.13.0',
      board: 'v2',
      homepage: 'https://github.com/awonak/paradox',
      demoVideo: 'https://youtu.be/5DbC1WKTUyc',
    },
    schemaHash: 1181940711,
    size: 17518,
    components: [
      {
        id: 'pager',
        kind: 'pager',
        pages: 3,
        pots: 6,
        pageNames: ['who is (VaR)', 'who is (RnD)', 'here?'],
        pageColors: ['#007498', '#e81602', '#8820ff'],
        pageHelp: ['Triangle-folded phase offset', '', ''],
        fields: [
          {
            id: 'who.a.var',
            name: 'A',
            off: 0,
            type: 'f32',
            page: 0,
            pot: 0,
            def: 0.3465,
            disp: { kind: 'linear', lo: 0, hi: 127 },
          },
        ],
      },
    ],
    buttons: [
      {
        id: 'b1',
        name: 'Page / Lock',
        role: 'modal',
        actions: [{ gesture: 'tap', label: 'Cycle who is / here?' }],
        help: 'Cycles between pages.',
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
    ],
  };

  const res = validateDescriptor(paradoxSample);
  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);
  assert.equal(res.summary.moduleName, 'Paradox');
  assert.equal(res.summary.pagerPages, 3);
  assert.equal(res.summary.buttonCount, 1);
  assert.equal(res.summary.jackCount, 1);
  assert.equal(res.summary.demoVideo, 'https://youtu.be/5DbC1WKTUyc');
  assert.match(res.warnings.join('\n'), /-dirty/);
});

test('validateDescriptor accepts Athanor-shaped no-pager descriptor with non-blocking warnings', () => {
  const athanorSample = {
    dv: 1,
    module: {
      id: 'athanor',
      name: 'Athanor',
      fw: '0.8.0',
      git: '3bc339c',
      sdk: '0.13.0',
      board: 'v2',
    },
    components: [
      {
        id: 'settings',
        kind: 'settings',
        pageNames: ['Setup', 'Delay'],
        gestures: [{ page: 0, pot: 2, name: 'Preset Slot' }],
        fields: [
          {
            id: 'in.mono',
            name: 'Mono input',
            page: 0,
            pot: 4,
            type: 'enum',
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
    storage: { sd: true, fsv: 1 },
    diagnostics: { version: 1, logs: true, values: true },
  };

  const res = validateDescriptor(athanorSample);
  assert.equal(res.valid, true);
  assert.equal(res.summary.hasPager, false);
  assert.equal(res.summary.hasStorageSd, true);
  assert.equal(res.summary.hasDiagnostics, true);
  assert.match(res.warnings.join('\n'), /omits a "pager"/);
  assert.match(res.warnings.join('\n'), /omits panel jack metadata/);
});

test('validateDescriptor rejects root "error" fallback descriptors and malformed demoVideo URLs', () => {
  const errDesc = validateDescriptor({
    dv: 1,
    module: { id: 'broken', name: 'Broken' },
    schemaHash: 0,
    size: 0,
    components: [],
    error: "see 'flt.cutof' names no field",
  });
  assert.equal(errDesc.valid, false);
  assert.match(errDesc.errors.join('\n'), /HostLink build error/);

  const badUrl = validateDescriptor({
    dv: 1,
    module: { id: 'bad', name: 'Bad', demoVideo: 'javascript:alert(1)' },
    components: [
      {
        id: 'buttons',
        kind: 'buttons',
        fields: [{ id: 'm', name: 'Mode', type: 'enum' }],
      },
    ],
  });
  assert.equal(badUrl.valid, false);
  assert.match(badUrl.errors.join('\n'), /demoVideo/);
});

test('validateDescriptor sanitizes malformed pageColors without crashing', () => {
  const res = validateDescriptor({
    dv: 1,
    module: { id: 'synth', name: 'Synth' },
    components: [
      {
        id: 'pager',
        kind: 'pager',
        pages: 2,
        pots: 6,
        pageColors: ['#14b8a6', 'not-a-hex-color'],
        fields: [{ id: 'p0.0', name: 'Freq', type: 'f32', page: 0, pot: 0 }],
      },
    ],
  });
  assert.equal(res.valid, true);
  assert.deepEqual(res.descriptor.components[0].pageColors, ['#14b8a6', '']);
  assert.match(res.warnings.join('\n'), /not a valid CSS hex color/);
});

test('validateDescriptor treats missing btn.action on component fields as a non-blocking warning', () => {
  const res = validateDescriptor({
    dv: 1,
    module: { id: 'lapis', name: 'Lapis Philosophorum', fw: '1.0.0', board: 'v2' },
    components: [
      {
        id: 'buttons',
        kind: 'buttons',
        fields: [
          {
            id: 'mode',
            name: 'Mode',
            type: 'enum',
            btn: { index: 0 },
            disp: { kind: 'enum', labels: ['A', 'B'] },
          },
        ],
      },
    ],
  });

  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.match(res.warnings.join('\n'), /omits "btn\.action"/);
});
