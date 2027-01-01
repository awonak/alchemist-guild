import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseSha256Sums, sha256Hex } from './binary-check.mjs';

const GENERIC_REPO_TOPICS = new Set([
  'alchemy-lab',
  'alchemy-sdk',
  'alchemist-guild',
  'hermetic-modular',
  'daisy',
  'daisy-seed',
  'daisysp',
  'libdaisy',
  'electrosmith',
  'electrosmith-daisy',
  'eurorack',
  'modular-synth',
  'firmware',
  'stm32',
  'stm32h7',
]);

const RELEASE_WORKFLOW_PATTERNS = [
  /release-please/i,
  /softprops\/action-gh-release/i,
  /ncipollo\/release-action/i,
  /actions\/create-release/i,
  /actions\/upload-release-asset/i,
  /\bgh\s+release\s+(?:create|upload)\b/i,
  /semantic-release/i,
  /changesets\/action/i,
];

function getEnvToken() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
}

/**
 * Perform a GitHub REST API GET request, using `GITHUB_TOKEN`/`GH_TOKEN` via `fetch`
 * when present, and falling back to the `gh api` CLI locally when no token env var is exported.
 *
 * @param {string} endpoint Path starting with `/repos/...` or `repos/...`
 * @returns {Promise<any>}
 */
export async function githubApiGet(endpoint) {
  const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const token = getEnvToken();

  if (token) {
    const res = await fetch(`https://api.github.com${cleanPath}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'alchemist-guild-ci',
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`GitHub API GET ${cleanPath} failed with HTTP ${res.status}: ${body.slice(0, 200)}`);
      // @ts-ignore
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  try {
    const stdout = execFileSync('gh', ['api', cleanPath], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(stdout);
  } catch (cliErr) {
    // Final fallback to unauthenticated fetch for public repositories if `gh` is unavailable
    const res = await fetch(`https://api.github.com${cleanPath}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'alchemist-guild-ci',
      },
    });
    if (!res.ok) {
      const err = new Error(
        `GitHub API GET ${cleanPath} failed (HTTP ${res.status}): ${cliErr instanceof Error ? cliErr.message : String(cliErr)}`,
      );
      // @ts-ignore
      err.status = res.status;
      throw err;
    }
    return res.json();
  }
}

/**
 * Download a GitHub Release asset binary (using browser_download_url or API asset URL).
 * @param {{ url?: string, browser_download_url?: string, name: string }} asset
 * @returns {Promise<Buffer>}
 */
