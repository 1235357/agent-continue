# Installed Windows payload drift audit (read-only)

Date: 2026-11-28. Method: read-only inspection of the installed payload root
`%LOCALAPPDATA%\AgentContinue` and SHA-256 comparison against the repository
working tree. Nothing on the machine was written, executed, stopped, or
reinstalled to produce this receipt.

## Why this was checked

Task #37 (端到端验收必须走已安装 payload 而非手工 server.cjs) requires that
end-to-end acceptance run against the **installed** payload, with
`state\device-operations.jsonl` as the witness. Before any real-machine
acceptance can be scheduled, the installed payload has to be the artifact
under test. This audit answers that precondition. It is an observation, not
an acceptance result.

## What is on disk

Install root contents: `app\`, `native-host.json`, `native-launcher.exe`,
`payload-manifest.json`, `state\`. Directory timestamps are 2026-11-03; the
`payload-manifest.json` was last written 2026-11-03 23:18.

`payload-manifest.json` declares `format: agent-continue-payload`,
`version: 1`, provider `@wonderwhy-er/desktop-commander` **0.3.1**, and
**17** files. `native-host.json` registers
`com.agentcontinue.device_control` pointing at `native-launcher.exe` with a
single `chrome-extension://<extension-id>/` allowed origin.

`state\` contains `consent.json`, `device-operations.jsonl`, `home\`,
`temp\`, `work\`.

## Finding 1 — the installed manifest is 17 files; the current allowlist is 21

`RUNTIME_FILES` in [native/bootstrap/payload-layout.mjs:1](../../native/bootstrap/payload-layout.mjs)
is the exact 21-entry allowlist. Four of its members are **absent** from the
installed payload:

- `operation-receipts.mjs`
- `prepared-process.mjs`
- `research-handoff.mjs`
- `research-runner.mjs`

No installed file is outside `RUNTIME_FILES`. So the installed tree is a
strict subset: an older generation of the runtime, not a tampered or
extra-file one.

## Finding 2 — ten of the seventeen installed files do not match the source tree

Hashing the repository working tree against `payload-manifest.json`, matched
by file name:

| Result | Count |
|---|---|
| SHA-256 identical to source | 7 |
| SHA-256 differs from source | 10 |
| Present in install, absent from source | 0 |

The ten that differ are: `device-native-host.mjs`, `device-operations.mjs`,
`device-owner.mjs`, `device-server.mjs`, `host.mjs`, `lifecycle.mjs`,
`package-lock.json`, `package.json`, `process-observation.mjs`, `profile.mjs`.

The three files the R3.11 design is centred on make the gap concrete:

| File | freeze manifest | source tree | installed | frozen == source | source == installed |
|---|---|---|---|---|---|
| `lifecycle.mjs` | `2b13fe88…d5d359` | `2b13fe88…d5d359` | `b40c1aa6…8779e5` | yes | **no** |
| `process-observation.mjs` | `16364ddd…679b11` | `16364ddd…679b11` | `cc9dd4ab…40b648` | yes | **no** |
| `windows-process-query.cs` | `16c94547…f8b8f2` | `16c94547…f8b8f2` | `16c94547…f8b8f2` | yes | yes |

The frozen manifest and the working tree agree for all three (the freeze is
still byte-true, `files=20 drift=0`). The installed payload disagrees for the
two `.mjs` files. `windows-process-query.cs` is the only R3.11-relevant file
the machine actually has at the reviewed bytes.

## Finding 3 — the #37 witness is header-only

`state\device-operations.jsonl` is 58 bytes and contains exactly one line:

```
{"format":"agent-continue-device-operations","version":1}
```

The header exists and the format/version are as expected, but **no operation
records have ever been appended**. A run whose evidence is this file would
show a tool call happened with no record of it. This is consistent with the
Nov 3 install predating the audit-log requirement, and it means the witness
the acceptance plan depends on has never actually produced a record on this
machine.

## Finding 4 — consent state on this machine is inactive

`state\consent.json` reports, in fields and values:
`version: 1`, `provider: @wonderwhy-er/desktop-commander`,
`providerVersion: "0.3.1"`, `scope: "full-account"`,
`protectedInstallationVerified: false`, `activated: false`.

Both `activated` and `protectedInstallationVerified` are false at the time of
this inspection. Whatever was exercised earlier on this machine is not
reflected in the current consent state.

## Version coordinates, for the record

| Surface | Value |
|---|---|
| `manifest.json` (extension) | `3.5.0` |
| `BOOTSTRAP_VERSION` (`payload-layout.mjs:1`) | `0.3.0` |
| `PROVIDER.version` (`payload-layout.mjs:2`) | `0.3.1` |
| installed `payload-manifest.json` provider | `0.3.1` |
| installed `consent.json` providerVersion | `0.3.1` |

The provider pin agrees; the **runtime files do not**. Same provider version
over different shipped files is exactly the case the payload manifest digest
list exists to catch, and it is why task #32 (payload regeneration) cannot be
skipped.

## What this rules in and out

Ruled out: running the #37 end-to-end acceptance against the payload that is
installed right now. It is a Nov 3 tree, missing four runtime modules, with
ten files at the wrong digests and an audit log that has never recorded a
line. A pass on it would not be a pass on the reviewed code.

Ruled in: the sequencing the acceptance boundary already implies. Regenerate
and reinstall the payload (task #32, which also has to edit `RUNTIME_FILES`
to carry the new `.cs`), **then** observe `device-operations.jsonl` growing,
**then** run the acceptance steps. Any real-machine action — reinstall,
consent activation, or launching the bridge — is a separate step requiring
separate explicit authorization and was not performed here.

Stated plainly: this receipt supplies **input** to task #37, not a verdict on
it. The R3.11 implementation gate (#30–#33) remains closed and no READY
verdict is claimed by anything in this document.

## Follow-up: the installer has no upgrade path over an existing install

Finding: with the Nov 3 tree in place, re-running the installer cannot replace
it. Three independent read-only checks of the shipped code agree.

| Location | Behaviour |
|---|---|
| [native/bootstrap/install.ps1:1122](../../native/bootstrap/install.ps1) | `if ($Apply -and (Test-Path -LiteralPath $InstallDir)) { throw 'destination_exists' }`, with the comment above it stating the intent: "Retain partial installations for explicit verification, never overwrite them." |
| [native/bootstrap/install.ps1:574](../../native/bootstrap/install.ps1) | The `-InstallLocal` route has the same guard: `if (Test-Path -LiteralPath $InstallDir) { throw 'destination_exists' }`. |
| [native/bootstrap/bootstrap.mjs:263](../../native/bootstrap/bootstrap.mjs) | The Node side maps `EEXIST` to `fail('destination_exists')`, and every payload write at `:267` and `:272` uses `flag: 'wx'`, so nothing can be overwritten even in principle. |

`-Uninstall` is not an escape hatch. It is a **dry-run planner only**:
`Assert-UninstallResult` at [native/bootstrap/install.ps1:916](../../native/bootstrap/install.ps1)
rejects any result where `ok` is not `true` **or `dryRun` is not `true`**, and
the Node side can only ever produce that shape — `bin.mjs:181` returns
`{ ok: true, dryRun: true, plan }` from `buildUninstallPlan`, and no
`unlink`/`rmSync`/`rmdir` call exists anywhere in `native/bootstrap/bin.mjs`.
So uninstall can describe removal; it cannot perform it.

The one-click browser path does not update either. With an install already
present, [native/bootstrap/install.ps1:997](../../native/bootstrap/install.ps1)
routes to `Invoke-ExistingBrowserInstallation`, whose own comment at `:471`
says "never fetch or provision here"; it runs the read-only
`browser-install-status` command and returns. `mutationPerformed` is fixed
`$false` in its fallback shape at `:468`.

### Consequence

A machine that has ever been installed is **permanently pinned to that first
payload** as far as the supported tooling is concerned. Getting the current
runtime onto this machine requires manually deleting
`%LOCALAPPDATA%\AgentContinue` — an action no installer flag performs, and
one that is explicitly outside the authorization given so far.

This makes the gap a real product defect against 「一键授权，全自动安装、链接」:
a returning user gets a status readout, never an update. It is also the
proximate blocker for task #37, because the sequencing that receipt
recommends — regenerate, then reinstall — has no reinstall step that will
succeed while the old tree exists.

Note on scope: the frozen R3.11 design already declares this out of scope, not
an oversight. Its Non-goals section states "In-place upgrade of an existing
install" (line 1151), and §6 records "Upgrade from a `0.3.0` install is **not
verified**" and defers the in-place question to §8. So this receipt does not
contradict the freeze and is not a finding against it; it records that the
acceptance sequencing in #37 depends on a capability R3.11 deliberately does
not provide, which must be handled by an explicit fresh-install step or a
successor revision, not by hand on this machine. No change to `install.ps1`,
`bootstrap.mjs`, `bin.mjs` or the installed tree was made or is proposed here.

## Follow-up: the existing-install result never reaches the extension UI

The installer distinguishes four existing-install outcomes and tells the caller
what to do next. `existingResult()` at
[native/bootstrap/browser-wake-registration.mjs:314](../../native/bootstrap/browser-wake-registration.mjs)
sets `next = 'open-devices'` only for `existing-matched`, and
`next = 'review-existing-installation'` for every other status —
`existing-partial`, `existing-incompatible`, `existing-denied`,
`existing-unconfirmed` — with the discriminating detail carried in `status`
and `reason`.

That vocabulary exists only on the installer side. A repo-wide search for
`review-existing-installation`, `existing-unconfirmed`, `existing-incompatible`,
`existing-partial`, `existing-denied`, `mutationPerformed` and
`browser-install-status` matches `native/bootstrap/` (`install.ps1`,
`install-administrator.ps1`, `browser-wake-registration.mjs`, `bin.mjs`,
`packed.test.mjs`), `cli.mjs`, `tests/`, and prose in `docs/` — and nothing in
the extension's own 37 root-level `.js`/`.html` files. `cli.mjs` is not a
counterexample: it only lists `browser-install-status` in help text (`:77`) and
dispatches it to `bin.mjs` (`:169`); it is the npm `npx agent-continue`
executable, not a page.

The UI's own vocabulary collapses every one of those states to a generic line.
`unconfirmed` maps to a single string in `ADMINISTRATOR_SETUP_FEEDBACK`
([setup.js:281](../../setup.js)), selected purely by client state at
`:553` — `ADMINISTRATOR_SETUP_FEEDBACK[setupState?.state]`. Two further generic
renderings exist for the same state with different wording: `:552` shows
"Connection result unconfirmed; no retry." when the install receipt was already
verified, and `:574` shows "Request finished; unverified" in the tunnel-status
field. So the UI has three generic phrasings for `unconfirmed` and no field that
can carry `status`, `reason` or `next` at all.

The mechanism is why. The browser-managed path does not run the installer in
process; `prepare()` copies the command to the clipboard for the user to paste
([setup-client.js:152](../../setup-client.js)), and the UI then polls a
separate setup session over `WINDOWS_INSTALLATION_OBSERVE_V1`, accepting only
`state === 'installed'` with a valid receipt ([setup-client.js:112](../../setup-client.js)).
The installer's structured `status`/`reason`/`next` goes to the user's
terminal, not back to the page.

Consequence for 「一键授权，全自动安装、链接」: on a machine carrying a stale
or partial install, the one-click UI has no branch that can distinguish
"this install is incompatible" from "the result is simply unconfirmed", and no
branch that can act on `review-existing-installation`. A returning user sees
the generic unconfirmed line. Recorded as a design gap in the product surface.
It is **not** offered as the cause of the `activated=false` consent or the
header-only witness above — those are separate observations, and nothing here
was executed against the installed tree.
