# Multi-Assistant Connector & Browser Scheduler Hub (`v5.9.0`)

Agent Continue (`v5.9.0`) keeps **OpenAI Official Managed Tunnel** as the zero-URL default for **ChatGPT / Your Dot** while requiring **Node.js >= 22** on Windows Bridge and combining:
1. An opt-in **Public HTTPS MCP + OAuth 2.1 (`PKCE S256`) Hub** with **`cloudflare-worker`** as the recommended Step 2 permanent onboarding default (plus **Standby Auto-Failover** with 120s recovery cooldown and dual-active backups in `connect.html` & `/ui`).
2. **Runtime Optional-Host Browser Scheduler & Hardened Consent Adapters (`v5.9.0`)** in the extension for existing **Google Gemini** (`https://gemini.google.com/app/...`, paired Deny+Allow controls inside `<remy-confirmation-card*>` & `.gem-banner-container`) and **Anthropic Claude** (`https://claude.ai/chat/...`) alongside `https://chatgpt.com/*` — while keeping install-time `host_permissions` strictly `["https://chatgpt.com/*"]` and Dot takeover delegation strictly isolated to `chatgpt.com/dots/*`.

---

## Compatibility Matrix

| Assistant / Client | Transport & Auth | Where to Connect | Notes & Honest Scope |
| --- | --- | --- | --- |
| **ChatGPT / Your Dot** | OpenAI Official Managed Tunnel (`tunnel-client v0.0.22`) | `connect.html` → Step 2 (API Key) → Step 3 **ChatGPT / Dot** tab | Zero public URL needed. Background prompt scheduler + Auto-Allow (`chatgpt.com/*`) works out of the box; Dot takeover delegation stays strictly scoped to `/dots/`. |
| **Google Gemini (Web App)** | Public HTTPS MCP (`/mcp`) + OAuth 2.1 DCR (`PKCE S256`) + Operator PIN, **plus** opt-in browser scheduler (`https://gemini.google.com/*`) | Gemini → **Connectors → + Custom → Connect to an MCP server** & Popup / Connect Hub **Grant Gemini access** | Enable Public HTTPS MCP in Step 3 (`Gemini` tab), paste `https://.../mcp` with Client ID/Secret blank, click **Next**, enter **Operator PIN**; click **Grant Gemini access** to schedule open `/app/<id>` chats and auto-allow `<remy-confirmation-card-v2>` MCP tool confirmations (pauses on Account Linking / OAuth). |
| **Anthropic Claude** | Public HTTPS MCP (`/mcp`) + OAuth 2.1 DCR (`PKCE S256`) + Operator PIN, **plus** opt-in browser scheduler (`https://claude.ai/*`) | Claude → **Settings → Connectors → Add custom connector** & Popup / Connect Hub **Grant Claude access** | Pre-allowlists `https://claude.ai/api/mcp/auth_callback`. Click **Grant Claude access** to schedule open `/chat/<id>` conversations and auto-allow routine tool confirmations (`Allow for this chat` / `Allow once` / `Always allow`; pauses on OAuth / SSO). |
| **DeepSeek · Kimi · GLM (Z.ai) · MiniMax** | Local loopback (`http://127.0.0.1:39140/mcp` .. `39150/mcp`) or Public HTTPS (`https://.../mcp`) + `Authorization: Bearer <token>` | CLI / API / Agent MCP hosts (`mcpServers` HTTP config) | **Honest disclosure:** Consumer web chats for DeepSeek, Kimi, GLM, and MiniMax do not uniformly expose custom remote MCP dialogs or verified custom MCP DOM hooks in this release. Use their official CLIs, APIs, or compatible MCP agent hosts with the **Bearer JSON snippet** revealed in memory via `connect.html`. |
| **External Agent Workstations / Linux Servers** | Local Windows Bridge + `ssh_exec` / `research_ssh` or `https://.../mcp` | `~/.ssh/config` + GitHub + Bearer MCP | Agents running locally or on remote hosts can invoke your Windows tools via Bearer MCP or reach your Linux/GPU nodes through `ssh_exec` without exposing SSH to the internet. |

