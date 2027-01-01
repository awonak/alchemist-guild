import { z } from 'zod';

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

const HttpUrlSchema = z.string().trim().refine(isHttpUrl, {
  message: 'Must be a valid http:// or https:// URL',
});

export const GestureEntrySchema = z
  .object({
    gesture: z.string().min(1),
    label: z.string().min(1),
  })
  .passthrough();

export const DispSchema = z
  .object({
    kind: z.string().min(1),
  })
  .passthrough();

export const ComponentFieldSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    type: z.enum(['f32', 'enum']),
    off: z.number().int().nonnegative().optional(),
    page: z.number().int().nonnegative().optional(),
    pot: z.number().int().nonnegative().optional(),
    zones: z.number().int().positive().optional(),
    def: z.number().optional(),
    disp: DispSchema.optional(),
    help: z.string().optional(),
    see: z.array(z.string()).optional(),
    hidden: z.boolean().optional(),
    anchor: z.string().optional(),
    btn: z
      .object({
        index: z.number().int().nonnegative(),
        action: z.string().min(1).optional(),
        gestures: z.array(GestureEntrySchema).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const ModalButtonEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    index: z.number().int().nonnegative(),
    page: z.number().int().nonnegative().optional(),
    gestures: z.array(GestureEntrySchema).optional(),
    help: z.string().optional(),
  })
  .passthrough();

export const SettingsGestureSchema = z
  .object({
    page: z.number().int().nonnegative(),
    pot: z.number().int().nonnegative(),
    name: z.string().min(1),
  })
  .passthrough();

export const PagerAltSchema = z
  .object({
    layoutFrom: z.string().min(1),
    pages: z.array(z.array(z.string())),
  })
  .passthrough();

export const ComponentSchema = z
  .object({
    id: z.string().min(1),
    kind: z.string().min(1),
    hash: z.number().int().nonnegative().optional(),
    size: z.number().int().nonnegative().optional(),
    off: z.number().int().nonnegative().optional(),
    name: z.string().optional(),
    pages: z.number().int().positive().optional(),
    pots: z.number().int().positive().optional(),
    pageNames: z.array(z.string()).optional(),
    pageColors: z.array(z.string()).optional(),
    pageHelp: z.array(z.string()).optional(),
    gestures: z.array(SettingsGestureSchema).optional(),
    modal: z.array(ModalButtonEntrySchema).optional(),
    fields: z.array(ComponentFieldSchema).optional(),
    alt: PagerAltSchema.optional(),
  })
  .passthrough();

export const RootButtonSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    role: z.string().optional(),
    actions: z.array(GestureEntrySchema).optional(),
    controls: z
      .array(
        z
          .object({
            field: z.string().min(1),
            action: z.string().min(1),
          })
          .passthrough(),
      )
      .optional(),
    help: z.string().optional(),
    see: z.array(z.string()).optional(),
  })
  .passthrough();

export const JackSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    short: z.string().optional(),
    sig: z.string().min(1),
    norm: z.string().optional(),
    help: z.string().optional(),
    see: z.array(z.string()).optional(),
  })
  .passthrough();

export const ModuleInfoSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    fw: z.string().optional(),
    git: z.string().optional(),
    sdk: z.string().optional(),
    board: z.string().optional(),
    tagline: z.string().optional(),
    homepage: z.union([HttpUrlSchema, z.literal('')]).optional(),
    demoVideo: z.union([HttpUrlSchema, z.literal('')]).optional(),
  })
  .passthrough();

