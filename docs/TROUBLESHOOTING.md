# Agent Continue `v5.9.0` Troubleshooting Matrix (`L1–L6`)

Use the built-in **6-Layer Diagnostic Strip** and **Run Bounded Self-Test (`POST /ext/self-test` / `POST /api/self-test`)** in [`connect.html`](../connect.html) or `http://127.0.0.1:39140/ui` to isolate which exact layer (`L1`–`L6`) failed **before** reinstalling anything.

> **Never wipe or blindly reinstall on a single-layer hiccup.** A reboot or port shift (`39140..39150`) only touches `L2`, `L3`, or `L4`; full reinstall is strictly the final fallback when all 11 loopback ports stay unreachable.

---

## Before retrying setup

- **Copy failed**: nothing was confirmed on the clipboard. Do not paste the previous clipboard contents. Check browser permissions and retry. **Download requested** means the browser received the request, not that a file was saved or installed.
- **Version unknown**: the running connector did not report its version. Do not substitute the extension version or the version listed in Releases. A startup registration is not proof of recovery after the next login.
- **Bridge Status Unverified**: the local connector responded, but its authenticated status was unavailable (for example, HTTP 503). Keep the existing pairing and check again. A temporary failure does not mean the key is missing or pairing expired.
- **Hosted call unverified** or **Client call unverified**: a ready transport is not a client receipt. Check the intended client and workspace separately. Do not treat local diagnostics, a different client, or a relay as proof of an OpenAI call.

## 1. 6-Layer Diagnostic & Repair Matrix

| Layer | Symptom | Read-Only Diagnostic Command | Single-Layer Repair |
| :--- | :--- | :--- | :--- |
| **`L1` Browser** | Extension shows `"Permission needed"` or optional Gemini/Claude tab will not schedule | Open `chrome://extensions` -> Details -> check Site Access (`chatgpt.com`, `127.0.0.1`, optional `gemini.google.com` / `claude.ai`) | Click **Grant Access** in Popup / `connect.html` (sync user gesture restores host permission; no bridge change needed). |
| **`L2` Device / Watchdog** | All `127.0.0.1:39140..39150` probes refuse connection after Windows reboot | `Get-ScheduledTask -TaskName "*AgentContinue*" \| Get-ScheduledTaskInfo` and `type "$env:LOCALAPPDATA\AgentContinueBridge\bridge-port.json"` | Run `"$env:LOCALAPPDATA\AgentContinueBridge\Launch-BridgeTray.ps1"` or `node bridge\windows-bridge-cli.mjs status` to wake the daemon cleanly without wiping tokens. |
| **`L2` Port Shift** | Port `39140` held by another app; CLI checks hang on `39140` | `Get-NetTCPConnection -LocalPort 39140..39150 -State Listen` | Read the active port from `bridge-port.json` (`127.0.0.1:39141..39150`); extension `discoverBridgeOrigin()` probes all 11 ports automatically. |
| **`L3` Tunnel / Relay** | `/readyz` returns `200`, `L2` green, but ChatGPT / Gemini / Claude reports tool host unreachable | `node bridge\windows-bridge-cli.mjs doctor` or `"$env:LOCALAPPDATA\AgentContinueBridge\bin\tunnel-client.exe" doctor --json` | Heal **L3 only**: run `Run Auto-Setup & Heal` in `/ui`, or verify `cloudflare-worker` / Named Tunnel health in Step 2 of `connect.html`. |
| **`L3` Proxy / Fake-IP (`198.18.0.0/15`)** | `trycloudflare.com` or `workers.dev` returns TLS reset, `429`, Cloudflare **`Error 1033`**, or local loopback routes through proxy | `ipconfig /all` + `route print 198.18*` + `Get-NetIPAddress -AddressFamily IPv4` | Exclude `127.0.0.1` (`NO_PROXY=127.0.0.1,localhost`) and `*.workers.dev` / `*.trycloudflare.com` from TUN Fake-IP virtual adapters, or prefer permanent **`cloudflare-worker`** / Named Tunnel / OpenAI Official Tunnel. |
| **`L3` Enterprise SSL VPN Split-Routing** | Corporate or campus SSL VPN overrides default gateway or intercepts loopback/outbound WSS | `Get-NetRoute -DestinationPrefix "0.0.0.0/0"` + check VPN split-tunnel exclusions | Keep SSH Jump (`ssh_exec` / `research_ssh`) routed over local Windows `ssh.exe`, ensure `127.0.0.1/32` remains loopback-local, and avoid forcing HTTPS MCP discovery through restrictive corporate MITM proxies. |
| **`L4` Pairing (`401` / `403`)** | `/readyz` returns `200 OK`, `/ext/status` returns `401` or `403`, or Operator PIN locked (`429`) | `node bridge\windows-bridge-cli.mjs status` (never prints secrets) | Click **Pair Browser** (`POST /ext/pair`) in `connect.html` Step 1. For `429` PIN lockout (10 bad tries), wait 10 minutes or reset via local loopback `/ui`. |
| **`L5` Tools (`26`) / `404` / `409` / `423`** | Client sees outdated tool list, `HTTP 404` unknown `Mcp-Session-Id`, `409`, or `423 BRIDGE_PAUSED` | Run **Bounded Self-Test** (`POST /ext/self-test`) verifying `echo`, `windows_status`, unauth `401`, invalid session `404`, and pause `423` | `423` -> unpause Tray / `/ui` Kill Switch; `404` -> start a **new conversation** / re-run `initialize`; stale tool list -> **restart MCP host -> Refresh plugin**. |
| **`L6` Revocation** | Emergency Revoke was triggered or audit check fails | `node bridge\windows-bridge-cli.mjs logs --category security` | Intentional fail-closed state: inspect `audit.jsonl`, re-pair browser, re-enter credentials/secrets intentionally, and unpause when safe. |

