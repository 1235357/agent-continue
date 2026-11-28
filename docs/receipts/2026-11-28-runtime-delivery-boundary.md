# Runtime delivery boundary — read-only inspection, 2026-11-28

Purpose: establish, from on-machine bytes only, how far the 「一键授权，全自动安装、链接」
goal has actually been delivered, and which claims are not yet supported. This
receipt records a boundary, not a success.

Method: read-only inspection of the installed runtime state on the Windows
development machine plus the repository's own source. No install, no config
write, no process was started or stopped, no ChatGPT/Dot page was driven. All
secrets (API keys, tunnel ids, extension ids, absolute paths containing the
user name, log tokens) were redacted before transcription and are not
reproduced here.

## 1. What is on the machine

| Item | Observed value | Source |
|---|---|---|
| Native host registration | `com.agentcontinue.device_control`, `type: stdio`, exactly one `allowed_origins` entry | `LOCALAPPDATA\AgentContinue\native-host.json` |
| Consent record | `provider: @wonderwhy-er/desktop-commander`, `providerVersion: 0.3.1`, `scope: full-account`, **`activated: false`**, **`protectedInstallationVerified: false`** | `LOCALAPPDATA\AgentContinue\state\consent.json` |
| Operations journal | 58 bytes = the header line `{format: agent-continue-device-operations, version: 1}` and **no operation records** | `LOCALAPPDATA\AgentContinue\state\device-operations.jsonl` |
| Directory timestamps | every file under `LOCALAPPDATA\AgentContinue` dated **Nov 3**; no v3.5.0-era write | filesystem mtime |
| `tunnel-client.exe` | **running** (one instance) | process list |
| Tunnel health file | present, ~10 h old | `health.url_file` in the tunnel config |
| Tunnel config | `control_plane.base_url = https://api.openai.com`, tunnel id and API key both present | `%APPDATA%\tunnel-client\private-research.yaml` (values redacted) |
| Tunnel MCP target | a single stdio command: `node.exe <a Desktop path containing non-ASCII characters>\private-mcp\server.cjs` | same config |
| Tunnel activity | last log line ~60 s before inspection; repeated `dispatcher forwarded command to MCP server` | `~\.local\state\tunnel-client\logs\*.log`, tokens redacted |

## 2. What the repository actually implements

- The operations journal is `device-operations.jsonl`, opened and appended by
  `openDeviceOperations` (`native/desktop-commander/device-operations.mjs:241`)
  and read back by `deviceOperationRecoverySettled`
  (`native/desktop-commander/device-operations.mjs:209`).
- A journal containing only the header is treated as **setup-absent / setup
  receipt state**, not as evidence of activity
  (`native/desktop-commander/device-operations.mjs:60`, header constant at
  line 7).
- There is **no `tool-audit.jsonl` producer anywhere in the repository.** The
  string occurs in exactly one file, the prose case study
  `docs/TUNNEL-BRINGUP-CASE-STUDY.md`. Any acceptance argument that cites
  `tool-audit.jsonl` as the witness is citing a document, not the product.
- A tunnel-profile writer **does** exist, in PowerShell rather than JS:
  `New-AdministratorHostedDocument`
  (`scripts/Stage-WindowsAdministratorBundle.ps1:470`) returns the config as an
  ordered map — `config_version`, `control_plane{base_url,tunnel_id,api_key}`,
  `health{listen_addr,url_file}`, `admin_ui{open_browser}`,
  `log{level,format,file,http_raw_unsafe}`, and
  `mcp{commands[{channel,command}],stdio_failure_policy:'exit'}` — which
  `Assert-AdministratorHostedVault` (`:487`) then pins byte-for-byte into a
  sealed `<bundle>.secrets/tunnel.yaml` beside `runtime.key` and
  `binding.json`. `:3704` repoints `mcp.commands[0].command` at a bundled
  `node.exe` plus a runner. The JS setup path
  (`native/bootstrap/device-setup.mjs`, `native/desktop-commander/setup-cli.mjs`)
  writes the native-host binding and receipts only; it is not the tunnel-config
  writer. So the one-click gap is not a missing writer — it is that the writer
  lives behind the administrator-bundle stager and nothing in the extension
  flow drives it.

## 3. Consequences that follow directly