export const HostLinkDescriptorSchema = z
  .object({
    dv: z.literal(1),
    module: ModuleInfoSchema,
    schemaHash: z.number().int().nonnegative().optional(),
    size: z.number().int().nonnegative().optional(),
    components: z.array(ComponentSchema),
    buttons: z.array(RootButtonSchema).optional(),
    jacks: z.array(JackSchema).optional(),
    storage: z
      .object({
        sd: z.boolean().optional(),
        fsv: z.number().int().optional(),
        help: z.string().optional(),
      })
      .passthrough()
      .optional(),
    diagnostics: z
      .object({
        version: z.number().int().optional(),
        logs: z.boolean().optional(),
        values: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    manual: z
      .object({
        tagline: z.string().optional(),
        preamble: z.string().optional(),
        sections: z
          .array(
            z
              .object({
                id: z.string().min(1),
                title: z.string().min(1),
                body: z.string(),
              })
              .passthrough(),
          )
          .optional(),
        presets: z
          .object({
            help: z.string().optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * Validate and summarize an Alchemy SDK HostLink `dv: 1` descriptor JSON payload.
 * Accepts either a raw JSON string or an already-parsed value.
 *
 * @param {string | unknown} rawInput
 */
export function validateDescriptor(rawInput) {
  const errors = [];
  const warnings = [];

  let parsedJson = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsedJson = JSON.parse(rawInput);
    } catch (err) {
      return {
        valid: false,
        errors: [`Descriptor is not valid UTF-8 JSON: ${err instanceof Error ? err.message : String(err)}`],
        warnings,
        descriptor: null,
        summary: null,
      };
    }
  }

  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return {
      valid: false,
      errors: ['Descriptor root must be a JSON object.'],
      warnings,
      descriptor: null,
      summary: null,
    };
  }

  // HostLink §5.2: failed firmware descriptor builds emit an "error" root key
  if ('error' in parsedJson && parsedJson.error !== undefined && parsedJson.error !== null) {
    errors.push(`Descriptor contains a HostLink build error ("error": ${JSON.stringify(parsedJson.error)}).`);
  }

  const parsed = HostLinkDescriptorSchema.safeParse(parsedJson);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      errors.push(`Descriptor schema error at "${path}": ${issue.message}`);
    }
    return {
      valid: false,
      errors,
      warnings,
      descriptor: null,
      summary: null,
    };
  }

  const descriptor = structuredClone(parsed.data);

  // Require at least one field-bearing component (`pager`, `buttons`, `settings`, or custom with fields)
  const fieldBearingComponents = descriptor.components.filter(
    (c) =>
      (Array.isArray(c.fields) && c.fields.length > 0) ||
      (Array.isArray(c.modal) && c.modal.length > 0) ||
      (Array.isArray(c.gestures) && c.gestures.length > 0),
  );

  if (fieldBearingComponents.length === 0) {
    errors.push(
      'Descriptor must contain at least one field-bearing component ("pager", "buttons", or "settings" with declared fields).',
    );
  }

  // Validate pager specifics and sanitize malformed pageColors per HostLink §5
  const pagers = descriptor.components.filter((c) => c.kind === 'pager');
  for (const pager of pagers) {
    if (!pager.fields || pager.fields.length === 0) {
      errors.push(`Pager component "${pager.id}" declares no fields.`);
    }
    if (Array.isArray(pager.pageColors)) {
      pager.pageColors = pager.pageColors.map((color, idx) => {
        if (!color) return '';
        if (!HEX_COLOR_RE.test(color)) {
          warnings.push(
            `Pager "${pager.id}" pageColors[${idx}] ("${color}") is not a valid CSS hex color and will be ignored.`,
          );
          return '';
        }
        return color;
      });
    }
  }

  const buttonComponent = descriptor.components.find((c) => c.kind === 'buttons');
  const rootButtonsCount = Array.isArray(descriptor.buttons) ? descriptor.buttons.length : 0;
  const componentButtonsCount =
    (buttonComponent?.fields?.length ?? 0) + (buttonComponent?.modal?.length ?? 0);
  const totalButtonsCount = rootButtonsCount + componentButtonsCount;

  const jackCount = Array.isArray(descriptor.jacks) ? descriptor.jacks.length : 0;
  const pagerPages = pagers.reduce(
    (sum, p) => sum + (p.pages ?? p.pageNames?.length ?? 0),
    0,
  );

  // Non-blocking PR quality warnings
  if (pagers.length === 0) {
    warnings.push(
      'Descriptor omits a "pager" performance component (site will fall back to Modes & Settings view).',
    );
  }
  if (totalButtonsCount === 0) {
    warnings.push('Descriptor omits button metadata ("buttons" array or "buttons" ButtonBank component).');
  }
  if (jackCount === 0) {
    warnings.push('Descriptor omits panel jack metadata ("jacks" array).');
  }
  if (descriptor.module.git && descriptor.module.git.endsWith('-dirty')) {
    warnings.push(
      `module.git ("${descriptor.module.git}") ends with "-dirty" (likely dumped from uncommitted local changes).`,
    );
  }
  if (descriptor.module.board && descriptor.module.board.toLowerCase() === 'v1') {
    warnings.push('module.board is "v1" (Alchemy Lab production modules use "v2").');
  }

  for (const comp of descriptor.components) {
    for (const field of comp.fields ?? []) {
      if (field.btn && !field.btn.action?.trim()) {
        warnings.push(
          `Component "${comp.id}" field "${field.id}" omits "btn.action" (using fallback button label).`,
        );
      }
    }
  }

  const summary = {
    moduleId: descriptor.module.id,
    moduleName: descriptor.module.name,
    fwVersion: descriptor.module.fw ?? null,
    gitHash: descriptor.module.git ?? null,
    sdkVersion: descriptor.module.sdk ?? null,
    board: descriptor.module.board ?? 'v2',
    tagline: descriptor.module.tagline ?? descriptor.manual?.tagline ?? null,
    homepage: descriptor.module.homepage || null,
    demoVideo: descriptor.module.demoVideo || null,
    pagerPages,
    buttonCount: totalButtonsCount,
    jackCount,
    hasPager: pagers.length > 0,
    hasStorageSd: Boolean(descriptor.storage?.sd),
    hasDiagnostics: Boolean(descriptor.diagnostics),
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    descriptor: errors.length === 0 ? descriptor : null,
    summary,
  };
}
