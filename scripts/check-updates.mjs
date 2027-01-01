#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchPublishedReleases,
  fetchRemoteTagCommits,
  githubApiGet,
  selectReleaseBinaryAsset,
} from './lib/github.mjs';
import { discoverSubmodules } from './lib/submodules.mjs';

function sanitizeBranchSegment(value) {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Inspect all firmware submodules and identify upstream repositories that have a newer
 * published (non-draft, non-prerelease) GitHub Release with a valid `.bin` asset attached.
 *
 * @param {{ repoRoot: string }} options
 * @param {Record<string, any>} [deps]
 */
export async function detectFirmwareUpdates(options, deps = {}) {
  const { repoRoot } = options;
  const apiGet = deps.apiGet ?? githubApiGet;
  const getTagCommits = deps.getTagCommits ?? fetchRemoteTagCommits;

  const { submodules, errors } = discoverSubmodules(repoRoot);
  if (errors.length > 0) {
    throw new Error(`Invalid .gitmodules configuration:\n- ${errors.join('\n- ')}`);
  }

  const updates = [];

  for (const sub of submodules) {
    const { user, repo, commitSha } = sub;
    const releases = await (deps.fetchPublishedReleases ?? fetchPublishedReleases)(user, repo, {
      apiGet,
    });
    if (releases.length === 0) continue;

    // Prefer `/releases/latest` so maintenance backports on older branches do not downgrade
    let latestRelease = releases[0];
    try {
      const latestApi = await apiGet(`/repos/${user}/${repo}/releases/latest`);
      if (latestApi && !latestApi.draft && !latestApi.prerelease && latestApi.tag_name) {
        latestRelease = latestApi;
      }
    } catch {
      // Fall back to `releases[0]`
    }

    const tagCommits = getTagCommits(user, repo);
    const currentRelease = releases.find(
      (r) => tagCommits.get(r.tag_name) === commitSha.toLowerCase(),
    );

    let latestCommitSha = tagCommits.get(latestRelease.tag_name);
    if (!latestCommitSha) {
      try {
        const commitObj = await apiGet(
          `/repos/${user}/${repo}/commits/${encodeURIComponent(latestRelease.tag_name)}`,
        );
        if (commitObj?.sha) {
          latestCommitSha = String(commitObj.sha).toLowerCase();
        }
      } catch {
        // Ignore unresolvable tag
      }
    }

    if (!latestCommitSha || latestCommitSha === commitSha.toLowerCase()) {
      continue;
    }

    // Ensure the release `.bin` asset is already uploaded before opening a bump PR
    const binSelection = selectReleaseBinaryAsset(latestRelease.assets ?? [], repo);
    if (binSelection.error || !binSelection.asset) {
      console.warn(
        `[updates] Skipping ${user}/${repo} ${latestRelease.tag_name}: ${binSelection.error} (will retry on next run).`,
      );
      continue;
    }

    const branchName = `bump/${sanitizeBranchSegment(user)}-${sanitizeBranchSegment(repo)}-${sanitizeBranchSegment(latestRelease.tag_name)}`;

    updates.push({
      submodule: sub,
      currentTag: currentRelease?.tag_name ?? commitSha.slice(0, 7),
      currentCommitSha: commitSha,
      latestTag: latestRelease.tag_name,
      latestCommitSha,
      latestReleaseUrl:
        latestRelease.html_url ??
        `https://github.com/${user}/${repo}/releases/tag/${encodeURIComponent(latestRelease.tag_name)}`,
      binAssetName: binSelection.asset.name,
      binAssetSize: Number(binSelection.asset.size ?? 0),
      branchName,
    });
  }

  return updates;
}

async function hasExistingOpenPr(guildRepo, branchName) {
  const [guildOwner] = guildRepo.split('/');
  const prs = await githubApiGet(
    `/repos/${guildRepo}/pulls?state=open&head=${encodeURIComponent(`${guildOwner}:${branchName}`)}`,
  );
  return Array.isArray(prs) && prs.length > 0 ? prs[0] : null;
}

async function createPullRequest(guildRepo, { title, body, head, base }) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (token) {
    const res = await fetch(`https://api.github.com/repos/${guildRepo}/pulls`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'alchemist-guild-ci',
      },
      body: JSON.stringify({ title, body, head, base }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Failed creating PR for ${head} (HTTP ${res.status}): ${errText}`);
    }
    return res.json();
  }

  const out = execFileSync(
    'gh',
    [
      'api',
      '-X',
      'POST',
      `repos/${guildRepo}/pulls`,
      '-f',
      `title=${title}`,
      '-f',
      `body=${body}`,
      '-f',
      `head=${head}`,
      '-f',
      `base=${base}`,
    ],
    { encoding: 'utf8' },
  );
  return JSON.parse(out);
}

function applyAndOpenPrs(repoRoot, guildRepo, baseBranch, updates) {
  const startHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).trim();

  return (async () => {
    const openedPrs = [];
    for (const upd of updates) {
      const existing = await hasExistingOpenPr(guildRepo, upd.branchName);
      if (existing) {
        console.log(
          `[updates] Open bump PR already exists for ${upd.submodule.user}/${upd.submodule.repo} ${upd.latestTag}: ${existing.html_url}`,
        );
        continue;
      }

      try {
        execFileSync('git', ['checkout', '-B', upd.branchName, startHead], {
          cwd: repoRoot,
          stdio: 'inherit',
        });

        // Update submodule gitlink pointer directly without cloning nested SDK/libDaisy trees
        execFileSync(
          'git',
          [
            'update-index',
            '--cacheinfo',
            `160000,${upd.latestCommitSha},${upd.submodule.path}`,
          ],
          { cwd: repoRoot, stdio: 'inherit' },
        );

        const title = `chore(firmware): bump ${upd.submodule.user}/${upd.submodule.repo} to ${upd.latestTag}`;
        execFileSync('git', ['commit', '-m', title], { cwd: repoRoot, stdio: 'inherit' });
        execFileSync('git', ['push', '--force-with-lease', '-u', 'origin', upd.branchName], {
          cwd: repoRoot,
          stdio: 'inherit',
        });

        const body = [
          `Automated release bump for **[\`${upd.submodule.user}/${upd.submodule.repo}\`](https://github.com/${upd.submodule.user}/${upd.submodule.repo})**.`,
          '',
          `- **Previous version:** \`${upd.currentTag}\` (\`${upd.currentCommitSha.slice(0, 7)}\`)`,
          `- **New release:** [\`${upd.latestTag}\`](${upd.latestReleaseUrl}) (\`${upd.latestCommitSha.slice(0, 7)}\`)`,
          `- **Release binary:** \`${upd.binAssetName}\` (${Math.round(upd.binAssetSize / 1024)} KiB)`,
          '',
          '_This pull request will be validated automatically by `validate-pr.yml` before merging._',
        ].join('\n');

        const pr = await createPullRequest(guildRepo, {
          title,
          body,
          head: upd.branchName,
          base: baseBranch,
        });
        console.log(`[updates] Opened bump PR: ${pr.html_url}`);
        openedPrs.push(pr);
      } finally {
        execFileSync('git', ['checkout', '--force', startHead], {
          cwd: repoRoot,
          stdio: 'ignore',
        });
      }
    }
    return openedPrs;
  })();
}

async function main() {
  const repoRoot = process.cwd();
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const guildRepo = process.env.GITHUB_REPOSITORY || 'awonak/alchemist-guild';
  const baseBranch = process.env.BASE_BRANCH || 'main';

  const updates = await detectFirmwareUpdates({ repoRoot });
  if (updates.length === 0) {
    console.log('[updates] All pinned firmware submodules are up to date.');
    return;
  }

  for (const u of updates) {
    console.log(
      `[updates] Found update for ${u.submodule.user}/${u.submodule.repo}: ${u.currentTag} (${u.currentCommitSha.slice(0, 7)}) -> ${u.latestTag} (${u.latestCommitSha.slice(0, 7)}) [${u.binAssetName}]`,
    );
  }

  if (!apply) {
    console.log('[updates] Dry run complete (pass --apply to create branches and open bump PRs).');
    return;
  }

  await applyAndOpenPrs(repoRoot, guildRepo, baseBranch, updates);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
