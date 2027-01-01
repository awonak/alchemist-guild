export interface HostLinkDisp {
  kind: string;
  lo?: number;
  hi?: number;
  scale?: number;
  unit?: string;
  minS?: number;
  maxMap?: number[];
  labels?: string[];
  specials?: string[];
  [key: string]: unknown;
}

export interface HostLinkGesture {
  gesture: string;
  label: string;
}

export interface HostLinkField {
  id: string;
  name: string;
  type: 'f32' | 'enum';
  off?: number;
  page?: number;
  pot?: number;
  zones?: number;
  def?: number;
  disp?: HostLinkDisp;
  help?: string;
  see?: string[];
  hidden?: boolean;
  anchor?: string;
  btn?: {
    index: number;
    action?: string;
    gestures?: HostLinkGesture[];
  };
}

export interface HostLinkModalButton {
  id: string;
  name: string;
  index: number;
  page?: number;
  gestures?: HostLinkGesture[];
  help?: string;
}

export interface HostLinkComponent {
  id: string;
  kind: string;
  name?: string;
  pages?: number;
  pots?: number;
  pageNames?: string[];
  pageColors?: string[];
  pageHelp?: string[];
  gestures?: Array<{ page: number; pot: number; name: string }>;
  modal?: HostLinkModalButton[];
  fields?: HostLinkField[];
  alt?: {
    layoutFrom: string;
    pages: string[][];
  };
}

export interface HostLinkRootButton {
  id: string;
  name: string;
  role?: string;
  actions?: HostLinkGesture[];
  controls?: Array<{ field: string; action: string }>;
  help?: string;
  see?: string[];
}

export interface HostLinkJack {
  id: string;
  name: string;
  short?: string;
  sig: string;
  norm?: string;
  help?: string;
  see?: string[];
}

export interface HostLinkDescriptor {
  dv: 1;
  module: {
    id: string;
    name: string;
    fw?: string;
    git?: string;
    sdk?: string;
    board?: string;
    tagline?: string;
    homepage?: string;
    demoVideo?: string;
  };
  schemaHash?: number;
  size?: number;
  components: HostLinkComponent[];
  buttons?: HostLinkRootButton[];
  jacks?: HostLinkJack[];
  storage?: {
    sd?: boolean;
    fsv?: number;
    help?: string;
  };
  diagnostics?: {
    version?: number;
    logs?: boolean;
    values?: boolean;
  };
  manual?: {
    tagline?: string;
    preamble?: string;
    sections?: Array<{ id: string; title: string; body: string }>;
    presets?: { help?: string };
  };
}

export interface SurfaceSeeTarget {
  id: string;
  label: string;
  hardwareId?: string;
  pageIndex?: number;
}

export interface SurfacePotModel {
  potIndex: number; // 0..5
  hardwareId: 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6';
  fieldId: string;
  label: string;
  isGesture?: boolean;
  defaultNorm: number; // 0..1 knob rotation
  rangeSummary: string;
  defaultSummary: string;
  help: string;
  seeIds: string[];
}

export interface SurfacePageModel {
  index: number;
  name: string;
  accentColor: string;
  help: string;
  pots: Array<SurfacePotModel | null>; // length 6 (P1..P6)
}

export interface SurfaceButtonModel {
  buttonIndex: number; // 0..2
  hardwareId: 'B1' | 'B2' | 'B3';
  id: string;
  label: string;
  shortLabel: string;
  role: string;
  gestures: HostLinkGesture[];
  help: string;
  pageIndex?: number; // undefined = global across all pages
}

export interface SurfaceModeControl {
  id: string;
  name: string;
  options: string[];
  defaultOption: string | null;
  help: string;
}

export interface SurfaceJackModel {
  jackNumber: number; // 1..10
  hardwareId: string; // J1..J10
  name: string;
  shortLabel: string;
  signalCode: string;
  signalLabel: string;
  isConfigured: boolean;
  help: string;
  seeIds: string[];
}

