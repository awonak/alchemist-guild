# Contributing a Firmware to Alchemist Guild

Alchemist Guild showcases open-source community firmwares for **Hermetic Modular's Alchemy Lab V2** and lets users inspect control surfaces and flash verified `.bin` builds directly in the browser over WebDFU.

There are **no custom Alchemist Guild metadata files** to maintain — the catalog is generated directly from your firmware's native **Alchemy SDK HostLink `*.descriptor.json`** (`dv: 1`) and your **GitHub repository metadata** (description, topics, license, and release assets).

---

## 1. Firmware Compliance Requirements

Every pull request adding or updating a firmware is automatically checked by [`validate-pr.yml`](../.github/workflows/validate-pr.yml) against six requirements:

1. **Submodule Path & HTTPS URL:** Added as a Git submodule at `firmwares/<github-user>/<repo>` pointing to `https://github.com/<github-user>/<repo>.git` (SSH `git@github.com:` URLs are rejected so unauthenticated CI and community clones work cleanly).
2. **Pinned to a Published Release Tag:** The submodule commit SHA must match an exact published (non-draft, non-prerelease) GitHub Release tag on `<github-user>/<repo>`.
3. **Automated GitHub Release Workflow:** Your repository must include an automated release workflow under `.github/workflows/` (such as [`release-please`](https://github.com/googleapis/release-please-action) or `softprops/action-gh-release`) that builds and attaches release binaries automatically.
4. **Open-Source License:** Your repository must include an OSI-recognized open-source `LICENSE` file.
5. **Valid Alchemy Lab `.bin` Asset:** The pinned GitHub Release must attach a firmware `.bin` built for the Alchemy Lab Daisy bootloader (`APP_TYPE=BOOT_SRAM` up to `512 KiB` or `APP_TYPE=BOOT_QSPI` up to `7.75 MiB`, targeting QSPI `0x90040000`). If `SHA256SUMS.txt` is attached, its checksum is verified automatically.
6. **Valid HostLink `*.descriptor.json` (`dv: 1`):** Attached to the pinned GitHub Release (recommended) or committed at your repository root (`<repo>.descriptor.json` or `descriptor.json`).

> [!TIP]
> Add descriptive **GitHub repository topics** (e.g., `synth`, `fx`, `reverb`, `delay`, `granular`, `sequencer`) to your firmware repository — Alchemist Guild uses them automatically as filter categories on the catalog page!

---

## 2. Generating Your HostLink `*.descriptor.json`

Firmwares built with [`hermetic-modular/alchemy-sdk`](https://github.com/hermetic-modular/alchemy-sdk) already expose control-surface metadata (`Page`, `Pager`, `VirtualKnob`, `Button`, `ButtonBank`, `Jack`, `Settings`, `Manual`) through `hostlink::Host` / `alchemy::hostlink::RenderDescriptor()`.

You can produce `<target>-<tag>.descriptor.json` in either of two ways:

### Option A — Automated in Your Release CI (Recommended)

`alchemy::hostlink::RenderDescriptor()` is host-buildable against `alchemy-sdk/stubs` (`daisy_seed.h`, `daisy_core.h`, `stm32h7xx_hal.h`) without physical hardware. Add a host target (e.g. `make descriptor`) that writes `build/<target>.descriptor.json` and upload `<target>-<tag>.descriptor.json` alongside `<target>-<tag>.bin` in your GitHub Release workflow.

### Option B — One-Command Dump from Alchemy Lab Hardware

With your firmware flashed and connected via front-panel USB-C (and any open WebSerial browser tabs closed), run from your firmware repo root:

```bash
node lib/alchemy-sdk/tools/hostlink-cli/hostlink.mjs descriptor | jq . > <repo>.descriptor.json
```

Commit `<repo>.descriptor.json` before cutting your release tag, or attach it directly to your GitHub Release.

---

## 3. Example Automated `release-please.yml` Workflow

Below is a reference `.github/workflows/release-please.yml` pattern (modeled on [`awonak/paradox#6`](https://github.com/awonak/paradox/pull/6)) that automates semantic versioning and attaches `<target>-<tag>.bin`, `<target>-<tag>.descriptor.json`, and `SHA256SUMS.txt` to each GitHub Release:

```yaml
name: Release

on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      tag:
        description: 'Existing release tag to rebuild/backfill (e.g. v0.2.1)'
        required: false
        type: string

permissions:
  contents: write
  pull-requests: write

jobs:
  release-please:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    outputs:
      release_created: ${{ steps.rp.outputs.release_created }}
      tag_name: ${{ steps.rp.outputs.tag_name }}
    steps:
      - uses: googleapis/release-please-action@v4
        id: rp
        with:
          config-file: release-please-config.json
          manifest-file: .release-please-manifest.json

  build-release:
    needs: [release-please]
    if: >-
      (github.event_name == 'push' && needs.release-please.outputs.release_created == 'true') ||
      (github.event_name == 'workflow_dispatch' && inputs.tag != '')
    runs-on: ubuntu-latest
    env:
      TAG: ${{ inputs.tag || needs.release-please.outputs.tag_name }}
      TARGET: my-firmware
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ env.TAG }}
          submodules: recursive

      - name: Install ARM GCC toolchain
        uses: carlosperate/arm-none-eabi-gcc-action@v1
        with:
          release: '13.2.Rel1'

      - name: Build firmware & descriptor
        run: |
          make libdaisy -j4
          make -j4
          cp "build/${TARGET}.bin" "${TARGET}-${TAG}.bin"
          # If using a host descriptor target:
          if make -n descriptor >/dev/null 2>&1; then
            make descriptor
            cp "build/${TARGET}.descriptor.json" "${TARGET}-${TAG}.descriptor.json"
          elif [ -f "${TARGET}.descriptor.json" ]; then
            cp "${TARGET}.descriptor.json" "${TARGET}-${TAG}.descriptor.json"
          fi
          sha256sum ${TARGET}-${TAG}.* > SHA256SUMS.txt

      - name: Upload assets to GitHub Release
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: |
          gh release upload "${TAG}" ${TARGET}-${TAG}.* SHA256SUMS.txt --clobber
```

---

## 4. Submitting Your Pull Request to Alchemist Guild

1. **Fork and clone** `awonak/alchemist-guild`:
   ```bash
   git clone https://github.com/<your-username>/alchemist-guild.git
   cd alchemist-guild
   npm install
   ```
2. **Add your firmware submodule** under `firmwares/<your-username>/<your-repo>` and pin it to your latest published release tag:
   ```bash
   git checkout -b add/<your-username>-<your-repo>
   git submodule add https://github.com/<your-username>/<your-repo>.git firmwares/<your-username>/<your-repo>
   git -C firmwares/<your-username>/<your-repo> checkout v0.1.0
   git add .gitmodules firmwares/<your-username>/<your-repo>
   ```
3. **Run the compliance validator locally:**
   ```bash
   npm run validate-pr -- --target <your-username>/<your-repo>
   ```
4. **Commit, push, and open a Pull Request:**
   ```bash
   git commit -m "feat(firmware): add <your-username>/<your-repo> v0.1.0"
   git push -u origin add/<your-username>-<your-repo>
   ```

---

## 5. Automatic Updates After Admission

Once your firmware is admitted to Alchemist Guild:

- A scheduled daily workflow ([`check-updates.yml`](../.github/workflows/check-updates.yml)) checks all admitted repositories for new published (non-draft, non-prerelease) GitHub Releases.
- Whenever you publish a newer release tag with a valid `.bin` asset, Alchemist Guild automatically opens a bump PR updating your submodule pointer and runs full compliance checks before deploying to GitHub Pages.
- You can also open a manual PR at any time if you want an immediate version bump.

> **Maintainer Repository Setup Note:** In `awonak/alchemist-guild` **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests** so `check-updates.yml` can open automated bump PRs. (Optionally, adding a fine-grained PAT secret named `GUILD_BOT_TOKEN` with `Contents: Read & Write` and `Pull requests: Read & Write` allows automated bump PRs to trigger `validate-pr.yml` immediately on creation.)
