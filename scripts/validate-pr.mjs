#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyFirmwareBinary } from './lib/binary-check.mjs';
import { validateDescriptor } from './lib/descriptor-check.mjs';
import {
  checkAutomatedReleaseWorkflow,
  checkOpenSourceLicense,
  downloadReleaseAsset,
  fetchReleaseSha256Sums,
  fetchRepoMetadata,
  findMatchingReleaseForCommit,
  resolveFirmwareDescriptor,
  selectReleaseBinaryAsset,
} from './lib/github.mjs';
import { discoverManualFirmwares, validateSingleManualFirmware } from './lib/manual.mjs';
import { discoverSubmodules, parseCodeownersMaintainers } from './lib/submodules.mjs';

export const PR_COMMENT_MARKER = '<!-- alchemist-guild-pr-validation -->';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(2)} MiB`;
}

/**
 * Validate a single firmware entry end-to-end against Alchemist Guild compliance rules.
 *
 * @param {{
 *   user: string,
 *   repo: string,
 *   path: string,
 *   url: string,
 *   commitSha: string,
 * }} submodule
 * @param {{ repoRoot: string }} context
 * @param {Record<string, any>} [deps]
 */
export async function validateSingleFirmware(submodule, context, deps = {}) {
  const { user, repo, commitSha } = submodule;
  const { repoRoot } = context;
  const errors = [];
  const warnings = [];

  let repoMeta = null;
  let licenseResult = null;
  let release = null;
  let workflowResult = null;
  let descriptorSource = null;
  let descriptorResult = null;
  let binaryAsset = null;
  let binaryResult = null;

  // 1. Fetch upstream repository metadata & license
  try {
    repoMeta = await (deps.fetchRepoMetadata ?? fetchRepoMetadata)(user, repo, deps);
    licenseResult = await (deps.checkOpenSourceLicense ?? checkOpenSourceLicense)(
      user,
      repo,
      repoMeta,
      commitSha,
      deps,
    );
    if (!licenseResult.hasLicense) {
      errors.push(
        `Repository "${user}/${repo}" has no recognized open-source license (add an OSI-approved LICENSE file).`,
      );
    } else if (licenseResult.warning) {
      warnings.push(licenseResult.warning);
    }
  } catch (err) {
    errors.push(
      `Failed to fetch repository metadata for "${user}/${repo}": ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      id: `${user}/${repo}`,
      submodule,
      valid: false,
      errors,
      warnings,
      tag: null,
      license: null,
      workflows: [],
      descriptorSource: null,
      descriptorSummary: null,
      binaryAssetName: null,
      binaryResult: null,
    };
  }

  // 2. Match pinned submodule commit SHA to a published, non-draft, non-prerelease GitHub Release tag
  try {
    const matchRes = await (deps.findMatchingReleaseForCommit ?? findMatchingReleaseForCommit)(
      user,
      repo,
      commitSha,
      deps,
    );
    if (matchRes.error || !matchRes.release) {
      errors.push(matchRes.error ?? `No matching GitHub Release found for ${commitSha.slice(0, 7)}.`);
    } else {
      release = matchRes.release;
    }
  } catch (err) {
    errors.push(
      `Failed checking GitHub Releases for "${user}/${repo}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 3. Automated GitHub Actions release workflow check
  try {
    workflowResult = await (deps.checkAutomatedReleaseWorkflow ?? checkAutomatedReleaseWorkflow)(
      user,
      repo,
      commitSha,
      repoMeta.defaultBranch,
      deps,
    );
    if (!workflowResult.hasAutomatedRelease) {
      warnings.push(
        `Repository "${user}/${repo}" does not have an automated GitHub Release workflow under ".github/workflows/" (recommended: release-please or action-gh-release).`,
      );
    }
  } catch (err) {
    warnings.push(
      `Could not inspect ".github/workflows" for "${user}/${repo}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (release) {
    // Optional SHA256SUMS.txt attached to release
    let sha256SumsText = null;
    try {
      sha256SumsText = await (deps.fetchReleaseSha256Sums ?? fetchReleaseSha256Sums)(
        release.assets ?? [],
        deps,
      );
    } catch (err) {
      errors.push(
        `Failed downloading SHA256SUMS.txt from release "${release.tag_name}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 4. HostLink `*.descriptor.json` resolution & validation
    try {
      const resolved = await (deps.resolveFirmwareDescriptor ?? resolveFirmwareDescriptor)(
        {
          owner: user,
          repo,
          commitSha,
          release,
          repoRoot,
          sha256SumsText,
        },
        deps,
      );

      if (!resolved) {
        errors.push(
          `No HostLink "*.descriptor.json" found on release "${release.tag_name}" or at repository root (attach "<target>-<tag>.descriptor.json" to your GitHub Release).`,
        );
      } else {
        descriptorSource = resolved.sourceLabel;
        if (resolved.source === 'override') {
          warnings.push(
            `Using temporary maintainer override descriptor ("overrides/${user}/${repo}/descriptor.json") until upstream publishes "*.descriptor.json".`,
          );
        }
        descriptorResult = validateDescriptor(resolved.rawText);
        errors.push(...descriptorResult.errors);
        warnings.push(...descriptorResult.warnings);
      }
    } catch (err) {
      errors.push(
        `Failed resolving HostLink descriptor for "${user}/${repo}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 5. Release `.bin` asset download, ARM Cortex-M7 vector-table & SHA-256 check
    const selectedBin = selectReleaseBinaryAsset(release.assets ?? [], repo);
    if (selectedBin.error || !selectedBin.asset) {
      errors.push(selectedBin.error ?? 'No ".bin" asset found on release.');
    } else {
      binaryAsset = selectedBin.asset;
      try {
        const binBuf = await (deps.downloadReleaseAsset ?? downloadReleaseAsset)(binaryAsset);
        binaryResult = verifyFirmwareBinary(binBuf, {
          assetName: binaryAsset.name,
          expectedAssetDigest: binaryAsset.digest ?? null,
          sha256SumsText,
        });
        errors.push(...binaryResult.errors);
        warnings.push(...binaryResult.warnings);
      } catch (err) {
        errors.push(
          `Failed downloading or verifying binary "${binaryAsset.name}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  return {
    id: `${user}/${repo}`,
    submodule,
    valid: errors.length === 0,
    errors,
    warnings,
    tag: release?.tag_name ?? null,
    license: licenseResult?.licenseId ?? null,
    workflows: workflowResult?.matchedWorkflows ?? [],
    descriptorSource,
    descriptorSummary: descriptorResult?.summary ?? null,
    binaryAssetName: binaryAsset?.name ?? null,
    binaryResult,
  };
}

/**
 * Determine whether `prAuthor` is authorized to modify maintainer-only `overrides/**` files.
 *
 * @param {{
 *   prAuthor?: string | null,
 *   authorAssociation?: string | null,
 *   maintainers: Set<string>,
 * }} params
 */
export function isMaintainerAuthorized({ prAuthor, authorAssociation, maintainers }) {
  const login = (prAuthor ?? '').trim().toLowerCase();
  if (login === 'github-actions[bot]' || login === 'app/github-actions') {
    return true;
  }
  if (login && maintainers.has(login)) {
    return true;
  }
  const assoc = (authorAssociation ?? '').trim().toUpperCase();
  if (assoc === 'OWNER' || assoc === 'MEMBER') {
    return true;
  }
  return false;
}

/**
 * Render a Markdown compliance report for `$GITHUB_STEP_SUMMARY` and sticky PR comments.
 *
 * @param {{
 *   globalErrors: string[],
 *   globalWarnings: string[],
 *   results: Array<Awaited<ReturnType<typeof validateSingleFirmware>>>,
 * }} report
 */
export function renderValidationMarkdown(report) {
  const { globalErrors, globalWarnings, results } = report;
  const hasErrors = globalErrors.length > 0 || results.some((r) => !r.valid);
  const hasWarnings = globalWarnings.length > 0 || results.some((r) => r.warnings.length > 0);

  const statusHeadline = hasErrors
    ? 'FAILED — Compliance checks did not pass'
    : hasWarnings
      ? 'PASSED WITH WARNINGS — Ready for review'
      : 'PASSED — All Alchemist Guild compliance checks succeeded';

  const lines = [
    PR_COMMENT_MARKER,
    `## Alchemist Guild PR Validation: ${statusHeadline}`,
    '',
  ];

  if (results.length > 0) {
    lines.push(
      '| Firmware | Pinned Release | License | Release CI | Binary Asset & SHA-256 | HostLink Descriptor | Status |',
      '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
    );
    for (const res of results) {
      const tagCell = res.tag
        ? `\`${res.tag}\` (\`${res.submodule.commitSha.slice(0, 7)}\`)`
        : `Unmatched (\`${res.submodule.commitSha.slice(0, 7)}\`)`;
      const licCell = res.license ? `\`${res.license}\`` : 'Missing';
      const ciCell = res.workflows.length > 0 ? res.workflows.map((w) => `\`${w}\``).join(', ') : 'Missing';
      const binCell =
        res.binaryAssetName && res.binaryResult
          ? `\`${res.binaryAssetName}\` (${formatBytes(res.binaryResult.byteLength)}, \`${res.binaryResult.sha256.slice(0, 12)}…\`)`
          : 'Invalid / Missing';
      const descSummary = res.descriptorSummary;
      const descCell =
        res.descriptorSource && descSummary
          ? `${res.descriptorSource} (${descSummary.pagerPages} pg, ${descSummary.buttonCount} btn, ${descSummary.jackCount} jack)`
          : 'Invalid / Missing';
      const statusCell = !res.valid
        ? 'Fail'
        : res.warnings.length > 0
          ? `Pass (${res.warnings.length} warn)`
          : 'Pass';

      lines.push(
        `| **${res.id}** | ${tagCell} | ${licCell} | ${ciCell} | ${binCell} | ${descCell} | **${statusCell}** |`,
      );
    }
    lines.push('');
  } else if (!hasErrors) {
    lines.push('_No firmware submodule or override changes detected in this pull request._', '');
  }

  const allErrors = [
    ...globalErrors,
    ...results.flatMap((r) => r.errors.map((e) => `**${r.id}:** ${e}`)),
  ];
  if (allErrors.length > 0) {
    lines.push('### Blocking Errors', '');
    for (const err of allErrors) {
      lines.push(`- ${err}`);
    }
    lines.push('');
  }

  const allWarnings = [
    ...globalWarnings,
    ...results.flatMap((r) => r.warnings.map((w) => `**${r.id}:** ${w}`)),
  ];
  if (allWarnings.length > 0) {
    lines.push('### Non-Blocking Warnings', '');
    for (const warn of allWarnings) {
      lines.push(`- ${warn}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function readGitDiffFiles(repoRoot, baseRef, headRef) {
  const out = execFileSync('git', ['diff', '--name-only', `${baseRef}...${headRef}`], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function readGitlinksAtRef(repoRoot, gitRef) {
  try {
    const out = execFileSync('git', ['ls-tree', '-r', gitRef], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const map = new Map();
    for (const line of out.split(/\r?\n/)) {
      const match = line.match(/^(\d+)\s+commit\s+([0-9a-f]{40})\t(.+)$/);
      if (match && match[1] === '160000') {
        map.set(match[3].trim(), match[2]);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

function readCodeownersFromRefOrDisk(repoRoot, baseRef) {
  if (baseRef) {
    try {
      return execFileSync('git', ['show', `${baseRef}:.github/CODEOWNERS`], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      // Fall back to working tree if base branch predates CODEOWNERS
    }
  }
  const diskPath = path.join(repoRoot, '.github', 'CODEOWNERS');
  return existsSync(diskPath) ? readFileSync(diskPath, 'utf8') : '';
}

function findRegularFilesInsideFirmwares(repoRoot) {
  const out = execFileSync('git', ['ls-files', '--stage', '--', 'firmwares'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  const invalidFiles = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = line.match(/^(\d+)\s+[0-9a-f]{40}\s+\d+\t(.+)$/);
    if (!match) continue;
    const [, mode, filePath] = match;
    if (mode !== '160000' && filePath !== 'firmwares/.gitkeep' && filePath !== 'firmwares/README.md') {
      invalidFiles.push(filePath);
    }
  }
  return invalidFiles;
}

function parseCliArgs(argv) {
  const opts = {
    base: null,
    head: 'HEAD',
    all: false,
    target: null,
    prAuthor: process.env.PR_AUTHOR || null,
    authorAssociation: process.env.PR_AUTHOR_ASSOCIATION || null,
    summaryOut: process.env.SUMMARY_OUT || null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') opts.all = true;
    else if (arg === '--base') opts.base = argv[++i] ?? null;
    else if (arg === '--head') opts.head = argv[++i] ?? 'HEAD';
    else if (arg === '--target') opts.target = argv[++i] ?? null;
    else if (arg === '--pr-author') opts.prAuthor = argv[++i] ?? null;
    else if (arg === '--author-association') opts.authorAssociation = argv[++i] ?? null;
    else if (arg === '--summary-out') opts.summaryOut = argv[++i] ?? null;
  }

  if (!opts.base && process.env.GITHUB_BASE_REF && !opts.all && !opts.target) {
    opts.base = `origin/${process.env.GITHUB_BASE_REF}`;
  }

  return opts;
}

async function main() {
  const repoRoot = process.cwd();
  const opts = parseCliArgs(process.argv.slice(2));
  const globalErrors = [];
  const globalWarnings = [];

  // Guard against non-submodule regular files committed inside `firmwares/`
  const regularFilesInFirmwares = findRegularFilesInsideFirmwares(repoRoot);
  if (regularFilesInFirmwares.length > 0) {
    globalErrors.push(
      `Regular files were committed inside "firmwares/" (${regularFilesInFirmwares.slice(0, 5).join(', ')}). Entries under "firmwares/<user>/<repo>" must be Git submodules (git submodule add https://github.com/<user>/<repo>.git firmwares/<user>/<repo>).`,
    );
  }

  const { submodules, errors: submoduleErrors } = discoverSubmodules(repoRoot);
  globalErrors.push(...submoduleErrors);

  const { entries: manualEntries, errors: manualErrors } = discoverManualFirmwares(repoRoot);
  globalErrors.push(...manualErrors);

  // Detect duplicate IDs across firmwares/ submodules and manual/ entries
  const submoduleIds = new Set(submodules.map((s) => `${s.user}/${s.repo}`.toLowerCase()));
  for (const entry of manualEntries) {
    const id = `${entry.user}/${entry.repo}`;
    if (submoduleIds.has(id.toLowerCase())) {
      globalErrors.push(
        `Duplicate firmware "${id}": exists in both "firmwares/" submodules and "manual/". Remove one.`,
      );
    }
  }

  let targets = submodules;
  let manualTargets = manualEntries;

  if (opts.target) {
    const want = opts.target.toLowerCase();
    targets = submodules.filter((s) => `${s.user}/${s.repo}`.toLowerCase() === want);
    manualTargets = manualEntries.filter((m) => `${m.user}/${m.repo}`.toLowerCase() === want);
    if (targets.length === 0 && manualTargets.length === 0) {
      globalErrors.push(
        `Requested target "${opts.target}" was not found in .gitmodules or manual/.`,
      );
    }
  } else if (opts.base && !opts.all) {
    const changedFiles = readGitDiffFiles(repoRoot, opts.base, opts.head);

    // Enforce maintainer-only guard on `overrides/**` and `manual/**`
    const touchedProtected = changedFiles.filter(
      (f) => f.startsWith('overrides/') || f.startsWith('manual/'),
    );
    if (touchedProtected.length > 0 && opts.prAuthor) {
      const codeownersText = readCodeownersFromRefOrDisk(repoRoot, opts.base);
      const maintainers = parseCodeownersMaintainers(codeownersText);
      if (
        !isMaintainerAuthorized({
          prAuthor: opts.prAuthor,
          authorAssociation: opts.authorAssociation,
          maintainers,
        })
      ) {
        globalErrors.push(
          `Unauthorized changes to maintainer-only path(s) (${touchedProtected.join(', ')}) by @${opts.prAuthor}. Community pull requests must submit via Git submodule under "firmwares/<user>/<repo>".`,
        );
      }
    }

    const baseGitlinks = readGitlinksAtRef(repoRoot, opts.base);
    const touchedIds = new Set();

    for (const sub of submodules) {
      const prevSha = baseGitlinks.get(sub.path);
      if (!prevSha || prevSha !== sub.commitSha) {
        touchedIds.add(`${sub.user}/${sub.repo}`.toLowerCase());
      }
    }

    for (const file of changedFiles) {
      const fwMatch = file.match(/^firmwares\/([^/]+)\/([^/]+)/);
      if (fwMatch) touchedIds.add(`${fwMatch[1]}/${fwMatch[2]}`.toLowerCase());
      const ovMatch = file.match(/^overrides\/([^/]+)\/([^/]+)/);
      if (ovMatch) touchedIds.add(`${ovMatch[1]}/${ovMatch[2]}`.toLowerCase());
      const manMatch = file.match(/^manual\/([^/]+)\/([^/]+)/);
      if (manMatch) touchedIds.add(`${manMatch[1]}/${manMatch[2]}`.toLowerCase());
    }

    targets = submodules.filter((s) => touchedIds.has(`${s.user}/${s.repo}`.toLowerCase()));
    manualTargets = manualEntries.filter((m) =>
      touchedIds.has(`${m.user}/${m.repo}`.toLowerCase()),
    );
  }

  const results = [];
  for (const sub of targets) {
    console.log(`Validating ${sub.user}/${sub.repo} @ ${sub.commitSha.slice(0, 7)}...`);
    const res = await validateSingleFirmware(sub, { repoRoot });
    results.push(res);
  }
  for (const entry of manualTargets) {
    console.log(`Validating manual entry ${entry.user}/${entry.repo}...`);
    const res = validateSingleManualFirmware(entry);
    results.push(res);
  }

  const markdown = renderValidationMarkdown({ globalErrors, globalWarnings, results });
  console.log('\n' + markdown);

  if (opts.summaryOut) {
    writeFileSync(opts.summaryOut, markdown, 'utf8');
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + '\n', { flag: 'a' });
  }

  const failed = globalErrors.length > 0 || results.some((r) => !r.valid);
  if (failed) {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
