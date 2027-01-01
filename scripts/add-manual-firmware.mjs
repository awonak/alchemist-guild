#!/usr/bin/env node
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyFirmwareBinary } from './lib/binary-check.mjs';
import { validateDescriptor } from './lib/descriptor-check.mjs';
import { isValidManualSlug, parseManualMeta } from './lib/manual.mjs';
import { discoverSubmodules } from './lib/submodules.mjs';

/**
 * Fetch a remote HTTPS resource into a Buffer.
 * @param {string} urlStr
 * @param {string} label
 */
async function fetchHttpsBuffer(urlStr, label) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`${label} must be a valid HTTPS URL (got "${urlStr}").`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https:// (got "${parsed.protocol}").`);
  }

  const headers = { 'User-Agent': 'alchemist-guild-manual-importer' };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token && (parsed.hostname === 'github.com' || parsed.hostname.endsWith('.github.com') || parsed.hostname === 'raw.githubusercontent.com')) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(parsed.toString(), { headers, redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed downloading ${label} from ${parsed.toString()} (HTTP ${res.status}).`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Stage and validate an admin manual firmware entry under `manual/<user>/<repo>/`.
 *
 * @param {{
 *   repoRoot: string,
 *   user: string,
 *   repo: string,
 *   binUrl: string,
 *   descriptorUrlOrJson: string,
 *   license?: string,
 *   repoUrl?: string,
 *   tagline?: string,
 *   categories?: string,
 *   homepage?: string,
 *   demoVideo?: string,
 * }} params
 * @param {{ fetchBuffer?: typeof fetchHttpsBuffer }} [deps]
 */
export async function stageManualFirmware(params, deps = {}) {
  const fetchBuf = deps.fetchBuffer ?? fetchHttpsBuffer;
  const user = (params.user ?? '').trim();
  const repo = (params.repo ?? '').trim();
  const binUrl = (params.binUrl ?? '').trim();
  const descriptorInput = (params.descriptorUrlOrJson ?? '').trim();

  if (!isValidManualSlug(user)) {
    throw new Error(`Invalid "user" slug "${user}". Use letters, numbers, "_", "-", or ".".`);
  }
  if (!isValidManualSlug(repo)) {
    throw new Error(`Invalid "repo" slug "${repo}". Use letters, numbers, "_", "-", or ".".`);
  }
  if (!binUrl) {
    throw new Error('Required input "bin_url" is empty.');
  }
  if (!descriptorInput) {
    throw new Error('Required input "descriptor_url" is empty.');
  }

  const { submodules } = discoverSubmodules(params.repoRoot);
  const conflict = submodules.find(
    (s) => s.user.toLowerCase() === user.toLowerCase() && s.repo.toLowerCase() === repo.toLowerCase(),
  );
  if (conflict) {
    throw new Error(
      `Firmware "${user}/${repo}" is already registered as a Git submodule at "${conflict.path}". Remove the submodule first or update it via PR.`,
    );
  }

  // 1. Download & verify firmware `.bin`
  const binBuf = await fetchBuf(binUrl, 'bin_url');
  const binFileName = `${repo}.bin`;
  const binCheck = verifyFirmwareBinary(binBuf, { assetName: binFileName });
  if (!binCheck.valid) {
    throw new Error(`Firmware binary verification failed:\n- ${binCheck.errors.join('\n- ')}`);
  }

  // 2. Download (or parse inline) & verify HostLink `descriptor.json`
  const rawDescriptorText = descriptorInput.startsWith('{')
    ? descriptorInput
    : (await fetchBuf(descriptorInput, 'descriptor_url')).toString('utf8');

  const descCheck = validateDescriptor(rawDescriptorText);
  if (!descCheck.valid || !descCheck.descriptor) {
    throw new Error(`HostLink descriptor validation failed:\n- ${descCheck.errors.join('\n- ')}`);
  }
  const formattedDescriptor = JSON.stringify(JSON.parse(rawDescriptorText), null, 2) + '\n';

  // 3. Build optional `meta.json` only when at least one optional field was provided
  /** @type {Record<string, unknown>} */
  const rawMeta = {};
  if (params.license?.trim()) rawMeta.license = params.license.trim();
  if (params.repoUrl?.trim()) rawMeta.repoUrl = params.repoUrl.trim();
  if (params.tagline?.trim()) rawMeta.tagline = params.tagline.trim();
  if (params.categories?.trim()) {
    const cats = params.categories
      .split(',')
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);
    if (cats.length > 0) rawMeta.categories = Array.from(new Set(cats));
  }
  if (params.homepage?.trim()) rawMeta.homepage = params.homepage.trim();
  if (params.demoVideo?.trim()) rawMeta.demoVideo = params.demoVideo.trim();

  const hasMeta = Object.keys(rawMeta).length > 0;
  let formattedMeta = null;
  if (hasMeta) {
    const metaText = JSON.stringify(rawMeta, null, 2) + '\n';
    const metaCheck = parseManualMeta(metaText);
    if (!metaCheck.valid) {
      throw new Error(`Optional metadata validation failed:\n- ${metaCheck.errors.join('\n- ')}`);
    }
    formattedMeta = metaText;
  }

  // 4. Write clean entry directory `manual/<user>/<repo>/`
  const targetDir = path.join(params.repoRoot, 'manual', user, repo);
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  writeFileSync(path.join(targetDir, binFileName), binBuf);
  writeFileSync(path.join(targetDir, 'descriptor.json'), formattedDescriptor, 'utf8');
  if (formattedMeta) {
    writeFileSync(path.join(targetDir, 'meta.json'), formattedMeta, 'utf8');
  }

  const fwVer = descCheck.descriptor.module.fw?.trim() || '0.0.0';
  const tag = fwVer.startsWith('v') ? fwVer : `v${fwVer}`;

  return {
    id: `${user}/${repo}`,
    user,
    repo,
    title: descCheck.descriptor.module.name || repo,
    tag,
    binFileName,
    sizeBytes: binCheck.byteLength,
    sha256: binCheck.sha256,
    hasMeta,
    warnings: descCheck.warnings,
    summary: descCheck.summary,
  };
}

async function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = await stageManualFirmware({
    repoRoot,
    user: process.env.INPUT_USER ?? '',
    repo: process.env.INPUT_REPO ?? '',
    binUrl: process.env.INPUT_BIN_URL ?? '',
    descriptorUrlOrJson: process.env.INPUT_DESCRIPTOR_URL ?? '',
    license: process.env.INPUT_LICENSE ?? '',
    repoUrl: process.env.INPUT_REPO_URL ?? '',
    tagline: process.env.INPUT_TAGLINE ?? '',
    categories: process.env.INPUT_CATEGORIES ?? '',
    homepage: process.env.INPUT_HOMEPAGE ?? '',
    demoVideo: process.env.INPUT_DEMO_VIDEO ?? '',
  });

  console.log(
    `[manual] Staged ${result.id} (${result.tag}, ${result.binFileName}, ${result.sizeBytes} bytes, sha256=${result.sha256.slice(0, 12)}…)`,
  );

  if (process.env.GITHUB_OUTPUT) {
    const lines = [
      `id=${result.id}`,
      `user=${result.user}`,
      `repo=${result.repo}`,
      `title=${result.title}`,
      `tag=${result.tag}`,
      `bin_file=${result.binFileName}`,
      `size_bytes=${result.sizeBytes}`,
      `sha256=${result.sha256}`,
      `has_meta=${result.hasMeta}`,
    ];
    writeFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n', { flag: 'a' });
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`[manual] ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
