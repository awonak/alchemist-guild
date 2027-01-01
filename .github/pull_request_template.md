## Firmware Submission / Version Bump

- **Firmware Repository:** `https://github.com/<user>/<repo>`
- **Submodule Path:** `firmwares/<user>/<repo>`
- **Pinned Release Tag:** `vX.Y.Z`

### Compliance Checklist

- [ ] Added as a Git submodule at `firmwares/<user>/<repo>` using an HTTPS GitHub URL (`https://github.com/<user>/<repo>.git`).
- [ ] Submodule commit SHA is checked out at an exact published (non-draft, non-prerelease) GitHub Release tag.
- [ ] Upstream repository includes an OSI-approved open-source `LICENSE`.
- [ ] Upstream repository has an automated GitHub Actions release workflow under `.github/workflows/` (e.g., `release-please`).
- [ ] The pinned GitHub Release attaches a valid Alchemy Lab V2 `.bin` image (`APP_TYPE=BOOT_SRAM` or `APP_TYPE=BOOT_QSPI`).
- [ ] A valid Alchemy SDK HostLink `*.descriptor.json` (`dv: 1`) is attached to the GitHub Release (or committed at the repository root).
- [ ] Verified locally with `npm run validate-pr -- --target <user>/<repo>`.