> [!NOTE]
> **Runtime Optional-Host Scheduler Scope (`v5.9.0`):** Install-time `host_permissions` remains strictly `["https://chatgpt.com/*"]` across all builds (`manifest.json`, `--windows-release`, `--windows-preview`, `--firefox`, `--cws-pure`). `https://gemini.google.com/*`, `https://claude.ai/*`, and loopback `http://127.0.0.1:39140/*`..`39150/*` live strictly in `optional_host_permissions`, granted only upon explicit user click and enforced fail-closed across scheduler probing, tab discovery, and content-script registration (`ac-optional-sites`). Windows Bridge requires **Node.js >= 22**.

---

## Public HTTPS Providers Compared

Public exposure is **disabled by default** — fresh installs stay on loopback (`127.0.0.1:39140`) + OpenAI's official private tunnel until you explicitly turn Public HTTPS MCP on.

| Provider | URL Stability | Setup Requirements | Honest Tradeoff |
| --- | --- | --- | --- |
| **`cloudflare-worker`** *(Recommended Permanent URL)* | **Permanent** (`https://<worker>.workers.dev/mcp`, e.g. `Spartina-Technology/agent-continue-relay`) | Your Cloudflare Worker URL + shared `RELAY_SECRET` (>= 32 chars) | Zero custom domain purchase required; Free-tier Cloudflare Workers + SQLite Durable Objects (`WebSocket` Hibernation API) stays pinned across reboots via outbound `wss://<worker>/relay/connect` with auto-reconnect. Forces `Host`/`X-Forwarded-*`/`X-Agent-Continue-Relay: 1` headers so `/ui`, `/api/*`, and `/ext/*` stay isolated (`403`). Free plan is subject to Cloudflare daily request/duration quotas. |
| **`cloudflare-quick`** *(Ephemeral Backup — Changes on Reboot)* | Ephemeral (`*.trycloudflare.com`) | Zero account, zero token; downloads SHA-256-verified `cloudflared v2026.12.0` automatically | **URL changes on every restart.** Use as automatic failover or quick testing; prefer **`cloudflare-worker`** for permanent Gemini/Claude connectors. |
| **`cloudflare-named`** | **Permanent** custom HTTPS domain | Cloudflare Tunnel token + DNS hostname (e.g. `mcp.yourdomain.com`) | Token is saved to `%LOCALAPPDATA%\AgentContinueBridge\cloudflared-token.txt` with current-user ACL (`0o600` + `icacls`) and passed via `TUNNEL_TOKEN` env only (never CLI argv). Never saved in extension storage. |
| **`tailscale-funnel`** | **Permanent** `https://<node>.ts.net` | Tailscale installed & signed in | Native Tailscale daemon TLS ingress with zero Cloudflare quotas. Disabling or revoking runs `tailscale funnel --https=443 off` (with reset fallback) so Funnel does not stay exposed. |

### Standby Auto-Failover & Why Vercel Is Not Used

- **Standby Auto-Failover (`backupProvider: "cloudflare-quick"`):** When `cloudflare-worker` hits a Cloudflare Free quota/rate limit (`HTTP 429`) or `>= 3` consecutive disconnects (or `cloudflare-named` crash-loops), the bridge automatically spins up an ephemeral `trycloudflare.com` tunnel (`state: "running"`, `activeFailover: true`) and stands it back down cleanly once the primary recovers.
- **Dual-Active Zero-Quota Permanent Backups (`tailscale-funnel` / `cloudflare-named`):** Run a zero-Workers-quota permanent HTTPS backup alongside `cloudflare-worker`. `resolvePublicOrigin(req)` validates incoming `Host` / `X-Forwarded-Host` against active primary & backup origins (while rejecting forged hosts) so OAuth 2.1 metadata (`issuer`, `resource`) works on whichever active endpoint receives the request.
- **Why Vercel Is Not Used as a Relay Tunnel:** Vercel Serverless Functions enforce strict execution-duration timeouts and route incoming HTTP requests statelessly across ephemeral isolates rather than pinning a persistent inbound outbound-reverse WebSocket bridge (`bridge <-> edge`) with Stateful Hibernation — making Vercel unsuitable for stateful Streamable HTTP MCP sessions and long-running SSE/PowerShell/SSH calls. Zero-quota `tailscale-funnel`, `cloudflare-named`, and built-in `cloudflare-quick` auto-failover bypass Cloudflare Workers request/DO duration limits cleanly.

