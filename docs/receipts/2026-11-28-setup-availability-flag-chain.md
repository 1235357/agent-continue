# Setup availability flag: the full chain, traced

Date: 2026-11-28. Task #29 (align the setup availability flag with v3.5.x acceptance).
Read-only analysis of shipped source; nothing here changes behaviour and nothing here
is a release claim.

## What the flag is

The Windows panel in the extension picks one of two availability strings from a single
boolean (`setup.js:475` → `hasWindowsReleaseEntry()`, `setup.js:459-461`):

- true → 「本版本包含经过校验的 Windows 安装命令。」
- false → 「Windows 仅有源码候选版本；尚无已发布安装器。」

`hasWindowsReleaseEntry()` is exactly
`validSetupEntryMetadata(SETUP_ENTRY_RELEASE, chrome.runtime.getManifest().version)`.

## Every input the boolean depends on

1. `SETUP_ENTRY_RELEASE` (`setup-entry-release.js:3`) is `null` in a source checkout.
   It becomes a frozen descriptor only at packaging: `scripts/package.py:337-338`
   writes `export const SETUP_ENTRY_RELEASE = Object.freeze({...})`.
   A source checkout therefore can never show the verified string — by design.
2. The descriptor is not trusted as written. `package.py:320-336` re-derives it by
   running `scripts/prepare-npm-payload.mjs --setup-entry-json` against the resolved
   combined release dir and receipt, then rejects the package unless:
   - the key set is exactly `{format, version, releaseTag, entryUrl, entrySha256, sumsSha256}`,
   - `format === 'agent-continue-windows-setup-entry'` and `version === 1`,
   - `releaseTag === v<package version>`,
   - `entryUrl === <SOURCE_REPOSITORY>/releases/download/v<version>/install.ps1`,
   - both `entrySha256` and `sumsSha256` match `[a-f0-9]{64}`,
   - and the subprocess exited 0 with no stderr and ≤4096 bytes of stdout.
   Any failure raises `PackageError("The combined Windows setup entry could not be verified.")`.
3. `validSetupEntryMetadata` (`setup-entry.js:10-18`) re-checks the same shape at
   runtime against the **installed manifest version**, and additionally requires
   `releaseTag === 'v' + <installed manifest version>` and the same URL derived from
   that same version.

Consequence worth stating plainly: the flag is true only when the installed
`manifest.json` version equals the release tag the descriptor was projected for. It
cannot be true for a stale descriptor under a bumped manifest, and cannot be true for
a bumped manifest with no published release of that number. There is no path in which
the verified string appears without a packaging-time-verified closure.

## The residual gap this task is actually about

The failure mode is silent, not unsafe. When the flag is false the user sees
「仅有源码候选版本」 with no reason, and the two browser shells get an empty command:
`buildWindowsSetupCommand` returns `''` at `setup-entry.js:105` when the metadata fails
validation, and `windowsGuidedCommand` (`setup.js:608-618`) only falls back to a
plain-text command for the non-browser shells (`plan.entry.cmd` / `plan.entry.local`,
`setup.js:616-617`) — never for `browserPowerShell` / `browserCmd`. So a version bump
without a matching published release, or a deleted release asset, reads to the user as
"this platform has no installer", which is a different claim from the truth ("this
build is not the one that was published").

Two facts to check before any v3.5.x acceptance can cite the verified-install string:

- `manifest.json` currently reads version `3.5.0`. Any 3.5.1 build therefore shows the
  source-candidate string until a `v3.5.1` GitHub release carrying `install.ps1` and a
  sums file exists **before** packaging, because `package.py` derives the tag from the
  package version and fails the build otherwise.
- The only existing positive evidence is
  [the v3.5.0 one-click integrity receipt](2026-11-28-v3.5.0-one-click-integrity.md)
  item 3, which ran `validSetupEntryMetadata(descriptor, '3.5.0')` to `true` under Node
  against the shipped manifest. That was a Node run against the packaged descriptor,
  not an observation of the rendered string inside a real installed Chrome build.

So the outstanding part of task #29 is narrow and is a real-machine observation, not a
code change: install the packaged 3.5.x ZIP in Chrome and read
`#availability` for the Windows target, confirming the verified string appears — then
confirm that a deliberately mismatched manifest version produces the source-candidate
string rather than the verified one. Both require real-machine authorization; neither
has been done, and neither is claimed here.

## Related

`pin()` (`setup-entry.js:6`) is shape-only by design — it checks the 64-hex form, not
that the digest corresponds to any particular artifact. The binding between a pin and a
real artifact is the packaging-time verification in `package.py` plus
`-ExpectedSumsSha256` at download (`setup-entry.js:90`) and `VerifyEntry`
(`setup-entry.js:57-65`); the runtime boolean is not the place where integrity is
established and should not be described as if it were.