1. **The live tunnel is not the packaged product.** The running
   `tunnel-client` is configured to forward every MCP call to a hand-placed
   `server.cjs` on the Desktop, not to the `AgentContinue` installed payload.
   This is structural, not inferred. Comparing key sets only — no values were
   transcribed — the on-machine config differs from
   `New-AdministratorHostedDocument` in exactly two places:
   `mcp.stdio_failure_policy` is **absent** (the stager always emits `'exit'`),
   and `mcp.stdio_send_initialized_notification` is **present** (the stager
   never emits it). `log.http_raw_unsafe` is likewise absent. A profile that
   the stager wrote cannot look like this, so the live config was hand-authored.
   Real traffic therefore proves OpenAI's official tunnel path works; it does
   **not** prove that anything `install.ps1` installs is what served that
   traffic.
2. **The one-click consent gate has never been crossed on this machine.**
   `activated: false` and `protectedInstallationVerified: false` mean the
   extension-side consent/protected-installation step has never completed
   against this state directory.
3. **No tool call has ever been journaled through our own bridge.** The
   journal holds a header and nothing else. So the third verification layer
   (a matched `started`/`succeeded` pair for one `callId`) has never been
   satisfied — and cannot be satisfied by pointing at the Desktop server.
4. **The on-machine state predates v3.5.0.** Conclusions drawn from
   `LOCALAPPDATA\AgentContinue` describe an older payload than the release
   whose integrity was verified in
   `docs/receipts/2026-11-28-v3.5.0-one-click-integrity.md`.

## 4. Isolated bridge probe, run after this inspection

`node native/desktop-commander/runtime-acceptance.mjs` was then executed. The
harness is self-declared read-only: one temp owner fixture, the real native
host, one status frame, no registry write, no install, no tunnel start, and it
removes its own scratch directory.

Observed: `RESULT pass=12 fail=0`, exit 0, scratch removed. Notable lines:
`host_status_reply` returned `{paused: true, connection: disconnected}` for the
staged default intent; `PASS owner_mac_recomputed` over
`domain=device-request-v1,device-response-v1`; `PASS host_handshake` with one
frame and an id/action echo; refusals verified for `wrong_origin`,
`extra_argument` and `oversized_frame` (each exit 1,
`device_bridge_unavailable`, empty stdout) with `channel_unchanged_after_refusals`
and `binding_unchanged_after_refusals`; `PASS owner_clean_exit code=0`;
`PASS channel_removed_on_close`; `PASS no_transient_files_left`.
`host_copy_sha256=3507dab4a657110ad81c238414f5a9d6cd301ced8907c88a5bc526dbdfefe0b2`.

This is the strongest end-to-end evidence available without touching the live
tunnel: the bridge, its IPC owner, and the challenge/request/reply MACs work
against the real native host in isolation. The harness's own header states what
it does **not** prove — Chrome registration, a live tunnel, MCP tool
authorization, chat authorization — and that limitation is accepted here
verbatim.

## 5. Boundary

Proven by this receipt: the official tunnel transport is live and forwarding
commands, the native-host manifest is well-formed, and our journal/consent
files have the exact shapes the implementation expects.

Not proven, and not to be claimed: that the released installer produces a
working provider; that the extension's one-click consent path works end to
end; that a Dot or ChatGPT tool call traverses the **installed** bridge; that
a paused process tree is terminated correctly; that SSH to the research
servers works through the product rather than through a manually configured
shell.

Required to close the goal, in order: bring up a tunnel whose MCP command is
the installed payload — using a profile produced by
`New-AdministratorHostedDocument` and pinned by `Assert-AdministratorHostedVault`
into a sealed `<bundle>.secrets/tunnel.yaml`, not a hand-authored yaml; complete
the extension consent step so `activated`
becomes true and `protectedInstallationVerified` is recorded; issue one real
tool call and produce a matched `started`/`succeeded` pair for a single
`callId` in `device-operations.jsonl`; then repeat for the SSH-to-research-
server path. Each needs a separate explicit real-machine authorization, and
the acceptance witness must be `device-operations.jsonl`, not the case study.

## 6. Why 「一键授权，全自动」 stalls — traced to the guard, not a missing link

The chain from the browser button to a sealed tunnel profile is complete, and
every link was read rather than assumed:

1. The extension hands over a single command
   (`setup-entry.js:23`, `setup-client.js:14`):
   `.\install.ps1 -Administrator -Apply -Consent accept-administrator-browser-installation -PromptForConnection -ExtensionId …`.
2. `install.ps1:1015` forwards to the payload's `install-administrator.ps1`
   and re-passes `-PromptForConnection` (`:1023`).
3. `install-administrator.ps1:314-321` obtains the two connection inputs via
   `Read-Host` — the tunnel id, and the **path** to a runtime-key file (never
   the key itself).