export interface FirmwareSurfaceModel {
  firmwareName: string;
  defaultAccentColor: string;
  hasPerformancePager: boolean;
  isSettingsSurfaceFallback: boolean;
  pages: SurfacePageModel[];
  altPages: SurfacePageModel[] | null;
  altLayoutFieldId: string | null;
  buttons: SurfaceButtonModel[]; // Canonical B1..B3 summary
  modeControls: SurfaceModeControl[]; // Stateful enum controls without physical btn index (e.g. Athanor)
  jacks: SurfaceJackModel[]; // J1..J10 in numerical order
  hasDeclaredJacks: boolean;
  hasDeclaredButtons: boolean;
  seeTargets: Record<string, SurfaceSeeTarget>;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const DEFAULT_ACCENT = '#14b8a6';
const FALLBACK_PAGE_COLORS = ['#14b8a6', '#d9a441', '#38bdf8', '#f97316'];

const POT_IDS = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'] as const;
const BUTTON_IDS = ['B1', 'B2', 'B3'] as const;

/**
 * Physical 2×5 column-major jack grid verified against `front-panel-template.kicad_pcb`
 * and Hermetic Modular's Echoa Interactive Manual:
 * - Top row:    J1 (IN L), J3, J5, J7, J9 (OUT L)
 * - Bottom row: J2 (IN R), J4, J6, J8, J10 (OUT R)
 */
export const JACK_GRID_TOP_ROW = [1, 3, 5, 7, 9] as const;
export const JACK_GRID_BOTTOM_ROW = [2, 4, 6, 8, 10] as const;

const JACK_SIG_LABELS: Record<string, string> = {
  'audio-in': 'Audio In',
  'audio-out': 'Audio Out',
  'cv-bi': '±5 V CV',
  'cv-uni': '0–5 V CV',
  voct: '1 V/oct',
  gate: 'Gate',
  trig: 'Trigger',
};

function sanitizeHexColor(color: string | undefined, fallback: string): string {
  if (color && HEX_COLOR_RE.test(color.trim())) {
    return color.trim();
  }
  return fallback;
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  const abs = Math.abs(n);
  if (abs >= 100) return n.toFixed(0);
  if (abs >= 10) return Number(n.toFixed(1)).toString();
  return Number(n.toFixed(2)).toString();
}

function formatFieldDisp(field: HostLinkField): {
  defaultNorm: number;
  rangeSummary: string;
  defaultSummary: string;
} {
  const disp = field.disp;
  const rawDef = typeof field.def === 'number' ? field.def : 0.5;

  if (field.type === 'enum') {
    const labels = Array.isArray(disp?.labels) ? disp.labels : [];
    const zones = field.zones ?? (labels.length || 2);
    const idx = Math.max(0, Math.min(zones - 1, Math.round(rawDef)));
    const defaultNorm = zones > 1 ? idx / (zones - 1) : 0.5;
    const rangeSummary = labels.length > 0 ? labels.join(' · ') : `${zones} zones`;
    const defaultSummary = labels[idx] ?? `Zone ${idx + 1}`;
    return { defaultNorm, rangeSummary, defaultSummary };
  }

  const norm = Math.max(0, Math.min(1, rawDef));
  const unit = disp?.unit ? ` ${disp.unit}` : '';

  switch (disp?.kind) {
    case 'linear': {
      const lo = typeof disp.lo === 'number' ? disp.lo : 0;
      const hi = typeof disp.hi === 'number' ? disp.hi : 100;
      const val = lo + (hi - lo) * norm;
      return {
        defaultNorm: norm,
        rangeSummary: `${formatNumber(lo)} – ${formatNumber(hi)}${unit}`,
        defaultSummary: `${formatNumber(val)}${unit}`,
      };
    }
    case 'exp': {
      const lo = typeof disp.lo === 'number' && disp.lo > 0 ? disp.lo : 1;
      const hi = typeof disp.hi === 'number' ? disp.hi : 100;
      const val = lo * Math.pow(hi / lo, norm);
      return {
        defaultNorm: norm,
        rangeSummary: `${formatNumber(lo)} – ${formatNumber(hi)}${unit}`,
        defaultSummary: `${formatNumber(val)}${unit}`,
      };
    }
    case 'expTime': {
      const minS = typeof disp.minS === 'number' && disp.minS > 0 ? disp.minS : 0.001;
      const maxS = Array.isArray(disp.maxMap) && disp.maxMap.length > 0 ? disp.maxMap[0] : 2;
      const sec = minS * Math.pow(maxS / minS, norm);
      const fmtTime = (s: number) => (s < 1 ? `${Math.round(s * 1000)} ms` : `${formatNumber(s)} s`);
      return {
        defaultNorm: norm,
        rangeSummary: `${fmtTime(minS)} – ${fmtTime(maxS)}`,
        defaultSummary: fmtTime(sec),
      };
    }
    case 'bipolar': {
      const pct = Math.round((norm * 2 - 1) * 100);
      return {
        defaultNorm: norm,
        rangeSummary: '−100% – +100%',
        defaultSummary: `${pct > 0 ? '+' : ''}${pct}%`,
      };
    }
    case 'percent': {
      const scale = typeof disp.scale === 'number' ? disp.scale : 100;
      return {
        defaultNorm: norm,
        rangeSummary: `0 – ${formatNumber(scale)}%`,
        defaultSummary: `${Math.round(norm * scale)}%`,
      };
    }
    case 'brightness': {
      const lo = typeof disp.lo === 'number' ? disp.lo : 0.05;
      const hi = typeof disp.hi === 'number' ? disp.hi : 1;
      const pct = Math.round((lo + (hi - lo) * norm) * 100);
      return {
        defaultNorm: norm,
        rangeSummary: `${Math.round(lo * 100)}% – ${Math.round(hi * 100)}%`,
        defaultSummary: `${pct}%`,
      };
    }
    case 'gain': {
      const db = norm <= 0.0001 ? '−∞ dB' : `${formatNumber(20 * Math.log10(norm))} dB`;
      return {
        defaultNorm: norm,
        rangeSummary: 'Gain (dB)',
        defaultSummary: db,
      };
    }
    case 'snap': {
      const labels = Array.isArray(disp.labels) ? disp.labels : [];
      const idx = labels.length > 1 ? Math.round(norm * (labels.length - 1)) : 0;
      return {
        defaultNorm: norm,
        rangeSummary: labels.length > 0 ? labels.join(' · ') : '0 – 100%',
        defaultSummary: labels[idx] ?? `${Math.round(norm * 100)}%`,
      };
    }
    case 'norm':
    default:
      return {
        defaultNorm: norm,
        rangeSummary: '0 – 100%',
        defaultSummary: `${Math.round(norm * 100)}%`,
      };
  }
}

function buildPotModel(field: HostLinkField, potIndex: number): SurfacePotModel {
  const hwId = POT_IDS[potIndex] ?? 'P1';
  const { defaultNorm, rangeSummary, defaultSummary } = formatFieldDisp(field);
  return {
    potIndex,
    hardwareId: hwId,
    fieldId: field.id,
    label: field.name,
    defaultNorm,
    rangeSummary,
    defaultSummary,
    help: field.help?.trim() ?? '',
    seeIds: Array.isArray(field.see) ? field.see : [],
  };
}

function shortenPanelLabel(name: string, maxChars = 11): string {
  const cleaned = name.trim();
  if (cleaned.length <= maxChars) return cleaned;
  const firstPart = cleaned.split(/\s*[/·—-]\s*/)[0]?.trim() ?? cleaned;
  if (firstPart.length <= maxChars) return firstPart;
  return `${firstPart.slice(0, maxChars - 1)}…`;
}

/**
 * Safely render lightweight inline Markdown (`code`, **bold**) to HTML while escaping all raw HTML tags.
 */
export function renderInlineMarkdown(text: string | null | undefined): string {
  if (!text) return '';
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  return escaped
    .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

/**
 * Parse a HostLink `dv: 1` descriptor into a normalized UI surface model for both
 * the interactive 12HP Alchemy Lab V2 SVG faceplate and the static reference tables.
 */
export function parseFirmwareSurface(descriptor: HostLinkDescriptor): FirmwareSurfaceModel {
  const seeTargets: Record<string, SurfaceSeeTarget> = {};

  const pager = descriptor.components.find((c) => c.kind === 'pager');
  const settings = descriptor.components.find((c) => c.kind === 'settings');
  const buttonsComp = descriptor.components.find((c) => c.kind === 'buttons');

  const pages: SurfacePageModel[] = [];
  let altPages: SurfacePageModel[] | null = null;
  let altLayoutFieldId: string | null = null;
  let hasPerformancePager = false;
  let isSettingsSurfaceFallback = false;

  if (pager && Array.isArray(pager.fields) && pager.fields.length > 0) {
    hasPerformancePager = true;
    const maxFieldPage = pager.fields.reduce((m, f) => Math.max(m, f.page ?? 0), 0);
    const pageCount = Math.max(pager.pages ?? 1, pager.pageNames?.length ?? 0, maxFieldPage + 1);
    const fieldById = new Map<string, HostLinkField>();

    for (const f of pager.fields) {
      fieldById.set(f.id, f);
    }

    for (let pg = 0; pg < pageCount; pg++) {
      const pots: Array<SurfacePotModel | null> = [null, null, null, null, null, null];
      for (const f of pager.fields) {
        if (f.hidden) continue;
        if ((f.page ?? 0) === pg && typeof f.pot === 'number' && f.pot >= 0 && f.pot < 6) {
          const potModel = buildPotModel(f, f.pot);
          pots[f.pot] = potModel;
          seeTargets[f.id] = {
            id: f.id,
            label: f.name,
            hardwareId: potModel.hardwareId,
            pageIndex: pg,
          };
        }
      }

      pages.push({
        index: pg,
        name: pager.pageNames?.[pg]?.trim() || `Page ${pg + 1}`,
        accentColor: sanitizeHexColor(
          pager.pageColors?.[pg],
          FALLBACK_PAGE_COLORS[pg % FALLBACK_PAGE_COLORS.length] ?? DEFAULT_ACCENT,
        ),
        help: pager.pageHelp?.[pg]?.trim() ?? '',
        pots,
      });
    }

    if (pager.alt && Array.isArray(pager.alt.pages) && pager.alt.pages.length > 0) {
      altLayoutFieldId = pager.alt.layoutFrom;
      altPages = pager.alt.pages.map((rowFieldIds, pg) => {
        const pots: Array<SurfacePotModel | null> = [null, null, null, null, null, null];
        rowFieldIds.slice(0, 6).forEach((fid, potIdx) => {
          const field = fieldById.get(fid);
          if (field && !field.hidden) {
            pots[potIdx] = buildPotModel(field, potIdx);
          }
        });
        return {
          index: pg,
          name: pager.pageNames?.[pg]?.trim() || `Page ${pg + 1}`,
          accentColor:
            pages[pg]?.accentColor ??
            FALLBACK_PAGE_COLORS[pg % FALLBACK_PAGE_COLORS.length] ??
            DEFAULT_ACCENT,
          help: pages[pg]?.help ?? '',
          pots,
        };
      });
    }
  } else if (settings && ((settings.fields?.length ?? 0) > 0 || (settings.gestures?.length ?? 0) > 0)) {
    // Graceful fallback for non-Pager firmwares (e.g. Athanor v0.8.0)
    isSettingsSurfaceFallback = true;
    const maxFieldPage = (settings.fields ?? []).reduce((m, f) => Math.max(m, f.page ?? 0), 0);
    const maxGesturePage = (settings.gestures ?? []).reduce((m, g) => Math.max(m, g.page ?? 0), 0);
    const pageCount = Math.max(
      settings.pages ?? 1,
      settings.pageNames?.length ?? 0,
      maxFieldPage + 1,
      maxGesturePage + 1,
    );

    for (let pg = 0; pg < pageCount; pg++) {
      const pots: Array<SurfacePotModel | null> = [null, null, null, null, null, null];
      for (const f of settings.fields ?? []) {
        if (f.hidden) continue;
        if ((f.page ?? 0) === pg && typeof f.pot === 'number' && f.pot >= 0 && f.pot < 6) {
          const potModel = buildPotModel(f, f.pot);
          pots[f.pot] = potModel;
          seeTargets[f.id] = {
            id: f.id,
            label: f.name,
            hardwareId: potModel.hardwareId,
            pageIndex: pg,
          };
        }
      }
      for (const g of settings.gestures ?? []) {
        if (g.page === pg && g.pot >= 0 && g.pot < 6 && !pots[g.pot]) {
          const hwId = POT_IDS[g.pot] ?? 'P1';
          pots[g.pot] = {
            potIndex: g.pot,
            hardwareId: hwId,
            fieldId: `gesture.${pg}.${g.pot}`,
            label: g.name,
            isGesture: true,
            defaultNorm: 0.5,
            rangeSummary: 'Panel Gesture',
            defaultSummary: 'Gesture',
            help: 'On-device hardware gesture control.',
            seeIds: [],
          };
        }
      }
      pages.push({
        index: pg,
        name: settings.pageNames?.[pg]?.trim() || `Page ${pg + 1}`,
        accentColor: sanitizeHexColor(settings.pageColors?.[pg], '#d9a441'),
        help: '',
        pots,
      });
    }
  }

  // Register settings targets in `seeTargets` even when not shown on the performance faceplate
  if (settings?.fields) {
    for (const f of settings.fields) {
      if (!seeTargets[f.id]) {
        seeTargets[f.id] = {
          id: f.id,
          label: `${f.name} (Settings)`,
        };
      }
    }
  }

  // Buttons: support both legacy root `buttons[]` (§5.3) and `ButtonBank` component (§5.5)
  const buttonMap = new Map<number, SurfaceButtonModel>();
  const modeControls: SurfaceModeControl[] = [];

  if (Array.isArray(descriptor.buttons) && descriptor.buttons.length > 0) {
    descriptor.buttons.forEach((b, idx) => {
      const idMatch = b.id.match(/(\d+)/);
      const parsedNum = idMatch ? Number(idMatch[1]) - 1 : idx;
      const buttonIndex = parsedNum >= 0 && parsedNum < 3 ? parsedNum : idx;
      if (buttonIndex >= 0 && buttonIndex < 3) {
        const hwId = BUTTON_IDS[buttonIndex] ?? 'B1';
        buttonMap.set(buttonIndex, {
          buttonIndex,
          hardwareId: hwId,
          id: b.id,
          label: b.name,
          shortLabel: shortenPanelLabel(b.name, 10),
          role: b.role ?? 'modal',
          gestures: Array.isArray(b.actions) ? b.actions : [],
          help: b.help?.trim() ?? '',
        });
      }
    });
  }

  if (buttonsComp) {
    const rawIndices: number[] = [];
    for (const m of buttonsComp.modal ?? []) rawIndices.push(m.index);
    for (const f of buttonsComp.fields ?? []) {
      if (f.btn) rawIndices.push(f.btn.index);
    }
    const usesZeroBased = rawIndices.includes(0);
    const normalizeBtnIndex = (rawIdx: number) => {
      const idx = usesZeroBased ? rawIdx : rawIdx - 1;
      return idx >= 0 && idx < 3 ? idx : null;
    };

    for (const m of buttonsComp.modal ?? []) {
      const bIdx = normalizeBtnIndex(m.index);
      if (bIdx !== null && !buttonMap.has(bIdx)) {
        const hwId = BUTTON_IDS[bIdx] ?? 'B1';
        buttonMap.set(bIdx, {
          buttonIndex: bIdx,
          hardwareId: hwId,
          id: m.id,
          label: m.name,
          shortLabel: shortenPanelLabel(m.name, 10),
          role: 'modal',
          gestures: m.gestures ?? [],
          help: m.help?.trim() ?? '',
          pageIndex: m.page,
        });
      }
    }

    for (const f of buttonsComp.fields ?? []) {
      const labels = Array.isArray(f.disp?.labels) ? f.disp.labels : [];
      if (f.btn) {
        const bIdx = normalizeBtnIndex(f.btn.index);
        if (bIdx !== null && !buttonMap.has(bIdx)) {
          const hwId = BUTTON_IDS[bIdx] ?? 'B1';
          const actionText = f.btn.action?.trim();
          const defaultGestures: HostLinkGesture[] =
            f.btn.gestures && f.btn.gestures.length > 0
              ? f.btn.gestures
              : [
                  {
                    gesture: 'tap',
                    label:
                      labels.length > 0
                        ? actionText
                          ? `${actionText}: ${labels.join(' / ')}`
                          : labels.join(' / ')
                        : actionText
                          ? `${actionText} ${f.name}`
                          : f.name,
                  },
                ];
          buttonMap.set(bIdx, {
            buttonIndex: bIdx,
            hardwareId: hwId,
            id: f.id,
            label: f.name,
            shortLabel: shortenPanelLabel(f.name, 10),
            role: 'state',
            gestures: defaultGestures,
            help: f.help?.trim() ?? '',
            pageIndex: f.page,
          });
        }
      } else {
        const defIdx = typeof f.def === 'number' ? Math.round(f.def) : 0;
        modeControls.push({
          id: f.id,
          name: f.name,
          options: labels,
          defaultOption: labels[defIdx] ?? null,
          help: f.help?.trim() ?? '',
        });
        seeTargets[f.id] = {
          id: f.id,
          label: f.name,
        };
      }
    }
  }

  const hasDeclaredButtons = buttonMap.size > 0;
  const buttons: SurfaceButtonModel[] = [0, 1, 2].map((idx) => {
    const existing = buttonMap.get(idx);
    if (existing) return existing;
    const hwId = BUTTON_IDS[idx] ?? 'B1';
    return {
      buttonIndex: idx,
      hardwareId: hwId,
      id: hwId.toLowerCase(),
      label: hwId,
      shortLabel: hwId,
      role: 'unspecified',
      gestures: [],
      help: '',
    };
  });

  // Jacks J1..J10
  const rawJacks = Array.isArray(descriptor.jacks) ? descriptor.jacks : [];
  const hasDeclaredJacks = rawJacks.length > 0;
  const jackByNum = new Map<number, HostLinkJack>();

  for (const j of rawJacks) {
    const m = j.id.match(/^j(\d+)$/i);
    if (m) {
      jackByNum.set(Number(m[1]), j);
    }
  }

  const DEFAULT_JACK_DEFAULTS: Record<number, { short: string; sig: string }> = {
    1: { short: 'IN L', sig: 'audio-in' },
    2: { short: 'IN R', sig: 'audio-in' },
    9: { short: 'OUT L', sig: 'audio-out' },
    10: { short: 'OUT R', sig: 'audio-out' },
  };

  const jacks: SurfaceJackModel[] = Array.from({ length: 10 }, (_, i) => {
    const num = i + 1;
    const hwId = `J${num}`;
    const decl = jackByNum.get(num);
    if (decl) {
      return {
        jackNumber: num,
        hardwareId: hwId,
        name: decl.name,
        shortLabel: shortenPanelLabel(decl.short?.trim() || decl.name || hwId, 7),
        signalCode: decl.sig,
        signalLabel: JACK_SIG_LABELS[decl.sig] ?? decl.sig,
        isConfigured: true,
        help: decl.help?.trim() ?? '',
        seeIds: Array.isArray(decl.see) ? decl.see : [],
      };
    }

    const fallback = DEFAULT_JACK_DEFAULTS[num];
    return {
      jackNumber: num,
      hardwareId: hwId,
      name: fallback ? (num <= 2 ? `Audio ${fallback.short}` : `Audio ${fallback.short}`) : hwId,
      shortLabel: fallback?.short ?? hwId,
      signalCode: fallback?.sig ?? 'cv-bi',
      signalLabel: fallback ? JACK_SIG_LABELS[fallback.sig] : '±5 V I/O',
      isConfigured: false,
      help: '',
      seeIds: [],
    };
  });

  const defaultAccentColor = pages[0]?.accentColor ?? DEFAULT_ACCENT;

  return {
    firmwareName: descriptor.module.name,
    defaultAccentColor,
    hasPerformancePager,
    isSettingsSurfaceFallback,
    pages,
    altPages,
    altLayoutFieldId,
    buttons,
    modeControls,
    jacks,
    hasDeclaredJacks,
    hasDeclaredButtons,
    seeTargets,
  };
}
