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

## 3. Consequences that follow directly

1. **The live tunnel is not the packaged product.** The running
   `tunnel-client` is configured to forward every MCP call to a hand-placed
   `server.cjs` on the Desktop, not to the `AgentContinue` installed payload.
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

## 4. Boundary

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
the installed payload; complete the extension consent step so `activated`
becomes true and `protectedInstallationVerified` is recorded; issue one real
tool call and produce a matched `started`/`succeeded` pair for a single
`callId` in `device-operations.jsonl`; then repeat for the SSH-to-research-
server path. Each needs a separate explicit real-machine authorization, and
the acceptance witness must be `device-operations.jsonl`, not the case study.
