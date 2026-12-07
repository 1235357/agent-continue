# Agent Continue Windows Bridge (Standalone Product B)

Standalone, zero-browser-dependency Windows companion daemon that exposes the 18-tool current-user Windows + OpenSSH jump-host MCP server (`windows-full-mcp.mjs`) over **MCP `2025-11-25` Streamable HTTP** with **OAuth 2.1 + PKCE (`S256`)**, reboot-safe Windows Task Scheduler persistence, a native Windows System Tray Kill Switch, and tri-transport tunneling.

> **Why standalone?** Decoupling Windows OS control & tunnel persistence from the Chrome Web Store extension eliminates Chrome Web Store Single-Purpose / `nativeMessaging` rejection risk, removes browser-open dependency for reboot recovery, and lets **any independent personal ChatGPT Plus/Pro account (no OpenAI Platform Organization required!)** connect directly via ChatGPT Developer Mode.

## Quick Start (Windows — 1 Command)

```powershell
powershell -ExecutionPolicy Bypass -File .\bridge\Install-WindowsBridge.ps1 -Mode auto
```

- **Local Control Panel:** `http://127.0.0.1:39140/ui` (loopback-only; blocked from remote tunnel requests)
- **System Tray Icon:** Green (`Online`), Amber (`Paused / Kill Switch`), Red (`Offline`)
- **Operator PIN File:** `%LOCALAPPDATA%\AgentContinueBridge\operator-pin.txt`

## Tunnel Modes

1. **Tailscale Funnel (Recommended for Personal ChatGPT / Dot — Zero Domain Needed):**
   - Install Tailscale (`winget install Tailscale.Tailscale`) and sign in.
   - Run `Install-WindowsBridge.ps1 -Mode tailscale`.
   - Tailscale runs as a native Windows Service and persists `https://<your-pc>.ts.net/mcp` across reboots automatically.
2. **Cloudflare Tunnel (`cloudflared` Native Windows Service):**
   - Install `cloudflared` (`winget install Cloudflare.cloudflared`).
   - Named tunnel: `Install-WindowsBridge.ps1 -Mode cloudflare -CloudflareToken <token> -PublicUrl https://mcp.yourdomain.com`
   - Ephemeral quick test: `Install-WindowsBridge.ps1 -Mode cloudflare`
3. **OpenAI Official `tunnel-client` (`v0.0.22+`, Zero Public URL Enterprise Mode):**
   - `Install-WindowsBridge.ps1 -Mode openai -OpenAIProfile private-research`

## Connect Any Personal ChatGPT / Your Dot Account (No Organization Needed)

1. Open [ChatGPT](https://chatgpt.com) (Plus / Pro / Team / Enterprise) -> **Settings -> Security / Connectors -> Developer Mode (On)**.
2. Go to **Plugins / Connectors -> Add custom MCP server**:
   - **Name:** `Agent Continue Windows`
   - **Server URL:** `https://<your-tunnel-host>/mcp` (copy in 1 click from the System Tray or `/ui`)
   - **Authentication:** `OAuth`
3. When the consent window opens, paste your **Local Operator PIN** (copy in 1 click from the System Tray).
4. **Your Dot** automatically inherits your installed custom MCP plugin and gains access to all 18 Windows PowerShell, persistent process, filesystem, and OpenSSH Linux jump-host tools.

## Built-In Security Guardrails

- **OAuth 2.1 + PKCE (`S256`)** with RFC 9728 / RFC 8414 / RFC 7591 discovery and Operator PIN consent gate (tokens persist across reboots).
- **Physical Kill Switch:** 1-click **Pause Remote Access** in the Windows System Tray or `/ui` immediately blocks all remote `tools/call` invocations.
- **Sensitive Path Protection (On by Default):** Blocks filesystem reads/writes against `.ssh` private keys, browser `Login Data` / `Cookies`, `.aws/credentials`, and bridge secret files.
- **Optional Workspace Allowlist:** Pass `-WorkspaceOnly -Workspace "D:\MyProject"` to restrict file operations to approved folders.
- **Sanitized Local Audit Log:** Every tool execution is logged to `%LOCALAPPDATA%\AgentContinueBridge\audit.jsonl` with secrets redacted.
