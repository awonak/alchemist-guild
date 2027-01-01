import type {
  FirmwareSurfaceModel,
  SurfaceButtonModel,
  SurfaceJackModel,
  SurfacePageModel,
  SurfacePotModel,
} from '../lib/descriptor';
import { renderInlineMarkdown } from '../lib/descriptor';
import {
  PANEL_MM,
  computeKnobPointer,
  describeClockwiseArc,
  formatSvgPotLabel,
} from '../lib/panel-geometry';

type SelectedControl =
  | { kind: 'pot'; index: number }
  | { kind: 'button'; index: number }
  | { kind: 'jack'; jackNumber: number };

class AlchemyFaceplateElement extends HTMLElement {
  private surface!: FirmwareSurfaceModel;
  private activePageIndex = 0;
  private useAltLayout = false;
  private selected: SelectedControl = { kind: 'pot', index: 0 };

  connectedCallback() {
    const raw = this.dataset.surface;
    if (!raw) return;
    try {
      this.surface = JSON.parse(raw) as FirmwareSurfaceModel;
    } catch {
      return;
    }

    // Pick initial selected control
    const firstPage = this.getActivePages()[0];
    const firstOccupiedPot = firstPage?.pots.findIndex((p) => p !== null) ?? -1;
    if (firstOccupiedPot >= 0) {
      this.selected = { kind: 'pot', index: firstOccupiedPot };
    } else if (this.surface.hasDeclaredButtons) {
      this.selected = { kind: 'button', index: 0 };
    } else {
      this.selected = { kind: 'jack', jackNumber: 1 };
    }

    this.bindEvents();
    this.renderState();
  }

  private getActivePages(): SurfacePageModel[] {
    if (this.useAltLayout && this.surface.altPages && this.surface.altPages.length > 0) {
      return this.surface.altPages;
    }
    return this.surface.pages;
  }

  private getCurrentPage(): SurfacePageModel | undefined {
    const pages = this.getActivePages();
    return pages[this.activePageIndex] ?? pages[0];
  }

