/**
 * Exact physical millimeter coordinates for the Hermetic Modular Alchemy Lab V2 12HP panel,
 * parsed directly from `hermetic-modular/alchemy-sdk/panel/front-panel-template.kicad_pcb`
 * and verified against the Echoa Interactive Manual (`J1–J10` column-major 2×5 grid).
 */

export const PANEL_MM = {
  width: 60.96,
  height: 128.5,
  topBarY: 7.22,
  bottomBarY: 122.17,
  titleY: 4.55,
  footerY: 125.75,
  mountingSlots: [
    { cx: 7.09, cy: 3.0, w: 5.1, h: 3.4 },
    { cx: 53.86, cy: 3.01, w: 5.1, h: 3.4 },
    { cx: 7.09, cy: 125.5, w: 5.1, h: 3.4 },
    { cx: 53.87, cy: 125.51, w: 5.1, h: 3.4 },
  ],
  pots: [
    { index: 0, id: 'P1', cx: 12.76, cy: 21.3 },
    { index: 1, id: 'P2', cx: 47.76, cy: 21.3 },
    { index: 2, id: 'P3', cx: 12.76, cy: 49.3 },
    { index: 3, id: 'P4', cx: 47.76, cy: 49.3 },
    { index: 4, id: 'P5', cx: 12.76, cy: 77.3 },
    { index: 5, id: 'P6', cx: 47.76, cy: 77.3 },
  ],
  potLedRingRadius: 10.1,
  potLedStrokeWidth: 1.4,
  potCapRadius: 6.8,
  potLabelOffsetY: 14.1,
  potBottomPipOffsetY: 9.65,
  // KiCad F.Mask arc runs from 111.4° (bottom-left ~7:30) clockwise 317.2° to 68.6° (bottom-right ~4:30)
  arcStartDeg: 111.4,
  arcSweepDeg: 317.2,
  buttons: [
    { index: 0, id: 'B1', cx: 30.26, cy: 21.31 },
    { index: 1, id: 'B2', cx: 30.26, cy: 49.31 },
    { index: 2, id: 'B3', cx: 30.26, cy: 77.32 },
  ],
  buttonRadius: 3.1,
  buttonTopLedOffsetY: -6.3,
  buttonBottomLedOffsetY: 6.6,
  buttonLabelOffsetY: 10.75,
  usbC: {
    cx: 30.33,
    cy: 91.29,
    w: 10.03,
    h: 4.05,
  },
  // Column-major 2×5 jack grid: Top row J1, J3, J5, J7, J9; Bottom row J2, J4, J6, J8, J10
  jacks: [
    { jackNumber: 1, id: 'J1', cx: 6.7, cy: 100.12, labelY: 107.35 },
    { jackNumber: 2, id: 'J2', cx: 6.7, cy: 113.06, labelY: 120.3 },
    { jackNumber: 3, id: 'J3', cx: 18.51, cy: 100.12, labelY: 107.35 },
    { jackNumber: 4, id: 'J4', cx: 18.51, cy: 113.06, labelY: 120.3 },
    { jackNumber: 5, id: 'J5', cx: 30.29, cy: 100.12, labelY: 107.35 },
    { jackNumber: 6, id: 'J6', cx: 30.29, cy: 113.06, labelY: 120.3 },
    { jackNumber: 7, id: 'J7', cx: 42.01, cy: 100.12, labelY: 107.35 },
    { jackNumber: 8, id: 'J8', cx: 42.01, cy: 113.06, labelY: 120.3 },
    { jackNumber: 9, id: 'J9', cx: 53.9, cy: 100.12, labelY: 107.35 },
    { jackNumber: 10, id: 'J10', cx: 53.89, cy: 113.06, labelY: 120.3 },
  ],
  jackOuterRadius: 3.2,
  jackInnerRadius: 1.9,
} as const;

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Compute an SVG circular arc `d` path from `startDeg` sweeping clockwise by `sweepDeg` degrees
 * around `(cx, cy)` with radius `r` (in standard SVG coordinates where `0°` = +X 3 o'clock, `90°` = +Y 6 o'clock).
 */
export function describeClockwiseArc(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  sweepDeg: number,
): string {
  const clamped = Math.max(0.5, Math.min(359.5, sweepDeg));
  const endDeg = startDeg + clamped;
  const x1 = cx + r * Math.cos(degToRad(startDeg));
  const y1 = cy + r * Math.sin(degToRad(startDeg));
  const x2 = cx + r * Math.cos(degToRad(endDeg));
  const y2 = cy + r * Math.sin(degToRad(endDeg));
  const largeArcFlag = clamped > 180 ? 1 : 0;
  return `M ${x1.toFixed(3)} ${y1.toFixed(3)} A ${r.toFixed(3)} ${r.toFixed(3)} 0 ${largeArcFlag} 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`;
}

/**
 * Compute the knob pointer endpoint `(x2, y2)` for normalized position `norm` (`0..1`).
 */
export function computeKnobPointer(
  cx: number,
  cy: number,
  norm: number,
  innerRadius = 2.0,
  outerRadius = 6.2,
): { x1: number; y1: number; x2: number; y2: number } {
  const clamped = Math.max(0, Math.min(1, norm));
  const angleDeg = PANEL_MM.arcStartDeg + clamped * PANEL_MM.arcSweepDeg;
  const rad = degToRad(angleDeg);
  return {
    x1: Number((cx + innerRadius * Math.cos(rad)).toFixed(3)),
    y1: Number((cy + innerRadius * Math.sin(rad)).toFixed(3)),
    x2: Number((cx + outerRadius * Math.cos(rad)).toFixed(3)),
    y2: Number((cy + outerRadius * Math.sin(rad)).toFixed(3)),
  };
}

/**
 * Format a pot parameter label for the 12HP SVG silkscreen (`<= 12` chars intact, clean ellipsis beyond).
 */
export function formatSvgPotLabel(raw: string, maxChars = 12): string {
  const upper = raw.trim().replace(/\s+/g, ' ').toUpperCase();
  if (upper.length <= maxChars) return upper;
  return `${upper.slice(0, maxChars - 1).trimEnd()}…`;
}
