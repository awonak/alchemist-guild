# Alchemist Guild

Open-source community firmware catalog, control-surface explorer, and WebDFU flasher for **Hermetic Modular's [Alchemy Lab](https://hermeticmodular.com/modules/alchemy-lab)** — hosted on GitHub Pages at **[`awonak.github.io/alchemist-guild`](https://awonak.github.io/alchemist-guild/)**.

## Overview

- **Pinned Git Submodule Registry:** Community firmwares live under `firmwares/<github-user>/<repo>` pinned to published GitHub Release tags.
- **Native HostLink Metadata:** Control surfaces, knob ranges, buttons, and jack definitions are rendered directly from each firmware's **Alchemy SDK HostLink `*.descriptor.json`** (`dv: 1`) paired with GitHub repository metadata — zero proprietary manifest files required.
- **Same-Origin WebDFU Flashing:** Verified release `.bin` images are SHA-256 and ARM Cortex-M7 vector-table checked during the GitHub Pages build and bundled same-origin for browser WebDFU flashing to QSPI (`0x90040000`), alongside one-click HostLink WebSerial Reboot-to-DFU.
- **Automated Release Bumps:** Daily GitHub Actions open bump PRs whenever an admitted repository cuts a new valid release.

## Local Development

Requires **Node.js 22+**.

```bash
npm install

# Fetch verified binaries & descriptors into public/firmwares/ and src/generated/catalog.json
npm run fetch-catalog

# Start local Astro dev server
npm run dev

# Run compliance & parser unit tests
npm test

# Validate all configured firmware submodules
npm run validate-pr -- --all
```

## Contributing a Firmware

See **[`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)** for requirements, HostLink `*.descriptor.json` generation, an example `release-please` workflow, and step-by-step PR instructions.

## License

MIT — see [`LICENSE`](LICENSE). Individual community firmwares are licensed by their respective authors.