export async function downloadReleaseAsset(asset) {
  const token = getEnvToken();
  const apiUrl = asset.url;
  const browserUrl = asset.browser_download_url;

  if (token && apiUrl) {
    const res = await fetch(apiUrl, {
      headers: {
        Accept: 'application/octet-stream',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'alchemist-guild-ci',
      },
      redirect: 'follow',
    });
    if (!res.ok) {
      throw new Error(`Failed to download asset "${asset.name}" from ${apiUrl} (HTTP ${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  const targetUrl = browserUrl || apiUrl;
  if (!targetUrl) {
    throw new Error(`Release asset "${asset.name}" has no download URL.`);
  }
  const res = await fetch(targetUrl, {
    headers: {
      Accept: 'application/octet-stream',
      'User-Agent': 'alchemist-guild-ci',
    },
    redirect: 'follow',
  });
  if (!res.ok) {
    throw new Error(`Failed to download asset "${asset.name}" from ${targetUrl} (HTTP ${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Fetch normalized repository metadata from GitHub.
 * @param {string} owner
 * @param {string} repo
 * @param {{ apiGet?: typeof githubApiGet }} [deps]
 */
export async function fetchRepoMetadata(owner, repo, deps = {}) {
  const apiGet = deps.apiGet ?? githubApiGet;
  const data = await apiGet(`/repos/${owner}/${repo}`);
  const rawTopics = Array.isArray(data.topics) ? data.topics : [];
  const categories = rawTopics
    .map((t) => String(t).toLowerCase().trim())
    .filter((t) => t.length > 0 && !GENERIC_REPO_TOPICS.has(t));

  const spdx = data.license?.spdx_id && data.license.spdx_id !== 'NOASSERTION' ? data.license.spdx_id : null;

  return {
    name: data.name ?? repo,
    fullName: data.full_name ?? `${owner}/${repo}`,
    ownerLogin: data.owner?.login ?? owner,
    ownerAvatarUrl: data.owner?.avatar_url ?? `https://github.com/${owner}.png`,
    description: data.description ?? '',
    homepage: data.homepage ? String(data.homepage).trim() : '',
    htmlUrl: data.html_url ?? `https://github.com/${owner}/${repo}`,
    defaultBranch: data.default_branch ?? 'main',
    stargazersCount: Number(data.stargazers_count ?? 0),
    topics: rawTopics,
    categories,
    licenseSpdx: spdx,
    licenseName: data.license?.name ?? null,
  };
}

/**
 * Fetch all published (non-draft, non-prerelease) GitHub Releases for `owner/repo`.
 * @param {string} owner
 * @param {string} repo
 * @param {{ apiGet?: typeof githubApiGet }} [deps]
 */
export async function fetchPublishedReleases(owner, repo, deps = {}) {
  const apiGet = deps.apiGet ?? githubApiGet;
  const releases = await apiGet(`/repos/${owner}/${repo}/releases?per_page=100`);
  if (!Array.isArray(releases)) return [];
  return releases.filter((r) => r && !r.draft && !r.prerelease && typeof r.tag_name === 'string');
}

/**
 * Resolve remote tag names to peeled commit SHAs using `git ls-remote --tags`.
 * Handles both lightweight tags (`refs/tags/vX.Y.Z`) and annotated tags (`refs/tags/vX.Y.Z^{}`).
 *
 * @param {string} owner
 * @param {string} repo
 * @returns {Map<string, string>} tagName -> 40-char commit SHA
 */
export function fetchRemoteTagCommits(owner, repo) {
  const out = execFileSync(
    'git',
    ['ls-remote', '--tags', `https://github.com/${owner}/${repo}.git`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const direct = new Map();
  const peeled = new Map();

  for (const line of out.split(/\r?\n/)) {
    const match = line.match(/^([0-9a-f]{40})\s+refs\/tags\/(.+)$/);
    if (!match) continue;
    const [, sha, rawRef] = match;
    if (rawRef.endsWith('^{}')) {
      peeled.set(rawRef.slice(0, -3), sha.toLowerCase());
    } else {
      direct.set(rawRef, sha.toLowerCase());
    }
  }

  const resolved = new Map();
  for (const [tag, sha] of direct.entries()) {
    resolved.set(tag, peeled.get(tag) ?? sha);
  }
  for (const [tag, sha] of peeled.entries()) {
    resolved.set(tag, sha);
  }
  return resolved;
}

/**
 * Match a pinned submodule commit SHA to a published, non-draft, non-prerelease GitHub Release.
 *
 * @param {string} owner
 * @param {string} repo
 * @param {string} commitSha
 * @param {{
 *   apiGet?: typeof githubApiGet,
 *   getTagCommits?: typeof fetchRemoteTagCommits,
 * }} [deps]
 */
export async function findMatchingReleaseForCommit(owner, repo, commitSha, deps = {}) {
  const apiGet = deps.apiGet ?? githubApiGet;
  const getTagCommits = deps.getTagCommits ?? fetchRemoteTagCommits;
  const targetSha = commitSha.toLowerCase();

  const releases = await fetchPublishedReleases(owner, repo, { apiGet });
  if (releases.length === 0) {
    return {
      release: null,
      releases: [],
      tagCommits: new Map(),
      error: `Repository "${owner}/${repo}" has no published (non-draft, non-prerelease) GitHub Releases.`,
    };
  }

  const tagCommits = getTagCommits(owner, repo);

  for (const rel of releases) {
    let tagSha = tagCommits.get(rel.tag_name);
    if (!tagSha) {
      try {
        const commitObj = await apiGet(`/repos/${owner}/${repo}/commits/${encodeURIComponent(rel.tag_name)}`);
        if (commitObj?.sha) {
          tagSha = String(commitObj.sha).toLowerCase();
          tagCommits.set(rel.tag_name, tagSha);
        }
      } catch {
        // Ignore unresolvable tag
      }
    }
    if (tagSha === targetSha) {
      return { release: rel, releases, tagCommits, error: null };
    }
  }

  const recentSummary = releases
    .slice(0, 5)
    .map((r) => `${r.tag_name} (${(tagCommits.get(r.tag_name) ?? 'unknown').slice(0, 7)})`)
    .join(', ');

  return {
    release: null,
    releases,
    tagCommits,
    error: `Pinned submodule commit ${targetSha.slice(0, 7)} does not match any published GitHub Release tag on "${owner}/${repo}". Recent releases: ${recentSummary}.`,
  };
}

/**
 * Verify that `owner/repo` includes an automated GitHub Actions release workflow under `.github/workflows/`.
 * Checks at `commitSha` first, then falls back to `defaultBranch` (for repos that backfilled a tag after merging CI).
 *
 * @param {string} owner
 * @param {string} repo
 * @param {string} commitSha
 * @param {string} defaultBranch
 * @param {{ apiGet?: typeof githubApiGet }} [deps]
 */
export async function checkAutomatedReleaseWorkflow(owner, repo, commitSha, defaultBranch = 'main', deps = {}) {
  const apiGet = deps.apiGet ?? githubApiGet;
  const refsToCheck = [commitSha, defaultBranch].filter(Boolean);
  const matchedWorkflows = [];

  for (const ref of refsToCheck) {
    let entries;
    try {
      entries = await apiGet(`/repos/${owner}/${repo}/contents/.github/workflows?ref=${encodeURIComponent(ref)}`);
    } catch {
      continue;
    }
    if (!Array.isArray(entries)) continue;

    const yamlFiles = entries.filter(
      (e) => e?.type === 'file' && typeof e.name === 'string' && /\.ya?ml$/i.test(e.name),
    );

    for (const wf of yamlFiles) {
      try {
        const fileData = await apiGet(
          `/repos/${owner}/${repo}/contents/.github/workflows/${encodeURIComponent(wf.name)}?ref=${encodeURIComponent(ref)}`,
        );
        const content = fileData?.content
          ? Buffer.from(fileData.content, 'base64').toString('utf8')
          : '';
        if (RELEASE_WORKFLOW_PATTERNS.some((re) => re.test(content))) {
          matchedWorkflows.push(wf.name);
        }
      } catch {
        // Ignore unreadable file
      }
    }

    if (matchedWorkflows.length > 0) {
      return { hasAutomatedRelease: true, matchedWorkflows };
    }
  }

  return { hasAutomatedRelease: false, matchedWorkflows: [] };
}

/**
 * Verify that `owner/repo` declares an open-source license (via GitHub license detection or root LICENSE file).
 *
 * @param {string} owner
 * @param {string} repo
 * @param {{ licenseSpdx: string | null, licenseName: string | null }} repoMeta
 * @param {string} commitSha
 * @param {{ apiGet?: typeof githubApiGet }} [deps]
 */
export async function checkOpenSourceLicense(owner, repo, repoMeta, commitSha, deps = {}) {
  const apiGet = deps.apiGet ?? githubApiGet;
  if (repoMeta.licenseSpdx) {
    return {
      hasLicense: true,
      licenseId: repoMeta.licenseSpdx,
      warning: null,
    };
  }

  try {
    const rootEntries = await apiGet(
      `/repos/${owner}/${repo}/contents?ref=${encodeURIComponent(commitSha)}`,
    );
    if (Array.isArray(rootEntries)) {
      const licFile = rootEntries.find(
        (e) =>
          e?.type === 'file' &&
          Number(e.size ?? 0) > 0 &&
          /^(?:LICENSE|LICENCE|COPYING)(?:\..+)?$/i.test(String(e.name)),
      );
      if (licFile) {
        return {
          hasLicense: true,
          licenseId: 'Custom / Unrecognized SPDX',
          warning: `Found "${licFile.name}" in "${owner}/${repo}", though GitHub could not automatically classify its SPDX license ID.`,
        };
      }
    }
  } catch {
    // Fall through to failure
  }

  return {
    hasLicense: false,
    licenseId: null,
    warning: null,
  };
}

/**
 * Select the firmware `.bin` asset from a GitHub Release's `assets` list.
 *
 * @param {Array<{ name: string, size?: number, digest?: string | null, url?: string, browser_download_url?: string }>} assets
 * @param {string} repo
 */
export function selectReleaseBinaryAsset(assets, repo) {
  const binAssets = (assets ?? []).filter(
    (a) =>
      typeof a?.name === 'string' &&
      a.name.toLowerCase().endsWith('.bin') &&
      !a.name.toLowerCase().includes('bootloader'),
  );

  if (binAssets.length === 0) {
    return {
      asset: null,
      error: 'Release does not have any firmware ".bin" asset attached.',
    };
  }

  if (binAssets.length === 1) {
    return { asset: binAssets[0], error: null };
  }

  const repoLower = repo.toLowerCase();
  const repoMatches = binAssets.filter((a) => a.name.toLowerCase().startsWith(repoLower));
  if (repoMatches.length === 1) {
    return { asset: repoMatches[0], error: null };
  }

  return {
    asset: null,
    error: `Release has multiple ".bin" assets (${binAssets.map((a) => a.name).join(', ')}) and none uniquely matches "${repo}*.bin".`,
  };
}

/**
 * Download `SHA256SUMS.txt` from a release's assets when present.
 * @param {Array<{ name: string, url?: string, browser_download_url?: string }>} assets
 * @param {{ downloadAsset?: typeof downloadReleaseAsset }} [deps]
 * @returns {Promise<string | null>}
 */
export async function fetchReleaseSha256Sums(assets, deps = {}) {
  const downloadAsset = deps.downloadAsset ?? downloadReleaseAsset;
  const sumsAsset = (assets ?? []).find(
    (a) => typeof a?.name === 'string' && /^sha256sums(?:\.txt)?$/i.test(a.name),
  );
  if (!sumsAsset) return null;
  const buf = await downloadAsset(sumsAsset);
  return buf.toString('utf8');
}

/**
 * Locate and load `*.descriptor.json` according to the 3-step lookup precedence:
 * 1. GitHub Release asset matching `*.descriptor.json` on the pinned release tag
 * 2. Committed root file in the pinned submodule (`descriptor.json` or `<repo>.descriptor.json`)
 * 3. Maintainer-only fallback `overrides/<owner>/<repo>/descriptor.json` in `repoRoot`
 *
 * @param {{
 *   owner: string,
 *   repo: string,
 *   commitSha: string,
 *   release: { tag_name: string, assets?: Array<any> },
 *   repoRoot: string,
 *   sha256SumsText?: string | null,
 * }} params
 * @param {{
 *   apiGet?: typeof githubApiGet,
 *   downloadAsset?: typeof downloadReleaseAsset,
 * }} [deps]
 */
export async function resolveFirmwareDescriptor(params, deps = {}) {
  const { owner, repo, commitSha, release, repoRoot, sha256SumsText } = params;
  const apiGet = deps.apiGet ?? githubApiGet;
  const downloadAsset = deps.downloadAsset ?? downloadReleaseAsset;

  // 1. GitHub Release asset matching `*.descriptor.json`
  const descriptorAssets = (release.assets ?? []).filter(
    (a) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.descriptor.json'),
  );
  if (descriptorAssets.length > 0) {
    const repoLower = repo.toLowerCase();
    const chosen =
      descriptorAssets.find((a) => a.name.toLowerCase().startsWith(repoLower)) ?? descriptorAssets[0];
    const buf = await downloadAsset(chosen);
    const actualSha = sha256Hex(buf);

    if (chosen.digest) {
      const expected = String(chosen.digest).replace(/^sha256:/i, '').toLowerCase();
      if (/^[a-f0-9]{64}$/.test(expected) && expected !== actualSha) {
        throw new Error(
          `Descriptor asset "${chosen.name}" SHA-256 mismatch against GitHub digest (expected ${expected}, got ${actualSha}).`,
        );
      }
    }
    if (sha256SumsText) {
      const sums = parseSha256Sums(sha256SumsText);
      const expectedFromSums = sums.get(chosen.name);
      if (expectedFromSums && expectedFromSums !== actualSha) {
        throw new Error(
          `Descriptor asset "${chosen.name}" SHA-256 mismatch against SHA256SUMS.txt (expected ${expectedFromSums}, got ${actualSha}).`,
        );
      }
    }

    return {
      source: 'release-asset',
      sourceLabel: `Release asset (${chosen.name})`,
      rawText: buf.toString('utf8'),
    };
  }

  // 2. Committed file at the root of the pinned submodule (`descriptor.json` or `<repo>.descriptor.json`)
  const candidateNames = [`${repo}.descriptor.json`, 'descriptor.json'];
  const submoduleDir = path.join(repoRoot, 'firmwares', owner, repo);

  for (const fileName of candidateNames) {
    const localCandidate = path.join(submoduleDir, fileName);
    if (existsSync(localCandidate)) {
      return {
        source: 'submodule',
        sourceLabel: `Submodule root (${fileName})`,
        rawText: readFileSync(localCandidate, 'utf8'),
      };
    }
  }

  // Remote fallback at exact pinned `commitSha` when submodule worktree isn't checked out locally
  for (const fileName of candidateNames) {
    try {
      const fileData = await apiGet(
        `/repos/${owner}/${repo}/contents/${encodeURIComponent(fileName)}?ref=${encodeURIComponent(commitSha)}`,
      );
      if (fileData?.content) {
        return {
          source: 'submodule',
          sourceLabel: `Repository root @ ${commitSha.slice(0, 7)} (${fileName})`,
          rawText: Buffer.from(fileData.content, 'base64').toString('utf8'),
        };
      }
    } catch {
      // Not present in upstream repo at pinned commit
    }
  }

  // 3. Maintainer-only fallback `overrides/<owner>/<repo>/descriptor.json`
  const overridePath = path.join(repoRoot, 'overrides', owner, repo, 'descriptor.json');
  if (existsSync(overridePath)) {
    return {
      source: 'override',
      sourceLabel: `Maintainer override (overrides/${owner}/${repo}/descriptor.json)`,
      rawText: readFileSync(overridePath, 'utf8'),
    };
  }

  return null;
}