4. The stager's `New-AdministratorHostedDocument`
   (`Stage-WindowsAdministratorBundle.ps1:470`) then produces the profile and
   `Assert-AdministratorHostedVault` (`:487`) pins it into a sealed
   `<bundle>.secrets/` vault.

So nothing is missing. What stops the flow from being one click is a deliberate
fail-closed guard, in two halves:

- `install.ps1:548` — `if ($PromptForConnection -and ($TunnelId -or
  $RuntimeKeyFile)) { throw 'invalid_manager_arguments' }`. The browser-managed
  path is **forbidden** from supplying the tunnel id or the key file. The values
  must come from a human at a console.
- `install-administrator.ps1:315` — the prompt only runs when
  `$Host.Name -eq 'ConsoleHost'` and `[Console]::IsInputRedirected` is false, so
  a detached or redirected spawn simply `throw 'stop'`.

This is a security property, not a defect: it is what prevents the extension
from silently wiring an arbitrary tunnel into the machine, and it is the same
separation the installer itself states — Windows elevation and ChatGPT tool
authorization are separate confirmations (`:316-318`). Any move toward 「全自动」
has to preserve the part that matters, namely that a **person** authorizes the
tunnel binding; shortening the ceremony is legitimate, letting the extension
supply `TunnelId`/`RuntimeKeyFile` is not.

The irreducible human input is therefore two values that only OpenAI's control
plane can mint: a tunnel id and its API key. A one-click design can pre-stage
everything else and reduce this to a single confirm-once pairing step; it cannot
remove the authorization itself.

## 7. The stager's own pause fixtures, run on this machine

Because §6 relocates the gap to a missing call rather than a broken writer, the
writer's health had to be checked rather than assumed. Ran the isolated fixture
subset of the administrator stager's regression suite:

```
powershell.exe -NoLogo -NoProfile -NonInteractive \
  -File ./tests/windows-administrator-bundle-tests.ps1 -BrowserPauseFixturesOnly
```

Observed: exit code `0`, five `PASS` lines, zero failure or throw lines. The
five assertions cover preflight sharing, refusal of untrusted identity / paths /
enrollment / ACLs / bytes before launch, honest cancellation acknowledgements
(never claiming a Pause was committed), stale-target reconciliation launching
only the fixed fence command, and the native interactive-token anchors.

Scope limit, stated so it is not over-read: `-BrowserPauseFixturesOnly` returns
at `tests/windows-administrator-bundle-tests.ps1:263`, before the temp-directory
and child-process work that begins at `:268`. This run therefore exercises
pure in-memory fixtures over the stager's parsed AST — it does **not** run the
full 1,564-line suite and does **not** prove the stager can install or start
anything. No install, registry write, tunnel start or process stop occurred.

What it does support: the administrator path that produces the sealed tunnel
profile is under active regression coverage and is green on this machine for
its pause semantics. The blocker to a working one-click flow is still the
unreached call in §6, not a defective stager.

## 8. Two corrections to this receipt, forced by reading the writer itself

§2 and §6 were written from a function-signature read of the stager. Reading
the actual renderer contradicts them in ways that matter, so they are corrected
here rather than silently edited.

### 8.1 The canonical profile writer is in JS, not "in PowerShell rather than JS"

`native/desktop-commander/profile.mjs:67` `profileDocument()` is the canonical
renderer and emits the same key set attributed to the stager in §2 —
`config_version`, `control_plane{base_url,tunnel_id,api_key:'file:'+key}`,
`health{listen_addr,url_file}`, `admin_ui{open_browser}`,
`log{level,format,file,http_raw_unsafe:false}`, and
`mcp{commands[{channel,command}],stdio_failure_policy:'exit'}`
(`native/desktop-commander/profile.mjs:69-74`). `writeTunnelProfile`
(`:143`) writes it plus a `binding.json` receipt to `tunnel.yaml`
(`:139-141`), create-only via `flag:'wx'`, mode `0o600`, and refuses to touch an
existing entry (`binding_exists`, `:148`). It returns
`{configured:true, activated:false, authenticationVerified:false}` (`:164`) —
configuring never implies authority.

So §2's "a tunnel-profile writer **does** exist, in PowerShell rather than JS"
is wrong in its second half: there are **two** writers, and the JS one is the
one the ordinary flow reaches. `native/desktop-commander/setup-cli.mjs:41-46`
(`configure`) and `native/bootstrap/device-setup.mjs:569-572` (`setup`) both
call `writeTunnelProfile`; the stager's `New-AdministratorHostedDocument` is the
elevated administrator variant. `createSealedWindowsProfileDocument`
(`native/desktop-commander/profile.mjs:80-93`) is the shared renderer for the
sealed-bundle case, pinning the command to bundled `runtime\node.exe` plus
`app\host.mjs`.

