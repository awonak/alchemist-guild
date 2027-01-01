import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { stageManualFirmware } from '../add-manual-firmware.mjs';
import { buildCatalog } from '../fetch-catalog.mjs';
import {
  discoverManualFirmwares,
  parseManualMeta,
  validateSingleManualFirmware,
} from '../lib/manual.mjs';

function makeTempRepo(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

function makeValidSramBin(size = 4096) {
  const buf = Buffer.alloc(size, 0x00);
  buf.writeUInt32LE(0x20020000, 0); // _estack (top of DTCMRAM)
  buf.writeUInt32LE(0x24000201, 4); // Reset_Handler in AXI SRAM (Thumb bit set)
  return buf;
}

const VALID_DESCRIPTOR_JSON = JSON.stringify({
  dv: 1,
  module: {
    id: 'buzzes',
    name: 'Buzzes',
    fw: '0.9.0',
    git: 'abc1234',
    sdk: '0.11.0',
    board: 'v2',
    tagline: '4D wavetable oscillator',
  },
  schemaHash: 123456,
  size: 24,
  components: [
    {
      id: 'pager',
      kind: 'pager',
      hash: 111,
      size: 24,
      off: 0,
      pages: 1,
      pots: 6,
      pageNames: ['Play'],
      pageColors: ['#14b8a6'],
      fields: [
        { id: 'play.p1', name: 'Coarse', off: 0, type: 'f32', page: 0, pot: 0, def: 0.5 },
      ],
    },
  ],
});

test('stageManualFirmware stages minimal 2-file entry (no meta.json) and builds into catalog', async () => {
  const tmpDir = makeTempRepo('guild-manual-');
  try {
    const binBuf = makeValidSramBin();
    const res = await stageManualFirmware(
      {
        repoRoot: tmpDir,
        user: 'ernestg4',
        repo: 'buzzes',
        binUrl: 'https://example.com/buzzes.bin',
        descriptorUrlOrJson: VALID_DESCRIPTOR_JSON,
      },
      {
        fetchBuffer: async () => binBuf,
      },
    );

    assert.equal(res.id, 'ernestg4/buzzes');
    assert.equal(res.tag, 'v0.9.0');
    assert.equal(res.hasMeta, false);
    assert.equal(existsSync(path.join(tmpDir, 'manual/ernestg4/buzzes/buzzes.bin')), true);
    assert.equal(existsSync(path.join(tmpDir, 'manual/ernestg4/buzzes/descriptor.json')), true);
    assert.equal(existsSync(path.join(tmpDir, 'manual/ernestg4/buzzes/meta.json')), false);

    const discovered = discoverManualFirmwares(tmpDir);
    assert.equal(discovered.errors.length, 0);
    assert.equal(discovered.entries.length, 1);

    const validated = validateSingleManualFirmware(discovered.entries[0]);
    assert.equal(validated.valid, true);
    assert.equal(validated.tag, 'v0.9.0');

    const catalogOut = path.join(tmpDir, 'catalog.json');
    const catalog = await buildCatalog({
      repoRoot: tmpDir,
      publicDir: path.join(tmpDir, 'public'),
      catalogOutPath: catalogOut,
    });

    assert.equal(catalog.firmwares.length, 1);
    const fw = catalog.firmwares[0];
    assert.equal(fw.id, 'ernestg4/buzzes');
    assert.equal(fw.title, 'Buzzes');
    assert.equal(fw.repoUrl, null);
    assert.equal(fw.readmeUrl, null);
    assert.equal(fw.releaseUrl, null);
    assert.equal(fw.license, 'Manual Entry');
    assert.equal(fw.descriptorSource, 'manual');
    assert.equal(
      existsSync(path.join(tmpDir, 'public/firmwares/ernestg4/buzzes/v0.9.0/buzzes.bin')),
      true,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stageManualFirmware writes validated meta.json when optional fields are provided', async () => {
  const tmpDir = makeTempRepo('guild-manual-full-');
  try {
    const binBuf = makeValidSramBin();
    const res = await stageManualFirmware(
      {
        repoRoot: tmpDir,
        user: 'ernestg4',
        repo: 'buzzes',
        binUrl: 'https://example.com/buzzes.bin',
        descriptorUrlOrJson: 'https://example.com/buzzes.descriptor.json',
        license: 'AGPL-3.0',
        repoUrl: 'https://github.com/ErnestG4/Kyklophoria',
        tagline: 'Custom wavetable tagline',
        categories: 'synth, Wavetable, synth',
        homepage: 'https://ernestg4.github.io/Kyklophoria/?page=wavetable',
        demoVideo: 'https://youtu.be/5DbC1WKTUyc',
      },
      {
        fetchBuffer: async (url) =>
          url.endsWith('.bin') ? binBuf : Buffer.from(VALID_DESCRIPTOR_JSON, 'utf8'),
      },
    );

    assert.equal(res.hasMeta, true);
    const metaRaw = readFileSync(path.join(tmpDir, 'manual/ernestg4/buzzes/meta.json'), 'utf8');
    const parsedMeta = parseManualMeta(metaRaw);
    assert.equal(parsedMeta.valid, true);
    assert.deepEqual(parsedMeta.meta?.categories, ['synth', 'wavetable']);

    const catalog = await buildCatalog({
      repoRoot: tmpDir,
      publicDir: path.join(tmpDir, 'public'),
      catalogOutPath: path.join(tmpDir, 'catalog.json'),
    });
    const fw = catalog.firmwares[0];
    assert.equal(fw.license, 'AGPL-3.0');
    assert.equal(fw.repoUrl, 'https://github.com/ErnestG4/Kyklophoria');
    assert.equal(fw.readmeUrl, 'https://github.com/ErnestG4/Kyklophoria/blob/HEAD/README.md');
    assert.equal(fw.releaseUrl, 'https://github.com/ErnestG4/Kyklophoria/releases');
    assert.equal(fw.tagline, 'Custom wavetable tagline');
    assert.deepEqual(fw.categories, ['synth', 'wavetable']);
    assert.equal(fw.homepage, 'https://ernestg4.github.io/Kyklophoria/?page=wavetable');
    assert.equal(fw.demoVideo, 'https://youtu.be/5DbC1WKTUyc');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('stageManualFirmware rejects invalid slugs and non-Alchemy binaries', async () => {
  const tmpDir = makeTempRepo('guild-manual-err-');
  try {
    await assert.rejects(
      () =>
        stageManualFirmware({
          repoRoot: tmpDir,
          user: '../evil',
          repo: 'buzzes',
          binUrl: 'https://example.com/buzzes.bin',
          descriptorUrlOrJson: VALID_DESCRIPTOR_JSON,
        }),
      /Invalid "user" slug/,
    );

    const badBin = Buffer.alloc(1024, 0xff);
    await assert.rejects(
      () =>
        stageManualFirmware(
          {
            repoRoot: tmpDir,
            user: 'ernestg4',
            repo: 'buzzes',
            binUrl: 'https://example.com/bad.bin',
            descriptorUrlOrJson: VALID_DESCRIPTOR_JSON,
          },
          { fetchBuffer: async () => badBin },
        ),
      /Firmware binary verification failed/,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
