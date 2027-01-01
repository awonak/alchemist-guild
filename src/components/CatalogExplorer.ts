type ViewMode = 'all' | 'by-user';

class GuildCatalogExplorerElement extends HTMLElement {
  private query = '';
  private activeTopic = 'all';
  private activeUser = 'all';
  private viewMode: ViewMode = 'all';

  connectedCallback() {
    const params = new URLSearchParams(window.location.search);
    const urlView = params.get('view');
    const urlTopic = params.get('topic');
    const urlUser = params.get('author');
    const urlQ = params.get('q');

    if (urlView === 'by-user') this.viewMode = 'by-user';
    if (urlTopic) this.activeTopic = urlTopic.toLowerCase();
    if (urlUser) this.activeUser = urlUser.toLowerCase();
    if (urlQ) this.query = urlQ;

    const searchInput = this.querySelector<HTMLInputElement>('#catalog-search-input');
    const authorSelect = this.querySelector<HTMLSelectElement>('#catalog-author-filter');
    const resetBtn = this.querySelector<HTMLButtonElement>('[data-reset-filters]');

    if (searchInput && this.query) searchInput.value = this.query;
    if (authorSelect && this.activeUser !== 'all') authorSelect.value = this.activeUser;

    searchInput?.addEventListener('input', () => {
      this.query = searchInput.value.trim();
      this.applyFilters();
    });

    authorSelect?.addEventListener('change', () => {
      this.activeUser = authorSelect.value;
      this.applyFilters();
    });

    this.querySelectorAll<HTMLButtonElement>('[data-topic-pill]').forEach((pill) => {
      pill.addEventListener('click', () => {
        this.activeTopic = pill.dataset.topicPill ?? 'all';
        this.applyFilters();
      });
    });

    this.querySelectorAll<HTMLButtonElement>('[data-view-btn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.viewBtn as ViewMode;
        if (mode === 'all' || mode === 'by-user') {
          this.viewMode = mode;
          this.applyFilters();
        }
      });
    });

    resetBtn?.addEventListener('click', () => {
      this.query = '';
      this.activeTopic = 'all';
      this.activeUser = 'all';
      if (searchInput) searchInput.value = '';
      if (authorSelect) authorSelect.value = 'all';
      this.applyFilters();
    });

    this.applyFilters();
  }

  private matchesCard(card: HTMLElement): boolean {
    const q = this.query.toLowerCase();
    if (q) {
      const hay = card.dataset.fwSearch ?? '';
      if (!hay.includes(q)) return false;
    }
    if (this.activeUser !== 'all') {
      if ((card.dataset.fwUser ?? '') !== this.activeUser) return false;
    }
    if (this.activeTopic !== 'all') {
      const topics = (card.dataset.fwTopics ?? '').split(',').filter(Boolean);
      if (!topics.includes(this.activeTopic)) return false;
    }
    return true;
  }

  private applyFilters() {
    // Update topic pill active styles
    this.querySelectorAll<HTMLButtonElement>('[data-topic-pill]').forEach((pill) => {
      const active = (pill.dataset.topicPill ?? 'all') === this.activeTopic;
      pill.setAttribute('aria-pressed', String(active));
      if (active) {
        pill.style.backgroundColor = 'var(--accent-gold-fill)';
        pill.style.color = '#120e05';
        pill.style.borderColor = 'transparent';
      } else {
        pill.style.backgroundColor = 'var(--bg-surface)';
        pill.style.color = 'var(--text-secondary)';
        pill.style.borderColor = 'var(--border-subtle)';
      }
    });

    // Update view toggle active styles
    this.querySelectorAll<HTMLButtonElement>('[data-view-btn]').forEach((btn) => {
      const active = btn.dataset.viewBtn === this.viewMode;
      btn.setAttribute('aria-pressed', String(active));
      if (active) {
        btn.style.backgroundColor = 'var(--bg-elevated)';
        btn.style.color = 'var(--text-primary)';
        btn.style.borderColor = 'var(--accent-gold)';
      } else {
        btn.style.backgroundColor = 'transparent';
        btn.style.color = 'var(--text-secondary)';
        btn.style.borderColor = 'transparent';
      }
    });

    const allGrid = this.querySelector<HTMLElement>('[data-view-container="all"]');
    const byUserContainer = this.querySelector<HTMLElement>('[data-view-container="by-user"]');
    const emptyFiltered = this.querySelector<HTMLElement>('[data-empty-filtered]');

    if (allGrid) allGrid.hidden = this.viewMode !== 'all';
    if (byUserContainer) byUserContainer.hidden = this.viewMode !== 'by-user';

    const activeContainer = this.viewMode === 'all' ? allGrid : byUserContainer;
    let visibleCount = 0;

    if (activeContainer) {
      activeContainer.querySelectorAll<HTMLElement>('[data-fw-card]').forEach((card) => {
        const match = this.matchesCard(card);
        card.hidden = !match;
        if (match) visibleCount++;
      });

      if (this.viewMode === 'by-user') {
        activeContainer.querySelectorAll<HTMLElement>('[data-author-group]').forEach((group) => {
          const anyVisible = Array.from(group.querySelectorAll<HTMLElement>('[data-fw-card]')).some(
            (c) => !c.hidden,
          );
          group.hidden = !anyVisible;
        });
      }
    }

    if (emptyFiltered) {
      const totalCards = this.querySelectorAll('[data-view-container="all"] [data-fw-card]').length;
      emptyFiltered.hidden = totalCards === 0 || visibleCount > 0;
    }
  }
}

if (!customElements.get('guild-catalog-explorer')) {
  customElements.define('guild-catalog-explorer', GuildCatalogExplorerElement);
}