This strengthens §3 consequence 1 rather than weakening it: **two independent
writers** both emit `stdio_failure_policy:'exit'` and `http_raw_unsafe:false`,
and **neither** ever emits `stdio_send_initialized_notification` — the string
appears nowhere in tracked source. A profile matching the live
`private-research.yaml` cannot come from either product path, so the hand-authoring
conclusion no longer rests on the stager alone.

### 8.2 The `TunnelId`/`RuntimeKeyFile` ban is scoped to the browser, not to scripting

§6 reads as though nothing may supply the tunnel binding non-interactively. The
bytes say otherwise, and the distinction is the single most useful fact in this
receipt for the 「一键授权，全自动」 question:

- The ban applies to **browser-driven paths only** — `install.ps1:548`
  (`-Administrator`) and `install.ps1:551-553` (`-InstallLocal -BrowserManaged`).
- `install.ps1:1104-1105` exempts `-InstallLocal`: under
  `-ManagerOnly -Apply` the pair is permitted when `-InstallLocal` is present.
- The ordinary non-browser `setup` path **requires** both —
  `install.ps1:1249` `if (-not $SetupRequest -or -not $TunnelId -or -not
  $RuntimeKeyFile) { throw 'install_argument_missing' }` — and forwards them to
  `Invoke-Bootstrap @('setup', …, '--tunnel-id', $TunnelId, '--runtime-key-file',
  $RuntimeKeyFile)` at `:1253-1254`. `install.ps1:21-22` is the contrasting `-ManagerOnly` form: it takes no pair and
  is annotated "prepared, not connected". The synopsis's connected forms are
  `install.ps1:23-24` (the `setup` path, with the pair) and `install.ps1:11-12`
  (`-InstallLocal -Consent accept-install -SetupRequest … -TunnelId …
  -RuntimeKeyFile …`, with neither `-BrowserManaged` nor `-PromptForConnection`).

The invariant is therefore narrower, and should be stated exactly so: **the
browser extension cannot mint the tunnel binding.** A person at a console, or a
script the person runs, may. Full automation is consequently not blocked by a
missing capability: `install.ps1 -ExtensionId <32> -Apply -Consent
accept-install -SetupRequest … -TunnelId … -RuntimeKeyFile …` dispatches
`Invoke-Bootstrap @('setup', …)` (`install.ps1:1253-1254`), which `bin.mjs:244`
maps to the `setup` verb and `bin.mjs:290` routes to `setupDevice`, and
`device-setup.mjs:569-572` calls `profile.writeTunnelProfile` — all without a
console prompt. What the design deliberately refuses is letting the extension
supply those two values.

That reachability is conditional, and the conditions matter because they decide
*which* install dir gets a profile. Every gate is create-only:
`install.ps1:1122` `if ($Apply -and (Test-Path -LiteralPath $InstallDir)) { throw
'destination_exists' }`, `device-setup.mjs:528-529` surfacing `preflight`'s
`destination_exists` (`:365`), and `profile.mjs:148` failing `binding_exists` if
either `tunnel.yaml` or `binding.json` is already present before both files are
written `{flag:'wx',mode:0o600}` at `:161-163`. So the scripted path configures
a **fresh** `-InstallDir`, never the existing `%LOCALAPPDATA%\AgentContinue`
state that §1 records as already carrying a hand-authored profile; and it is
still subject to `verifyTunnelExecutable`'s `release === 'v0.0.19'` pin and
`verifyUpstream()` (`profile.mjs:120-129`, `:156`).

Two consequences follow, and neither is a claim of working end-to-end:

1. Reducing ceremony without weakening the security property means moving the
   two values **out of the browser and into a human-held artifact** (a file the
   person obtains from OpenAI's control plane and hands to the installer once),
   not into the extension. That is already the shape the code expects —
   `runtimeKeyFile` is a path, never a key (`profile.mjs:112-118` validates the
   reference and deliberately never reads it).
2. Whatever is later claimed about automation must still be witnessed by
   `device-operations.jsonl` for the **installed** payload. §8.2 proves a
   scripted path exists in source; it proves nothing about whether it produces a
   working provider, and §5's four steps and their separate real-machine
   authorizations are unchanged by this section.
