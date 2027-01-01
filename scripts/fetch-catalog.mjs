#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyFirmwareBinary } from './lib/binary-check.mjs';
import { validateDescriptor } from './lib/descriptor-check.mjs';
import {
  checkOpenSourceLicense,
  downloadReleaseAsset,
  fetchReleaseSha256Sums,
  fetchRepoMetadata,
  findMatchingReleaseForCommit,
  resolveFirmwareDescriptor,
  selectReleaseBinaryAsset,
} from './lib/github.mjs';
import { discoverManualFirmwares, validateSingleManualFirmware } from './lib/manual.mjs';
import { discoverSubmodules } from './lib/submodules.mjs';

/**
 * Build the complete static catalog and bundle verified release `.bin` files into `public/firmwares/`.
 *
 * @param {{
 *   repoRoot: string,
 *   publicDir?: string,
 *   catalogOutPath?: string,
 * }} options
 * @param {Record<string, any>} [deps]
 */
export async function buildCatalog(options, deps = {}) {
  const { repoRoot } = options;
  const publicDir = options.publicDir ?? path.join(repoRoot, 'public');
  const catalogOutPath =
    options.catalogOutPath ?? path.join(repoRoot, 'src', 'generated', 'catalog.json');

  const { submodules, errors: subErrors } = discoverSubmodules(repoRoot);
  if (subErrors.length > 0) {
    throw new Error(`Invalid .gitmodules configuration:\n- ${subErrors.join('\n- ')}`);
  }

  const firmwares = [];

  for (const sub of submodules) {
    const { user, repo, commitSha } = sub;
    console.log(`[catalog] Fetching ${user}/${repo} @ ${commitSha.slice(0, 7)}...`);

    const repoMeta = await (deps.fetchRepoMetadata ?? fetchRepoMetadata)(user, repo, deps);
    const licenseInfo = await (deps.checkOpenSourceLicense ?? checkOpenSourceLicense)(
      user,
      repo,
      repoMeta,
      commitSha,
      deps,
    );
    if (!licenseInfo.hasLicense) {
      throw new Error(`Repository "${user}/${repo}" has no recognized open-source license.`);
    }

    const matchRes = await (deps.findMatchingReleaseForCommit ?? findMatchingReleaseForCommit)(
      user,
      repo,
      commitSha,
      deps,
    );
    if (matchRes.error || !matchRes.release) {
      throw new Error(matchRes.error ?? `No matching GitHub Release for ${user}/${repo}@${commitSha}`);
    }
    const release = matchRes.release;

    const sha256SumsText = await (deps.fetchReleaseSha256Sums ?? fetchReleaseSha256Sums)(
      release.assets ?? [],
      deps,
    );

    const resolvedDescriptor = await (deps.resolveFirmwareDescriptor ?? resolveFirmwareDescriptor)(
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
    if (!resolvedDescriptor) {
      throw new Error(`Missing HostLink "*.descriptor.json" for ${user}/${repo} (${release.tag_name}).`);
    }

    const descriptorValidation = validateDescriptor(resolvedDescriptor.rawText);
    if (!descriptorValidation.valid || !descriptorValidation.descriptor) {
      throw new Error(
        `Invalid HostLink descriptor for ${user}/${repo}:\n- ${descriptorValidation.errors.join('\n- ')}`,
      );
    }
    const descriptor = descriptorValidation.descriptor;

    const selectedBin = selectReleaseBinaryAsset(release.assets ?? [], repo);
    if (selectedBin.error || !selectedBin.asset) {
      throw new Error(`Missing valid ".bin" asset for ${user}/${repo}: ${selectedBin.error}`);
    }
    const binAsset = selectedBin.asset;
    const binBuf = await (deps.downloadReleaseAsset ?? downloadReleaseAsset)(binAsset);
    const binCheck = verifyFirmwareBinary(binBuf, {
      assetName: binAsset.name,
      expectedAssetDigest: binAsset.digest ?? null,
      sha256SumsText,
    });
    if (!binCheck.valid) {
      throw new Error(
        `Binary verification failed for ${user}/${repo} (${binAsset.name}):\n- ${binCheck.errors.join('\n- ')}`,
      );
    }

    // Write verified same-origin `.bin` into `public/firmwares/<user>/<repo>/<tag>/<asset>.bin`
    const relBinDir = path.posix.join('firmwares', user, repo, release.tag_name);
    const relBinPath = path.posix.join(relBinDir, binAsset.name);
    const absBinDir = path.join(publicDir, 'firmwares', user, repo, release.tag_name);
    mkdirSync(absBinDir, { recursive: true });
    writeFileSync(path.join(absBinDir, binAsset.name), binBuf);

    const tagline =
      descriptor.module.tagline?.trim() ||
      descriptor.manual?.tagline?.trim() ||
      repoMeta.description?.trim() ||
      '';

    const homepage = descriptor.module.homepage?.trim() || repoMeta.homepage || null;
    const demoVideo = descriptor.module.demoVideo?.trim() || null;

    firmwares.push({
      id: `${user}/${repo}`,
      user,
      repo,
      title: descriptor.module.name || repoMeta.name,
      moduleId: descriptor.module.id,
      tagline,
      board: descriptor.module.board || 'v2',
      tag: release.tag_name,
      commitSha,
      shortCommit: commitSha.slice(0, 7),
      fwVersion: descriptor.module.fw || release.tag_name.replace(/^v/i, ''),
      sdkVersion: descriptor.module.sdk || null,
      publishedAt: release.published_at ?? release.created_at ?? null,
      license: licenseInfo.licenseId ?? 'Open Source',
      categories: repoMeta.categories,
      homepage,
      demoVideo,
      repoUrl: repoMeta.htmlUrl,
      readmeUrl: `${repoMeta.htmlUrl}/blob/${encodeURIComponent(release.tag_name)}/README.md`,
      releaseUrl:
        release.html_url ??
        `${repoMeta.htmlUrl}/releases/tag/${encodeURIComponent(release.tag_name)}`,
      webProgrammerUrl: 'https://hermeticmodular.com/program',
      author: {
        login: user,
        displayLogin: repoMeta.ownerLogin,
        avatarUrl: repoMeta.ownerAvatarUrl,
        profileUrl: `https://github.com/${user}`,
      },
      capabilities: {
        hostlink: true,
        sdCard: Boolean(descriptor.storage?.sd),
        diagnostics: Boolean(descriptor.diagnostics),
      },
      binary: {
        fileName: binAsset.name,
        path: relBinPath,
        sizeBytes: binCheck.byteLength,
        sha256: binCheck.sha256,
        flashAddress: '0x90040000',
      },
      descriptorSource: resolvedDescriptor.source,
      descriptor,
    });
  }

  // Also load admin-managed manual entries under `manual/<user>/<repo>/`
  const { entries: manualEntries, errors: manualErrors } = discoverManualFirmwares(repoRoot);
  if (manualErrors.length > 0) {
    throw new Error(`Invalid manual/ firmware configuration:\n- ${manualErrors.join('\n- ')}`);
  }

  const seenIds = new Set(firmwares.map((f) => f.id.toLowerCase()));
  for (const entry of manualEntries) {
    const id = `${entry.user}/${entry.repo}`;
    if (seenIds.has(id.toLowerCase())) {
      throw new Error(
        `Duplicate firmware "${id}": exists in both firmwares/ submodules and manual/. Remove one.`,
      );
    }
    seenIds.add(id.toLowerCase());

    console.log(`[catalog] Loading manual entry ${id}...`);
    const checked = validateSingleManualFirmware(entry);
    if (!checked.valid || !checked.descriptor || !checked.binaryResult || !entry.binPath || !entry.binName) {
      throw new Error(
        `Manual firmware validation failed for "${id}":\n- ${checked.errors.join('\n- ')}`,
      );
    }

    const { descriptor, meta, binaryResult } = checked;
    const fwVersion = descriptor.module.fw?.trim() || '0.0.0';
    const tag = fwVersion.startsWith('v') ? fwVersion : `v${fwVersion}`;

    const binBuf = readFileSync(entry.binPath);
    const relBinDir = path.posix.join('firmwares', entry.user, entry.repo, tag);
    const relBinPath = path.posix.join(relBinDir, entry.binName);
    const absBinDir = path.join(publicDir, 'firmwares', entry.user, entry.repo, tag);
    mkdirSync(absBinDir, { recursive: true });
    writeFileSync(path.join(absBinDir, entry.binName), binBuf);

    const tagline =
      meta.tagline ||
      descriptor.module.tagline?.trim() ||
      descriptor.manual?.tagline?.trim() ||
      '';
    const homepage = meta.homepage || descriptor.module.homepage?.trim() || null;
    const demoVideo = meta.demoVideo || descriptor.module.demoVideo?.trim() || null;
    const repoUrl = meta.repoUrl || null;
    const isGitHubRepo = Boolean(repoUrl && /^https?:\/\/github\.com\/[^/]+\/[^/]+/i.test(repoUrl));
    const cleanRepoUrl = repoUrl ? repoUrl.replace(/\/+$/, '') : null;

    firmwares.push({
      id,
      user: entry.user,
      repo: entry.repo,
      title: descriptor.module.name || entry.repo,
      moduleId: descriptor.module.id,
      tagline,
      board: descriptor.module.board || 'v2',
      tag,
      commitSha: descriptor.module.git || 'manual',
      shortCommit: (descriptor.module.git || 'manual').slice(0, 7),
      fwVersion,
      sdkVersion: descriptor.module.sdk || null,
      publishedAt: meta.publishedAt || null,
      license: meta.license || 'Manual Entry',
      categories: meta.categories,
      homepage,
      demoVideo,
      repoUrl: cleanRepoUrl,
      readmeUrl: isGitHubRepo && cleanRepoUrl ? `${cleanRepoUrl}/blob/HEAD/README.md` : null,
      releaseUrl: isGitHubRepo && cleanRepoUrl ? `${cleanRepoUrl}/releases` : null,
      webProgrammerUrl: 'https://hermeticmodular.com/program',
      author: {
        login: entry.user,
        displayLogin: entry.user,
        avatarUrl: `https://github.com/${encodeURIComponent(entry.user)}.png?size=160`,
        profileUrl: `https://github.com/${encodeURIComponent(entry.user)}`,
      },
      capabilities: {
        hostlink: true,
        sdCard: Boolean(descriptor.storage?.sd),
        diagnostics: Boolean(descriptor.diagnostics),
      },
      binary: {
        fileName: entry.binName,
        path: relBinPath,
        sizeBytes: binaryResult.byteLength,
        sha256: binaryResult.sha256,
        flashAddress: '0x90040000',
      },
      descriptorSource: 'manual',
      descriptor,
    });
  }

  firmwares.sort((a, b) => a.id.localeCompare(b.id));

  // Group authors & collect unique topic categories
  const authorMap = new Map();
  const topicSet = new Set();

  for (const fw of firmwares) {
    for (const cat of fw.categories) {
      topicSet.add(cat);
    }
    const key = fw.user.toLowerCase();
    if (!authorMap.has(key)) {
      authorMap.set(key, {
        user: fw.user,
        displayLogin: fw.author.displayLogin,
        avatarUrl: fw.author.avatarUrl,
        profileUrl: fw.author.profileUrl,
        firmwareIds: [],
      });
    }
    authorMap.get(key).firmwareIds.push(fw.id);
  }

  const catalog = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    firmwares,
    authors: Array.from(authorMap.values()).sort((a, b) =>
      a.user.localeCompare(b.user, 'en', { sensitivity: 'base' }),
    ),
    topics: Array.from(topicSet).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
  };

  mkdirSync(path.dirname(catalogOutPath), { recursive: true });
  writeFileSync(catalogOutPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
  console.log(
    `[catalog] Wrote ${firmwares.length} firmware(s) across ${catalog.authors.length} author(s) to ${path.relative(repoRoot, catalogOutPath)}.`,
  );

  return catalog;
}

async function main() {
  const repoRoot = process.cwd();
  await buildCatalog({ repoRoot });
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