---

## 2. HTTP Status Code Cheat Sheet (`/mcp`, `/ext/*`, `/oauth/*`)

| Status | Endpoint Scope | Exact Meaning | Action |
| :---: | :--- | :--- | :--- |
| **`401`** | `/mcp`, `/ext/*` | Missing/expired OAuth Bearer, revoked token, or unpaired extension token | Re-authorize OAuth or click **Pair Browser** in `connect.html` (`L4`). |
| **`403`** | `/ui`, `/api/*`, `/ext/*` | Reverse-proxy headers (`X-Forwarded-*`, `Cf-Ray`, `Tailscale-User-*`) or untrusted Origin rejected | Access Operator UI strictly via `http://127.0.0.1:<port>/ui` on loopback (`L2/L4`). |
| **`404`** | `/mcp` | Non-empty `Mcp-Session-Id` expired (> 2h idle TTL / evicted) or unknown | Client must issue a fresh `initialize` + `notifications/initialized` handshake (`L5`). |
| **`409`** | OpenAI Tunnel `stdio` | Upstream client sent `tools/list` before MCP initialization handshake completed | Ensure `mcp.stdio_send_initialized_notification: true` (set automatically by `v5.9.0` setup). |
| **`423`** | `/mcp` (`BRIDGE_PAUSED`) | Physical Kill Switch active (`paused: true` or corrupt `bridge-policy.json`) | Unpause in System Tray or `/ui`; inspect `bridge-policy.json` JSON validity (`L6`). |
| **`429`** | `/oauth/token`, `/oauth/register`, Cloudflare edge | 10 failed Operator PIN attempts (10m lockout), OAuth DCR per-minute burst limit, or Free-tier Workers quota | Wait out lockout / switch to backup tunnel (`cloudflare-quick` auto-failover or `tailscale-funnel`). |
| **`1033`** | Cloudflare Quick / Named Tunnel | Edge cannot reach local `cloudflared` connector | Check `cloudflared` process in `bridge\windows-bridge-cli.mjs logs` and verify `198.18.0.0/15` proxy bypass (`L3`). |

---

## 3. Reading Logs Safely (Offline & Online)

```powershell
# Preferred read-only CLI inspection (redacts secrets automatically)
node "$env:LOCALAPPDATA\AgentContinueBridge\app\bridge\windows-bridge-cli.mjs" logs --limit 80

# Or inspect Windows boot / installer logs directly
Get-Content "$HOME\ac.log" -Tail 40 -ErrorAction SilentlyContinue
Get-Content "$env:LOCALAPPDATA\AgentContinueBridge\daemon.log" -Tail 60 -ErrorAction SilentlyContinue
Get-Content "$env:LOCALAPPDATA\AgentContinueBridge\tray.log" -Tail 40 -ErrorAction SilentlyContinue
```

Review every line before sharing publicly — remove hostnames, local directories, or timestamps if needed. Never share `operator-pin.txt`, `worker-relay-secret.txt`, `cloudflared-token.txt`, or `secrets/`.
