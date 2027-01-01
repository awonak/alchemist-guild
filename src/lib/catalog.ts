import fs from 'node:fs';
import path from 'node:path';
import type { HostLinkDescriptor } from './descriptor';

export interface CatalogAuthorInfo {
  login: string;
  displayLogin: string;
  avatarUrl: string;
  profileUrl: string;
}

export interface CatalogBinaryInfo {
  fileName: string;
  path: string;
  sizeBytes: number;
  sha256: string;
  flashAddress: string;
}

export interface CatalogCapabilities {
  hostlink: boolean;
  sdCard: boolean;
  diagnostics: boolean;
}

export interface CatalogFirmware {
  id: string;
  user: string;
  repo: string;
  title: string;
  moduleId: string;
  tagline: string;
  board: string;
  tag: string;
  commitSha: string;
  shortCommit: string;
  fwVersion: string;
  sdkVersion: string | null;
  publishedAt: string | null;
  license: string;
  categories: string[];
  homepage: string | null;
  demoVideo: string | null;
  repoUrl: string | null;
  readmeUrl: string | null;
  releaseUrl: string | null;
  webProgrammerUrl: string;
  author: CatalogAuthorInfo;
  capabilities: CatalogCapabilities;
  binary: CatalogBinaryInfo;
  descriptorSource: 'release-asset' | 'submodule' | 'override' | 'manual';
  descriptor: HostLinkDescriptor;
}

export interface CatalogAuthorSummary {
  user: string;
  displayLogin: string;
  avatarUrl: string;
  profileUrl: string;
  firmwareIds: string[];
}

export interface CatalogData {
  schemaVersion: number;
  generatedAt: string;
  firmwares: CatalogFirmware[];
  authors: CatalogAuthorSummary[];
  topics: string[];
}

const EMPTY_CATALOG: CatalogData = {
  schemaVersion: 1,
  generatedAt: '',
  firmwares: [],
  authors: [],
  topics: [],
};

/**
 * Load `src/generated/catalog.json` at Astro build/dev time, returning an empty catalog
 * gracefully if `npm run fetch-catalog` has not been executed yet.
 */
export function loadCatalog(): CatalogData {
  const catalogPath = path.resolve(process.cwd(), 'src', 'generated', 'catalog.json');
  if (!fs.existsSync(catalogPath)) {
    return EMPTY_CATALOG;
  }
  try {
    const raw = fs.readFileSync(catalogPath, 'utf8');
    const parsed = JSON.parse(raw) as CatalogData;
    if (!parsed || !Array.isArray(parsed.firmwares)) {
      return EMPTY_CATALOG;
    }
    return parsed;
  } catch {
    return EMPTY_CATALOG;
  }
}

/**
 * Join a site-relative path cleanly onto Astro's configured `BASE_URL` (`/alchemist-guild`).
 */
export function withBase(relativePath = ''): string {
  const base = (import.meta.env.BASE_URL || '/alchemist-guild').replace(/\/+$/, '');
  const cleanRel = relativePath.replace(/^\/+/, '');
  return cleanRel ? `${base}/${cleanRel}` : `${base}/`;
}

/**
 * Format a byte length into human-readable units (`270.0 KiB`).
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(2)} MiB`;
}

/**
 * Format an ISO-8601 date string into a concise readable date (`Dec 8, 2026`).
 */
export function formatReleaseDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}
