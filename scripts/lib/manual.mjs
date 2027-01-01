import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { verifyFirmwareBinary } from './binary-check.mjs';
import { validateDescriptor } from './descriptor-check.mjs';

const SLUG_RE = /^[A-Za-z0-9_.-]+$/;

const optionalHttpUrl = z
  .string()
  .trim()
  .refine((val) => {
    if (!val) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }, 'must be a valid http(s) URL');

const ManualMetaSchema = z.object({
  license: z.string().trim().min(1).optional(),
  repoUrl: optionalHttpUrl.optional(),
  tagline: z.string().trim().optional(),
  categories: z
    .union([
      z.array(z.string().trim().min(1)),
      z.string().transform((s) =>
        s
          .split(',')
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean),
      ),
    ])
    .optional(),
  homepage: optionalHttpUrl.optional(),
  demoVideo: optionalHttpUrl.optional(),
  publishedAt: z.string().trim().optional(),
});

/**
 * Validate a `user` or `repo` slug for `manual/<user>/<repo>/`.
 * @param {string} value
 */
export function isValidManualSlug(value) {
  return (
    typeof value === 'string' &&
    SLUG_RE.test(value) &&
    value !== '.' &&
    value !== '..'
  );
}

/**
 * Parse and validate an optional `manual/<user>/<repo>/meta.json` file.
 * @param {string} rawText
 */