---

## Custom OAuth Redirect Allowlist (`allowed-redirect-hosts.json`)

By default, `POST /oauth/register` only accepts:
- Loopback HTTP (`http://127.0.0.1`, `http://localhost`, `http://[::1]`)
- HTTPS redirects for **ChatGPT** (`chatgpt.com`, `chat.openai.com`, `*.openai.com`, `*.chatgpt.com`), **Google Gemini** (`gemini.google.com`, `vertexaisearch.cloud.google.com`, `oauth-redirect.googleusercontent.com`, `oauth-redirect-sandbox.googleusercontent.com`, `oauth-redirect-test.googleusercontent.com`), and **Anthropic Claude** (`claude.ai`, `claude.com`, `*.anthropic.com`, `*.claude.ai`, `*.claude.com`).

Wildcard domains for third-party web chats are intentionally **not** enabled globally. If an enterprise gateway or self-hosted MCP host needs OAuth DCR with its own redirect hostname, add it locally to:

```text
%LOCALAPPDATA%\AgentContinueBridge\allowed-redirect-hosts.json
```

Example:

```json
[
  "mcp-gateway.internal.example.com"
]
```

Rejected redirect registration attempts record a sanitized `oauth_redirect` audit entry.

---

## Security & Privacy Guardrails

- **Strict Control-Plane Isolation:** Any request carrying proxy headers (`Cf-Connecting-Ip`, `Cf-Ray`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded`, `X-Real-Ip`, `True-Client-Ip`, `Tailscale-User-Login`, `X-Agent-Continue-Relay`) or a non-loopback `Host` header receives **HTTP `403`** on `/ui`, `/api/*`, and `/ext/*` (including preflight `OPTIONS`). `bridge/worker-relay-client.mjs` also strips incoming local tokens and forces proxy/`Host`/`X-Agent-Continue-Relay: 1` headers on every forwarded request, and the Cloudflare Worker edge rejects non-allowlisted paths with `403` before waking the Durable Object. Only `/mcp`, `/oauth/*`, `/.well-known/*`, `/healthz`, and `/readyz` are reachable over a public tunnel.
- **RFC 9207 `iss` + OAuth 2.1 `PKCE S256`:** Metadata advertises `authorization_response_iss_parameter_supported: true` and `client_secret_basic` + `client_secret_post`; token lookup tables use null-prototype maps with `Object.hasOwn` checks; invalid Operator PIN submissions lock out (`429`) after 10 failures in 10 minutes.
- **Memory-Only Secret Reveal:** `POST /ext/reveal-secrets` returns `Cache-Control: no-store`, logs an audit entry, and keeps Operator PIN, `RELAY_SECRET`, and Bearer snippets solely in extension memory (never written to `chrome.storage`).
- **Protected Bridge Artifacts:** `worker-relay-secret.txt`, `cloudflared-token.txt`, `local-control-token.txt`, `extension-tokens.json`, `extension-pairing.json`, and `secrets/` are blocked from MCP file/shell reads by `bridge/mcp-security.mjs`, and `RELAY_SECRET` / `AC_RELAY_SECRET` / `CLOUDFLARED_TOKEN` are stripped from spawned child shells.
- **Fail-Closed Revoke:** Clicking **Revoke All Access** (or calling `/ext/revoke` / `/api/revoke-all`) revokes all extension/OAuth tokens, rotates the static Bearer token, pauses remote tool calls, disables the public HTTPS endpoint, and deletes both `cloudflared-token.txt` and `worker-relay-secret.txt`.
