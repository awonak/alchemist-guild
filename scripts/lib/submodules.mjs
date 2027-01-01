import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const SUBMODULE_PATH_RE = /^firmwares\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const GITHUB_HTTPS_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/**
 * Parse `.gitmodules` content and validate Alchemist Guild path & HTTPS URL conventions.
 * @param {string} text
 */
export function parseGitmodules(text) {
  /** @type {Array<{ sectionName: string, path: string, url: string, branch?: string }>} */
  const rawSections = [];
  let current = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;

    const headerMatch = line.match(/^\[submodule\s+"([^"]+)"\]$/);
    if (headerMatch) {
      current = { sectionName: headerMatch[1], path: '', url: '' };
      rawSections.push(current);
      continue;
    }

    if (!current) continue;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].toLowerCase();
    const val = kvMatch[2].trim();
    if (key === 'path') current.path = val;
    else if (key === 'url') current.url = val;
    else if (key === 'branch') current.branch = val;
  }

  const entries = [];
  const errors = [];
  const seenPaths = new Set();

  for (const sec of rawSections) {
    if (!sec.path) {
      errors.push(`Submodule "${sec.sectionName}" in .gitmodules is missing a "path" entry.`);
      continue;
    }
    if (!sec.url) {
      errors.push(`Submodule "${sec.sectionName}" (${sec.path}) in .gitmodules is missing a "url" entry.`);
      continue;
    }

    if (seenPaths.has(sec.path.toLowerCase())) {
      errors.push(`Duplicate submodule path "${sec.path}" in .gitmodules.`);
      continue;
    }
    seenPaths.add(sec.path.toLowerCase());

    const pathMatch = sec.path.match(SUBMODULE_PATH_RE);
    if (!pathMatch) {
      errors.push(
        `Submodule path "${sec.path}" violates Alchemist Guild convention: must be "firmwares/<github-user>/<repo>".`,
      );
      continue;
    }

    const [, user, repo] = pathMatch;
    const urlMatch = sec.url.match(GITHUB_HTTPS_URL_RE);
    if (!urlMatch) {
      errors.push(
        `Submodule "${sec.path}" URL "${sec.url}" must be a public GitHub HTTPS URL ("https://github.com/${user}/${repo}.git"). SSH URLs are not allowed.`,
      );
      continue;
    }

    const [, urlOwner, urlRepo] = urlMatch;
    if (urlOwner.toLowerCase() !== user.toLowerCase() || urlRepo.toLowerCase() !== repo.toLowerCase()) {
      errors.push(
        `Submodule "${sec.path}" URL "${sec.url}" owner/repo (${urlOwner}/${urlRepo}) does not match path (${user}/${repo}).`,
      );
      continue;
    }

    entries.push({
      sectionName: sec.sectionName,
      path: sec.path,
      url: sec.url,
      user,
      repo,
    });
  }

  return { entries, errors };
}

/**
 * Read gitlink (`160000`) entries from the repository index/tree.
 * @param {string} repoRoot
 * @returns {Map<string, string>} map of relative path -> 40-char commit SHA
 */
export function readGitlinks(repoRoot) {
  const out = execFileSync('git', ['ls-files', '--stage'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const map = new Map();
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    // Format: `<mode> <sha> <stage>\t<path>`
    const match = line.match(/^(\d+)\s+([0-9a-f]{40})\s+\d+\t(.+)$/);
    if (!match) continue;
    const [, mode, sha, filePath] = match;
    if (mode === '160000') {
      map.set(filePath.trim(), sha);
    }
  }
  return map;
}

/**
 * Discover all firmware submodules in `repoRoot`, combining `.gitmodules` and gitlink SHAs.
 * @param {string} repoRoot
 */
export function discoverSubmodules(repoRoot) {
  const gitmodulesPath = path.join(repoRoot, '.gitmodules');
  const gitlinks = readGitlinks(repoRoot);

  if (!existsSync(gitmodulesPath)) {
    const orphanErrors = [];
    for (const [linkPath, sha] of gitlinks.entries()) {
      orphanErrors.push(
        `Gitlink "${linkPath}" (${sha.slice(0, 7)}) exists in git index without a .gitmodules file.`,
      );
    }
    return { submodules: [], errors: orphanErrors };
  }

  const text = readFileSync(gitmodulesPath, 'utf8');
  const { entries, errors } = parseGitmodules(text);
  const submodules = [];
  const matchedPaths = new Set();

  for (const entry of entries) {
    const commitSha = gitlinks.get(entry.path);
    if (!commitSha) {
      errors.push(
        `Submodule "${entry.path}" is listed in .gitmodules but has no 160000 gitlink commit entry in git.`,
      );
      continue;
    }
    matchedPaths.add(entry.path);
    submodules.push({
      ...entry,
      commitSha,
    });
  }

  for (const [linkPath, sha] of gitlinks.entries()) {
    if (!matchedPaths.has(linkPath)) {
      errors.push(
        `Gitlink "${linkPath}" (${sha.slice(0, 7)}) exists in git index but is missing from .gitmodules.`,
      );
    }
  }

  submodules.sort((a, b) =>
    `${a.user}/${a.repo}`.localeCompare(`${b.user}/${b.repo}`, 'en', { sensitivity: 'base' }),
  );

  return { submodules, errors };
}

/**
 * Parse `@username` maintainer handles from `.github/CODEOWNERS` text.
 * Excludes team handles containing `/` unless needed; keeps lowercase GitHub logins.
 * @param {string} codeownersText
 * @returns {Set<string>}
 */
export function parseCodeownersMaintainers(codeownersText) {
  const maintainers = new Set();
  for (const rawLine of codeownersText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const tokens = line.split(/\s+/).slice(1);
    for (const tok of tokens) {
      if (tok.startsWith('@') && !tok.includes('/')) {
        maintainers.add(tok.slice(1).toLowerCase());
      }
    }
  }
  return maintainers;
}
