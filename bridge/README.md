<div align="center">

# Agent Continue Windows Bridge (Product B)

**Zero-Browser-Dependency · OpenAI Official Tunnel Default (`v0.0.22`) · 26-Tool Windows + SSH + Computer Use MCP · OS-Level Reboot Watchdog**

[![MCP 2025-11-25](https://img.shields.io/badge/MCP-2025--11--25_Streamable_HTTP-06b6d4?style=flat-square)](https://modelcontextprotocol.io/)
[![OAuth 2.1 PKCE](https://img.shields.io/badge/Auth-OAuth_2.1_+_PKCE_S256-10b981?style=flat-square)](#connect-any-personal-chatgpt--your-dot-account)
[![OpenAI Tunnel](https://img.shields.io/badge/Default-OpenAI_Official_Tunnel_v0.0.22-0f766e?style=flat-square)](#literal-one-click-setup--auto-heal)

</div>

Standalone Windows companion daemon that supervises your **OpenAI Official Tunnel (`tunnel-client v0.0.22`)** and exposes the full **26-tool current-user Windows + OpenSSH jump-host + consent-gated Desktop Computer Use MCP engine** (`windows-full-mcp.mjs`) with OS-level Windows Task Scheduler persistence, crash/network auto-healing, integrated official `doctor`, a System Tray Kill Switch, live `bridge-policy.json` scope controls, and optional direct OAuth 2.1 Streamable HTTP tunneling.

> [!TIP]
> **Why standalone?** Decoupling Windows OS control & tunnel persistence from the Chrome Web Store extension eliminates Chrome Web Store `nativeMessaging` rejection risk, keeps your tunnel alive across reboots **even before Chrome is opened**, and unifies environment checking, official binary installation, 26-tool MCP setup, and `tunnel-client doctor` into **one single click**.

---

## Literal One-Click Setup & Auto-Heal

On **any brand-new Windows 10/11 PC** (zero Git, zero Node.js preinstall required), paste one command into Windows PowerShell:

```powershell
irm https://github.com/1235357/agent-continue/releases/latest/download/install-bridge.ps1 | iex
```

Or download **`agent-continue-windows-bridge.zip`** from [GitHub Releases](https://github.com/1235357/agent-continue/releases/latest), extract it, and double-click **`Install-AgentContinue-Bridge.cmd`** (from a local git clone, run `powershell -ExecutionPolicy Bypass -File .\bridge\Install-WindowsBridge.ps1`).

This single command automatically:
1. **Environment Check** — verifies Node.js (`>= 20`, prefers zero-UAC portable Node.js LTS ZIP into `%LOCALAPPDATA%\AgentContinueBridge\node`, falling back to `winget` if needed), PowerShell, and OpenSSH (`ssh.exe`).
2. **Official Binary Auto-Install** — downloads & **SHA-256 verifies** official `openai/tunnel-client v0.0.22` into `%LOCALAPPDATA%\AgentContinueBridge\bin\tunnel-client.exe`.
3. **Extension Pairing (`/ext/*`) & Auto Tunnel Setup** — supports origin-allowlisted browser extension pairing (`connect.html`, single-use 30-minute pair codes) and automatic OpenAI Tunnel creation when an Admin API Key (`sk-admin-...`) is supplied.
4. **26-Tool MCP Profile Upgrade** — configures your `%APPDATA%\tunnel-client\<profile>.yaml` with `windows-full-mcp.mjs` and `mcp.stdio_send_initialized_notification: true` (auto-backing up prior profiles to `.yaml.bak`).
5. **OS-Level Persistent Watchdog & Live Policy Gate** — registers **`AgentContinue Bridge Daemon`** in Windows Task Scheduler (`AtLogOn` + `AtStartup` when elevated + infinite `RestartOnFailure`), installs the System Tray Kill Switch, and shares `bridge-policy.json` (`paused` + `computerUseEnabled`) live between Streamable HTTP and `tunnel-client` stdio.
6. **Integrated Official Doctor & Auto-Heal** — runs `tunnel-client doctor --json`, verifies the 26-tool MCP stdio handshake, and starts/heals the live tunnel.

Open the extension's **Connect this computer** full-tab flow (or `http://127.0.0.1:39140/ui`) anytime — just paste your **OpenAI API Key** and click one button!

---

## Tunnel Modes

| Mode | Command | Best For |
| --- | --- | --- |
| **OpenAI Official (Default)** | `.\bridge\Install-WindowsBridge.ps1` *(or `-Mode openai`)* | Zero public URL, official OpenAI `tunnel-client v0.0.22` supervised by OS watchdog. |
| **Tailscale Funnel** | `.\bridge\Install-WindowsBridge.ps1 -Mode tailscale` | **Any personal ChatGPT Plus/Pro account (zero Organization, zero domain)** over native Tailscale Windows Service (`https://<pc>.ts.net/mcp`). |
| **Cloudflare Tunnel** | `.\bridge\Install-WindowsBridge.ps1 -Mode cloudflare` | Named custom domain (`-CloudflareToken` + `-PublicUrl`) or zero-account Quick Tunnel. |

---

## Connect Any Personal ChatGPT / Your Dot Account

When using Tailscale Funnel or Cloudflare Tunnel (zero OpenAI Organization required):

1. Open [ChatGPT](https://chatgpt.com) → **Settings → Security / Connectors → Developer Mode (On)**.
2. Open **Plugins / Connectors → Add custom MCP server**:
   - **Name:** `Agent Continue Windows`
   - **Server URL:** `https://<your-tunnel-host>/mcp` (1-click copy from System Tray or `/ui`)
   - **Authentication:** `OAuth`
3. When the consent window opens, paste your **Local Operator PIN** (from `%LOCALAPPDATA%\AgentContinueBridge\operator-pin.txt` or System Tray).
4. **Your Dot** automatically inherits your connector with all 18 Windows PowerShell, persistent process, filesystem, and OpenSSH Linux jump-host tools.

---

## Built-In Security Guardrails

- **OAuth 2.1 + PKCE (`S256`)** with RFC 9728 / 8414 / 7591 discovery and Operator PIN consent gate (tokens persist across reboots).
- **Loopback-Only Operator Control Plane**: `/ui` and `/api/*` reject any proxied request or missing local CSRF token.
- **Physical Kill Switch**: 1-click **Pause Remote Access** in the System Tray or `/ui` immediately blocks all remote `tools/call` invocations.
- **Sensitive Path Protection (On by Default)**: Blocks reads/writes against `.ssh` private keys, browser `Login Data`/`Cookies`, `.aws/credentials`, and bridge secrets (`-WorkspaceOnly -Workspace "D:\MyProject"` optional).
- **Sanitized Audit Log**: Every call is recorded to `%LOCALAPPDATA%\AgentContinueBridge\audit.jsonl` with secrets redacted.