export function parseManualMeta(rawText) {
  /** @type {string[]} */
  const errors = [];
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return {
      valid: false,
      meta: null,
      errors: [`Invalid JSON in meta.json: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const res = ManualMetaSchema.safeParse(parsed);
  if (!res.success) {
    for (const issue of res.error.issues) {
      const p = issue.path.length > 0 ? issue.path.join('.') : '<root>';
      errors.push(`meta.json field "${p}": ${issue.message}`);
    }
    return { valid: false, meta: null, errors };
  }

  const data = res.data;
  const categories = Array.from(
    new Set(
      (data.categories ?? [])
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean),
    ),
  );

  return {
    valid: true,
    meta: {
      license: data.license || null,
      repoUrl: data.repoUrl || null,
      tagline: data.tagline || null,
      categories,
      homepage: data.homepage || null,
      demoVideo: data.demoVideo || null,
      publishedAt: data.publishedAt || null,
    },
    errors: [],
  };
}

/**
 * Discover all admin-managed manual firmware entries under `manual/<user>/<repo>/`.
 * Required files per entry: one `*.bin` file and `descriptor.json` (or `<repo>.descriptor.json`).
 * Optional file: `meta.json`.
 *
 * @param {string} repoRoot
 */
export function discoverManualFirmwares(repoRoot) {
  const manualRoot = path.join(repoRoot, 'manual');
  /** @type {Array<{
   *   user: string,
   *   repo: string,
   *   dir: string,
   *   relDir: string,
   *   binPath: string | null,
   *   binName: string | null,
   *   descriptorPath: string | null,
   *   descriptorName: string | null,
   *   metaPath: string | null,
   * }>} */
  const entries = [];
  /** @type {string[]} */
  const errors = [];

  if (!existsSync(manualRoot)) {
    return { entries, errors };
  }

  const userDirs = readdirSync(manualRoot, { withFileTypes: true }).filter(
    (d) => !d.name.startsWith('.'),
  );

  for (const userDir of userDirs) {
    if (!userDir.isDirectory()) {
      errors.push(`Unexpected file "manual/${userDir.name}". Entries must live at "manual/<user>/<repo>/".`);
      continue;
    }
    const user = userDir.name;
    if (!isValidManualSlug(user)) {
      errors.push(`Invalid manual firmware author directory "manual/${user}".`);
      continue;
    }

    const absUserDir = path.join(manualRoot, user);
    const repoDirs = readdirSync(absUserDir, { withFileTypes: true }).filter(
      (d) => !d.name.startsWith('.'),
    );

    for (const repoDir of repoDirs) {
      if (!repoDir.isDirectory()) {
        errors.push(`Unexpected file "manual/${user}/${repoDir.name}". Entries must live at "manual/<user>/<repo>/".`);
        continue;
      }
      const repo = repoDir.name;
      if (!isValidManualSlug(repo)) {
        errors.push(`Invalid manual firmware directory "manual/${user}/${repo}".`);
        continue;
      }

      const dir = path.join(absUserDir, repo);
      const files = readdirSync(dir).filter((f) => {
        if (f.startsWith('.')) return false;
        try {
          return statSync(path.join(dir, f)).isFile();
        } catch {
          return false;
        }
      });

      const binFiles = files.filter((f) => f.toLowerCase().endsWith('.bin'));
      let binName = null;
      if (binFiles.length === 1) {
        binName = binFiles[0];
      } else if (binFiles.length > 1) {
        const repoLower = repo.toLowerCase();
        const matched = binFiles.filter((f) => f.toLowerCase().startsWith(repoLower));
        if (matched.length === 1) {
          binName = matched[0];
        } else {
          errors.push(
            `Manual entry "manual/${user}/${repo}" contains multiple .bin files (${binFiles.join(', ')}). Keep only one .bin file.`,
          );
        }
      }

      const descriptorName =
        files.find((f) => f === `${repo}.descriptor.json`) ??
        files.find((f) => f === 'descriptor.json') ??
        files.find((f) => f.toLowerCase().endsWith('.descriptor.json')) ??
        null;

      const metaName = files.find((f) => f === 'meta.json') ?? null;

      entries.push({
        user,
        repo,
        dir,
        relDir: path.posix.join('manual', user, repo),
        binPath: binName ? path.join(dir, binName) : null,
        binName,
        descriptorPath: descriptorName ? path.join(dir, descriptorName) : null,
        descriptorName,
        metaPath: metaName ? path.join(dir, metaName) : null,
      });
    }
  }

  entries.sort((a, b) => `${a.user}/${a.repo}`.localeCompare(`${b.user}/${b.repo}`));
  return { entries, errors };
}

/**
 * Validate a single manual firmware entry (`manual/<user>/<repo>/`).
 * @param {ReturnType<typeof discoverManualFirmwares>['entries'][number]} entry
 */
export function validateSingleManualFirmware(entry) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];

  let binaryResult = null;
  let descriptor = null;
  let descriptorSummary = null;
  let meta = {
    license: null,
    repoUrl: null,
    tagline: null,
    categories: [],
    homepage: null,
    demoVideo: null,
    publishedAt: null,
  };

  if (!entry.binPath || !entry.binName) {
    errors.push(`Missing required firmware ".bin" file in "${entry.relDir}/".`);
  } else {
    const binBuf = readFileSync(entry.binPath);
    binaryResult = verifyFirmwareBinary(binBuf, { assetName: entry.binName });
    if (!binaryResult.valid) {
      errors.push(...binaryResult.errors);
    }
  }

  if (!entry.descriptorPath || !entry.descriptorName) {
    errors.push(`Missing required HostLink "*.descriptor.json" (or "descriptor.json") in "${entry.relDir}/".`);
  } else {
    const rawDesc = readFileSync(entry.descriptorPath, 'utf8');
    const descRes = validateDescriptor(rawDesc);
    if (!descRes.valid || !descRes.descriptor) {
      errors.push(...descRes.errors);
    } else {
      descriptor = descRes.descriptor;
      descriptorSummary = descRes.summary;
      warnings.push(...descRes.warnings);
    }
  }

  if (entry.metaPath) {
    const rawMeta = readFileSync(entry.metaPath, 'utf8');
    const metaRes = parseManualMeta(rawMeta);
    if (!metaRes.valid || !metaRes.meta) {
      errors.push(...metaRes.errors);
    } else {
      meta = metaRes.meta;
    }
  }

  const fwVer = descriptor?.module?.fw?.trim() || '0.0.0';
  const tag = fwVer.startsWith('v') ? fwVer : `v${fwVer}`;

  return {
    id: `${entry.user}/${entry.repo}`,
    submodule: {
      user: entry.user,
      repo: entry.repo,
      path: entry.relDir,
      commitSha: descriptor?.module?.git || 'manual',
    },
    valid: errors.length === 0,
    errors,
    warnings,
    tag,
    license: meta.license ?? 'Manual Entry',
    workflows: ['manual'],
    descriptorSource: entry.descriptorName ? `Manual (${entry.relDir}/${entry.descriptorName})` : null,
    descriptorSummary,
    binaryAssetName: entry.binName,
    binaryResult,
    descriptor,
    meta,
  };
}
