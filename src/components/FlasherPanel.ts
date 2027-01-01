import { isWebSerialSupported, rebootModuleToDfu } from '../lib/hostlink';
import { flashAlchemyFirmware, isWebUsbSupported } from '../lib/webdfu/dfuse';

class GuildFlasherPanelElement extends HTMLElement {
  private isBusy = false;

  connectedCallback() {
    const binUrl = this.dataset.binUrl ?? '';
    const sha256 = this.dataset.sha256 ?? '';

    const capBadge = this.querySelector<HTMLElement>('[data-capability-badge]');
    const unsupportedBanner = this.querySelector<HTMLElement>('[data-unsupported-banner]');
    const rebootBtn = this.querySelector<HTMLButtonElement>('[data-reboot-dfu-btn]');
    const flashBtn = this.querySelector<HTMLButtonElement>('[data-flash-dfu-btn]');
    const copyShaBtn = this.querySelector<HTMLButtonElement>('[data-copy-sha-btn]');
    const copyCliBtn = this.querySelector<HTMLButtonElement>('[data-copy-cli-btn]');

    const webUsbOk = isWebUsbSupported();
    const webSerialOk = isWebSerialSupported();

    if (capBadge) {
      if (webUsbOk) {
        capBadge.textContent = 'WebDFU Ready';
        capBadge.style.color = 'var(--accent-gold)';
        capBadge.style.backgroundColor = 'var(--accent-gold-soft)';
      } else {
        capBadge.textContent = 'Download Mode';
        capBadge.style.color = 'var(--text-muted)';
        capBadge.style.backgroundColor = 'var(--bg-inset)';
      }
    }

    if (!webUsbOk) {
      if (unsupportedBanner) unsupportedBanner.hidden = false;
      if (flashBtn) flashBtn.disabled = true;
    }

    if (!webSerialOk && rebootBtn) {
      rebootBtn.disabled = true;
      rebootBtn.title = 'WebSerial requires a Chromium desktop browser (Chrome, Edge, Brave, Opera)';
    }

    rebootBtn?.addEventListener('click', async () => {
      if (this.isBusy) return;
      this.setBusy(true);
      this.setStatus(
        'info',
        'Opening HostLink USB serial connection…',
        5,
      );
      try {
        const { moduleInfo } = await rebootModuleToDfu((msg) => {
          this.setStatus('info', msg, 40);
        });
        const name = moduleInfo?.moduleName ?? 'Alchemy Lab';
        this.setStatus(
          'success',
          `${name} is rebooting into DFU mode (LED rings breathing). Wait ~1 second, then click "Connect & Flash" below.`,
          100,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Ignore silent user cancellation of browser port chooser
        if (/No port selected|cancelled/i.test(msg)) {
          this.hideStatus();
        } else {
          this.setStatus(
            'error',
            `HostLink reboot did not complete: ${msg} (Close any other open Web Programmer tab, or hold B3 at boot.)`,
          );
        }
      } finally {
        this.setBusy(false);
      }
    });

    flashBtn?.addEventListener('click', async () => {
      if (this.isBusy || !binUrl || !sha256) return;
      this.setBusy(true);
      try {
        await flashAlchemyFirmware({
          binUrl,
          expectedSha256: sha256,
          onProgress: (prog) => {
            this.setStatus(
              prog.phase === 'done' ? 'success' : 'info',
              prog.message,
              prog.percent,
            );
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/No device selected|cancelled/i.test(msg)) {
          this.hideStatus();
        } else {
          this.setStatus('error', msg);
        }
      } finally {
        this.setBusy(false);
      }
    });

    copyShaBtn?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(sha256);
        const orig = copyShaBtn.textContent;
        copyShaBtn.textContent = 'Copied SHA-256!';
        setTimeout(() => {
          copyShaBtn.textContent = orig;
        }, 1600);
      } catch {}
    });

    copyCliBtn?.addEventListener('click', async () => {
      const cmd = this.dataset.cliCmd ?? '';
      try {
        await navigator.clipboard.writeText(cmd);
        const orig = copyCliBtn.textContent;
        copyCliBtn.textContent = 'Copied!';
        setTimeout(() => {
          copyCliBtn.textContent = orig;
        }, 1600);
      } catch {}
    });
  }

  private setBusy(busy: boolean) {
    this.isBusy = busy;
    const rebootBtn = this.querySelector<HTMLButtonElement>('[data-reboot-dfu-btn]');
    const flashBtn = this.querySelector<HTMLButtonElement>('[data-flash-dfu-btn]');
    if (rebootBtn && isWebSerialSupported()) rebootBtn.disabled = busy;
    if (flashBtn && isWebUsbSupported()) flashBtn.disabled = busy;
  }

  private hideStatus() {
    const box = this.querySelector<HTMLElement>('[data-flash-status-box]');
    if (box) box.hidden = true;
  }

  private setStatus(kind: 'info' | 'success' | 'error', message: string, percent?: number) {
    const box = this.querySelector<HTMLElement>('[data-flash-status-box]');
    const textEl = this.querySelector<HTMLElement>('[data-flash-status-text]');
    const barWrap = this.querySelector<HTMLElement>('[data-flash-progress-wrap]');
    const barFill = this.querySelector<HTMLElement>('[data-flash-progress-fill]');

    if (!box || !textEl) return;
    box.hidden = false;
    textEl.textContent = message;

    if (kind === 'error') {
      box.style.borderColor = '#b91c1c';
      box.style.backgroundColor = 'rgba(185, 28, 28, 0.12)';
      textEl.style.color = 'var(--text-primary)';
      if (barWrap) barWrap.hidden = true;
      return;
    }

    if (kind === 'success') {
      box.style.borderColor = 'var(--accent-teal)';
      box.style.backgroundColor = 'var(--accent-teal-soft)';
      textEl.style.color = 'var(--text-primary)';
    } else {
      box.style.borderColor = 'var(--accent-gold)';
      box.style.backgroundColor = 'var(--accent-gold-soft)';
      textEl.style.color = 'var(--text-primary)';
    }

    if (barWrap && barFill) {
      if (typeof percent === 'number') {
        barWrap.hidden = false;
        const clamped = Math.max(0, Math.min(100, percent));
        barFill.style.width = `${clamped}%`;
        barWrap.setAttribute('aria-valuenow', String(clamped));
      } else {
        barWrap.hidden = true;
      }
    }
  }
}

if (!customElements.get('guild-flasher-panel')) {
  customElements.define('guild-flasher-panel', GuildFlasherPanelElement);
}
