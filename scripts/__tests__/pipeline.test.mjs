import assert from 'node:assert/strict';
import test from 'node:test';
import { sha256Hex } from '../lib/binary-check.mjs';
import { parseCodeownersMaintainers, parseGitmodules } from '../lib/submodules.mjs';
import {
  isMaintainerAuthorized,
  renderValidationMarkdown,
  validateSingleFirmware,
} from '../validate-pr.mjs';

test('parseGitmodules enforces firmwares/<user>/<repo> path and GitHub HTTPS URLs', () => {
  const valid = parseGitmodules(`
[submodule "firmwares/awonak/paradox"]
\tpath = firmwares/awonak/paradox
\turl = https://github.com/awonak/paradox.git
[submodule "athanor"]
\tpath = firmwares/pixelscript/athanor
\turl = https://github.com/pixelscript/athanor
`);
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.entries.length, 2);
  assert.equal(valid.entries[0].user, 'awonak');
  assert.equal(valid.entries[1].repo, 'athanor');

  const invalid = parseGitmodules(`
[submodule "ssh-bad"]
\tpath = firmwares/awonak/paradox
\turl = git@github.com:awonak/paradox.git
[submodule "wrong-dir"]
\tpath = modules/foo
\turl = https://github.com/foo/bar.git
[submodule "mismatch"]
\tpath = firmwares/alice/synth
\turl = https://github.com/bob/synth.git
`);
  assert.equal(invalid.entries.length, 0);
  assert.equal(invalid.errors.length, 3);
});

test('isMaintainerAuthorized restricts overrides/ changes to CODEOWNERS maintainers and GitHub Actions bot', () => {
  const maintainers = parseCodeownersMaintainers(`
# Maintainers
/overrides/ @awonak
/.github/ @awonak
`);
  assert.equal(maintainers.has('awonak'), true);

  assert.equal(
    isMaintainerAuthorized({
      prAuthor: 'awonak',
      authorAssociation: 'OWNER',
      maintainers,
    }),
    true,
  );
  assert.equal(
    isMaintainerAuthorized({
      prAuthor: 'github-actions[bot]',
      authorAssociation: 'NONE',
      maintainers,
    }),
    true,
  );
  assert.equal(
    isMaintainerAuthorized({
      prAuthor: 'external-contributor',
      authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
      maintainers,
    }),
    false,
  );
});

test('validateSingleFirmware + renderValidationMarkdown pass a compliant mocked firmware release', async () => {
  const bin = Buffer.alloc(2048, 0);
  bin.writeUInt32LE(0x20020000, 0);
  bin.writeUInt32LE(0x24000101, 4);
  const binSha = sha256Hex(bin);

  const descriptorJson = JSON.stringify({
    dv: 1,
    module: { id: 'paradox', name: 'Paradox', fw: '0.2.2', git: 'abcdef1', sdk: '0.13.0', board: 'v2' },
    components: [
      {
        id: 'pager',
        kind: 'pager',
        pages: 1,
        pots: 6,
        fields: [{ id: 'p0.0', name: 'A', type: 'f32', page: 0, pot: 0 }],
      },
    ],
    buttons: [{ id: 'b1', name: 'Page' }],
    jacks: [{ id: 'J1', name: 'In L', sig: 'audio-in' }],
  });

  const commitSha = '1234567890abcdef1234567890abcdef12345678';
  const submodule = {
    sectionName: 'firmwares/awonak/paradox',
    path: 'firmwares/awonak/paradox',
    url: 'https://github.com/awonak/paradox.git',
    user: 'awonak',
    repo: 'paradox',
    commitSha,
  };

  const res = await validateSingleFirmware(
    submodule,
    { repoRoot: '/tmp/nonexistent-guild-root' },
    {
      fetchRepoMetadata: async () => ({
        name: 'paradox',
        fullName: 'awonak/paradox',
        ownerLogin: 'awonak',
        ownerAvatarUrl: 'https://github.com/awonak.png',
        description: '8-voice synth',
        homepage: '',
        htmlUrl: 'https://github.com/awonak/paradox',
        defaultBranch: 'main',
        stargazersCount: 5,
        topics: ['synth'],
        categories: ['synth'],
        licenseSpdx: 'MIT',
        licenseName: 'MIT License',
      }),
      checkOpenSourceLicense: async () => ({
        hasLicense: true,
        licenseId: 'MIT',
        warning: null,
      }),
      findMatchingReleaseForCommit: async () => ({
        release: {
          tag_name: 'v0.2.2',
          assets: [
            { name: 'paradox-v0.2.2.bin', digest: `sha256:${binSha}` },
            { name: 'paradox-v0.2.2.descriptor.json' },
          ],
        },
        error: null,
      }),
      checkAutomatedReleaseWorkflow: async () => ({
        hasAutomatedRelease: true,
        matchedWorkflows: ['release-please.yml'],
      }),
      fetchReleaseSha256Sums: async () => `${binSha}  paradox-v0.2.2.bin\n`,
      resolveFirmwareDescriptor: async () => ({
        source: 'release-asset',
        sourceLabel: 'Release asset (paradox-v0.2.2.descriptor.json)',
        rawText: descriptorJson,
      }),
      downloadReleaseAsset: async () => bin,
    },
  );

  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);

  const md = renderValidationMarkdown({
    globalErrors: [],
    globalWarnings: [],
    results: [res],
  });
  assert.match(md, /PASSED — All Alchemist Guild compliance checks succeeded/);
  assert.match(md, /awonak\/paradox/);
  assert.match(md, /v0\.2\.2/);
});