  private bindEvents() {
    // Page tabs (click + Left/Right/Home/End keyboard roving focus)
    const tabs = Array.from(this.querySelectorAll<HTMLButtonElement>('[data-page-tab]'));
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const idx = Number(tab.dataset.pageTab ?? 0);
        this.selectPage(idx, false);
      });

      tab.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const cur = tabs.indexOf(tab);
        let next = cur;
        if (e.key === 'ArrowRight') next = (cur + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (cur - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        this.selectPage(next, true);
      });
    });

    // Optional alternate layout toggle
    const altBtn = this.querySelector<HTMLButtonElement>('[data-alt-toggle]');
    altBtn?.addEventListener('click', () => {
      this.useAltLayout = !this.useAltLayout;
      altBtn.setAttribute('aria-pressed', String(this.useAltLayout));
      this.renderState();
    });

    // SVG Pots, Buttons, Jacks interactive groups
    this.querySelectorAll<SVGGElement>('[data-pot-idx]').forEach((el) => {
      const idx = Number(el.dataset.potIdx ?? 0);
      const activate = () => {
        this.selected = { kind: 'pot', index: idx };
        this.renderState();
      };
      el.addEventListener('click', activate);
      el.addEventListener('mouseenter', activate);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });

    this.querySelectorAll<SVGGElement>('[data-btn-idx]').forEach((el) => {
      const idx = Number(el.dataset.btnIdx ?? 0);
      const activate = () => {
        this.selected = { kind: 'button', index: idx };
        this.renderState();
      };
      el.addEventListener('click', activate);
      el.addEventListener('mouseenter', activate);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });

    this.querySelectorAll<SVGGElement>('[data-jack-num]').forEach((el) => {
      const num = Number(el.dataset.jackNum ?? 1);
      const activate = () => {
        this.selected = { kind: 'jack', jackNumber: num };
        this.renderState();
      };
      el.addEventListener('click', activate);
      el.addEventListener('mouseenter', activate);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate();
        }
      });
    });

    // Inspector "See also" cross-reference clicks
    this.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-see-id]');
      if (!target) return;
      const fieldId = target.dataset.seeId;
      if (fieldId) this.focusFieldById(fieldId);
    });

    // External cross-reference events dispatched from ControlSurfaceTables
    document.addEventListener('guild:focus-control', ((e: CustomEvent<{ fieldId?: string; pageIndex?: number; potIndex?: number; jackNumber?: number; buttonIndex?: number }>) => {
      const detail = e.detail;
      if (!detail) return;
      if (detail.fieldId) {
        this.focusFieldById(detail.fieldId);
      } else if (typeof detail.jackNumber === 'number') {
        this.selected = { kind: 'jack', jackNumber: detail.jackNumber };
        this.renderState();
      } else if (typeof detail.buttonIndex === 'number') {
        this.selected = { kind: 'button', index: detail.buttonIndex };
        this.renderState();
      } else if (typeof detail.potIndex === 'number') {
        if (typeof detail.pageIndex === 'number') {
          this.activePageIndex = detail.pageIndex;
        }
        this.selected = { kind: 'pot', index: detail.potIndex };
        this.renderState();
      }
    }) as EventListener);

    // Sync page switches initiated from ControlSurfaceTables Knobs sub-tabs
    document.addEventListener('guild:select-page', ((e: CustomEvent<{ pageIndex?: number }>) => {
      if (typeof e.detail?.pageIndex === 'number') {
        this.selectPage(e.detail.pageIndex, false);
      }
    }) as EventListener);
  }

  private lastEmittedPageIndex = -1;

  private focusFieldById(fieldId: string) {
    const pages = this.getActivePages();
    for (let pg = 0; pg < pages.length; pg++) {
      const potIdx = pages[pg].pots.findIndex((p) => p?.fieldId === fieldId);
      if (potIdx !== -1) {
        this.activePageIndex = pg;
        this.selected = { kind: 'pot', index: potIdx };
        this.renderState();
        return;
      }
    }
  }

  private selectPage(index: number, moveFocus: boolean) {
    const pages = this.getActivePages();
    if (index < 0 || index >= pages.length) return;
    this.activePageIndex = index;
    this.renderState();

    const tabs = Array.from(this.querySelectorAll<HTMLButtonElement>('[data-page-tab]'));
    const activeTab = tabs[index];
    if (activeTab) {
      activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (moveFocus) activeTab.focus();
    }
  }

  private renderState() {
    const page = this.getCurrentPage();
    const accent = page?.accentColor ?? this.surface.defaultAccentColor;

    if (this.activePageIndex !== this.lastEmittedPageIndex) {
      this.lastEmittedPageIndex = this.activePageIndex;
      document.dispatchEvent(
        new CustomEvent('guild:page-changed', {
          detail: { pageIndex: this.activePageIndex },
        }),
      );
    }

    // 1. Update page tabs
    const tabs = Array.from(this.querySelectorAll<HTMLButtonElement>('[data-page-tab]'));
    tabs.forEach((tab, idx) => {
      const isSelected = idx === this.activePageIndex;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
    });

    // 2. Update page-level help note
    const pageHelpEl = this.querySelector<HTMLElement>('[data-page-help]');
    if (pageHelpEl) {
      if (page?.help) {
        pageHelpEl.innerHTML = renderInlineMarkdown(page.help);
        pageHelpEl.hidden = false;
      } else {
        pageHelpEl.hidden = true;
      }
    }

    // 3. Update SVG pots for current page
    PANEL_MM.pots.forEach((potGeo) => {
      const group = this.querySelector<SVGGElement>(`[data-pot-idx="${potGeo.index}"]`);
      if (!group) return;
      const potModel = page?.pots[potGeo.index] ?? null;
      const norm = potModel?.defaultNorm ?? 0.5;
      const isSelected = this.selected.kind === 'pot' && this.selected.index === potGeo.index;

      const activeArc = group.querySelector<SVGPathElement>('[data-pot-active-arc]');
      if (activeArc) {
        activeArc.setAttribute(
          'd',
          describeClockwiseArc(
            potGeo.cx,
            potGeo.cy,
            PANEL_MM.potLedRingRadius,
            PANEL_MM.arcStartDeg,
            Math.max(8, norm * PANEL_MM.arcSweepDeg),
          ),
        );
        activeArc.setAttribute('stroke', potModel ? accent : '#2a313d');
      }

      const pip = group.querySelector<SVGRectElement>('[data-pot-pip]');
      if (pip) {
        pip.setAttribute('fill', potModel ? accent : '#2a313d');
      }

      const ptr = computeKnobPointer(potGeo.cx, potGeo.cy, norm, 1.8, 6.0);
      const ptrLine = group.querySelector<SVGLineElement>('[data-pot-pointer]');
      if (ptrLine) {
        ptrLine.setAttribute('x1', String(ptr.x1));
        ptrLine.setAttribute('y1', String(ptr.y1));
        ptrLine.setAttribute('x2', String(ptr.x2));
        ptrLine.setAttribute('y2', String(ptr.y2));
      }

      const labelEl = group.querySelector<SVGTextElement>('[data-pot-label]');
      if (labelEl) {
        labelEl.textContent = formatSvgPotLabel(potModel?.label ?? potGeo.id, 12);
        labelEl.setAttribute('fill', isSelected ? '#ffffff' : potModel ? '#d5dce6' : '#636c7c');
      }

      const ringHalo = group.querySelector<SVGCircleElement>('[data-pot-halo]');
      if (ringHalo) {
        ringHalo.setAttribute('opacity', isSelected ? '1' : '0');
        ringHalo.setAttribute('stroke', accent);
      }
    });

    // 4. Update SVG buttons highlight + LED accents
    PANEL_MM.buttons.forEach((btnGeo) => {
      const group = this.querySelector<SVGGElement>(`[data-btn-idx="${btnGeo.index}"]`);
      if (!group) return;
      const isSelected = this.selected.kind === 'button' && this.selected.index === btnGeo.index;
      const topLed = group.querySelector<SVGCircleElement>('[data-btn-top-led]');
      if (topLed) {
        topLed.setAttribute('fill', btnGeo.index === 0 ? accent : '#2d3543');
      }
      const halo = group.querySelector<SVGCircleElement>('[data-btn-halo]');
      if (halo) {
        halo.setAttribute('opacity', isSelected ? '1' : '0');
        halo.setAttribute('stroke', accent);
      }
    });

    // 5. Update SVG jacks highlight
    PANEL_MM.jacks.forEach((jackGeo) => {
      const group = this.querySelector<SVGGElement>(`[data-jack-num="${jackGeo.jackNumber}"]`);
      if (!group) return;
      const isSelected =
        this.selected.kind === 'jack' && this.selected.jackNumber === jackGeo.jackNumber;
      const halo = group.querySelector<SVGCircleElement>('[data-jack-halo]');
      if (halo) {
        halo.setAttribute('opacity', isSelected ? '1' : '0');
        halo.setAttribute('stroke', accent);
      }
    });

    // 6. Render Inspector panel
    this.renderInspector(page, accent);

    // 7. Highlight matching row in ControlSurfaceTables
    this.syncTableRowHighlight(page);
  }

  private renderInspector(page: SurfacePageModel | undefined, accent: string) {
    const badgeEl = this.querySelector<HTMLElement>('[data-inspector-badge]');
    const titleEl = this.querySelector<HTMLElement>('[data-inspector-title]');
    const metaEl = this.querySelector<HTMLElement>('[data-inspector-meta]');
    const helpEl = this.querySelector<HTMLElement>('[data-inspector-help]');
    const seeWrap = this.querySelector<HTMLElement>('[data-inspector-see]');

    if (!badgeEl || !titleEl || !metaEl || !helpEl || !seeWrap) return;

    badgeEl.style.color = accent;

    if (this.selected.kind === 'pot') {
      const pot: SurfacePotModel | null = page?.pots[this.selected.index] ?? null;
      const hwId = PANEL_MM.pots[this.selected.index]?.id ?? 'P1';
      if (pot) {
        badgeEl.textContent = `${hwId} · ${page?.name ?? 'Knob'}`;
        titleEl.textContent = pot.label;
        metaEl.textContent = `Range: ${pot.rangeSummary} · Default: ${pot.defaultSummary}`;
        helpEl.innerHTML = pot.help
          ? renderInlineMarkdown(pot.help)
          : '<span style="color: var(--text-muted);">No additional HostLink help text declared for this knob.</span>';
        this.renderSeeChips(seeWrap, pot.seeIds);
      } else {
        badgeEl.textContent = hwId;
        titleEl.textContent = 'Unassigned Pot';
        metaEl.textContent = page ? `${page.name}` : 'No pager active';
        helpEl.innerHTML =
          '<span style="color: var(--text-muted);">This potentiometer has no HostLink parameter assigned on this page.</span>';
        seeWrap.innerHTML = '';
        seeWrap.hidden = true;
      }
      return;
    }

    if (this.selected.kind === 'button') {
      const btn: SurfaceButtonModel | undefined = this.surface.buttons[this.selected.index];
      badgeEl.textContent = `${btn?.hardwareId ?? 'B1'} · Push Button`;
      titleEl.textContent = btn?.label ?? 'Button';
      metaEl.textContent =
        btn && btn.gestures.length > 0
          ? btn.gestures.map((g) => `${g.gesture}: ${g.label}`).join(' · ')
          : btn?.role === 'unspecified'
            ? 'See firmware README for button gestures'
            : `Role: ${btn?.role ?? 'modal'}`;
      helpEl.innerHTML = btn?.help
        ? renderInlineMarkdown(btn.help)
        : '<span style="color: var(--text-muted);">Hover or tap another control on the panel to inspect it.</span>';
      seeWrap.innerHTML = '';
      seeWrap.hidden = true;
      return;
    }

    const jack: SurfaceJackModel | undefined = this.surface.jacks[this.selected.jackNumber - 1];
    badgeEl.textContent = `${jack?.hardwareId ?? 'J1'} · ${jack?.signalLabel ?? 'Jack'}`;
    titleEl.textContent = jack?.name ?? `Jack ${this.selected.jackNumber}`;
    metaEl.textContent = jack?.isConfigured
      ? `Panel label: ${jack.shortLabel} · Signal: ${jack.signalLabel}`
      : `Hardware jack ${jack?.hardwareId ?? ''} (not declared in HostLink descriptor)`;
    helpEl.innerHTML = jack?.help
      ? renderInlineMarkdown(jack.help)
      : '<span style="color: var(--text-muted);">See firmware README for detailed patching behavior.</span>';
    this.renderSeeChips(seeWrap, jack?.seeIds ?? []);
  }

  private renderSeeChips(container: HTMLElement, seeIds: string[]) {
    container.innerHTML = '';
    const validTargets = seeIds
      .map((id) => this.surface.seeTargets[id])
      .filter((t): t is NonNullable<typeof t> => Boolean(t));

    if (validTargets.length === 0) {
      container.hidden = true;
      return;
    }

    const label = document.createElement('span');
    label.className = 'text-xs font-mono uppercase tracking-wider';
    label.style.color = 'var(--text-muted)';
    label.textContent = 'See also:';
    container.appendChild(label);

    for (const target of validTargets) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.dataset.seeId = target.id;
      chip.className =
        'rounded px-2 py-0.5 text-xs font-mono transition-colors hover:underline cursor-pointer';
      chip.style.backgroundColor = 'var(--bg-elevated)';
      chip.style.border = '1px solid var(--border-subtle)';
      chip.style.color = 'var(--text-primary)';
      chip.textContent = target.hardwareId ? `${target.hardwareId} · ${target.label}` : target.label;
      container.appendChild(chip);
    }
    container.hidden = false;
  }

  private syncTableRowHighlight(page: SurfacePageModel | undefined) {
    document.querySelectorAll<HTMLTableRowElement>('[data-surface-row]').forEach((row) => {
      row.removeAttribute('data-highlighted');
    });

    let key = '';
    if (this.selected.kind === 'pot') {
      const pot = page?.pots[this.selected.index];
      if (pot) key = `pot:${pot.fieldId}`;
    } else if (this.selected.kind === 'button') {
      const btn = this.surface.buttons[this.selected.index];
      if (btn) key = `button:${btn.hardwareId}`;
    } else if (this.selected.kind === 'jack') {
      key = `jack:J${this.selected.jackNumber}`;
    }

    if (key) {
      document
        .querySelectorAll<HTMLTableRowElement>(`[data-surface-row="${CSS.escape(key)}"]`)
        .forEach((row) => {
          row.setAttribute('data-highlighted', 'true');
        });
    }
  }
}

if (!customElements.get('alchemy-faceplate')) {
  customElements.define('alchemy-faceplate', AlchemyFaceplateElement);
}
