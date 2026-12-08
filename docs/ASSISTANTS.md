# Multi-Assistant Connector Hub (`v4.7.0`)

Agent Continue (`v4.7.0`) keeps **OpenAI Official Managed Tunnel** as the zero-URL default for **ChatGPT / Your Dot**, while adding an opt-in **Public HTTPS MCP + OAuth 2.1 (`PKCE S256`) Hub** with **Standby Auto-Failover & Dual-Active Zero-Quota Backups** in the extension's full-tab setup flow ([`connect.html`](../connect.html)) and local Control Center (`/ui`) — featuring **`cloudflare-worker`** (permanent `https://<worker>.workers.dev/mcp` over Cloudflare Workers + WebSocket Hibernation Durable Objects) plus `cloudflare-quick` auto-failover and dual-active `tailscale-funnel` / `cloudflare-named` backups — so you can reliably connect **Google Gemini**, **Anthropic Claude**, and **DeepSeek / Kimi / GLM / MiniMax** CLI/API/agent clients to the exact same 26-tool current-user Windows + SSH + Computer Use MCP engine.

---

## Compatibility Matrix

| Assistant / Client | Transport & Auth | Where to Connect | Notes & Honest Scope |
| --- | --- | --- | --- |
| **ChatGPT / Your Dot** | OpenAI Official Managed Tunnel (`tunnel-client v0.0.22`) | `connect.html` → Step 2 (API Key) → Step 3 **ChatGPT / Dot** tab | Zero public URL needed. Background prompt scheduler + Auto-Allow (`chatgpt.com/*`) works out of the box. |
| **Google Gemini (Web App)** | Public HTTPS MCP (`/mcp`) + OAuth 2.1 DCR (`PKCE S256`) + Operator PIN | Gemini → **Connectors → + Custom → Connect to an MCP server** | Enable Public HTTPS MCP in Step 3 (`Gemini` tab), paste `https://.../mcp` into **MCP Server URL**, **leave Additional settings (Client ID / Client secret) blank**, click **Next**, and enter your **Operator PIN**. |
| **Anthropic Claude** | Public HTTPS MCP (`/mcp`) + OAuth 2.1 DCR (`PKCE S256`) + Operator PIN | Claude → **Settings → Connectors → Add custom connector** | Pre-allowlists `https://claude.ai/api/mcp/auth_callback`. Paste `https://.../mcp`, authorize via OAuth 2.1 DCR + your **Operator PIN**. |
| **DeepSeek · Kimi · GLM (Z.ai) · MiniMax** | Local loopback (`http://127.0.0.1:39140/mcp`) or Public HTTPS (`https://.../mcp`) + `Authorization: Bearer <token>` | CLI / API / Agent MCP hosts (`mcpServers` HTTP config) | **Honest disclosure:** Consumer web chats for DeepSeek, Kimi, GLM, and MiniMax do not uniformly expose custom remote MCP dialogs. Use their official CLIs, APIs, or compatible MCP agent hosts (Claude Code, OpenCode, Cursor, Cherry Studio, custom agent runtimes) with the **Bearer JSON snippet** revealed in memory via `connect.html`. |
| **External Agent Workstations / Linux Servers** | Local Windows Bridge + `ssh_exec` / `research_ssh` or `https://.../mcp` | `~/.ssh/config` + GitHub + Bearer MCP | Agents running locally or on remote hosts can invoke your Windows tools via Bearer MCP or reach your Linux/GPU nodes through `ssh_exec` without exposing SSH to the internet. |

> [!NOTE]
> **Browser Auto-Continue Scheduler Scope (Issue #12):** In `v4.7.0`, the Chrome extension's DOM auto-continue / Smart Auto-Allow content script continues to target `chatgpt.com/*` only (requiring zero new Chrome Web Store host permissions). Extending browser scheduler content scripts to `gemini.google.com`, `claude.ai`, and other web chats via runtime optional host permissions is tracked separately in [Issue #12](https://github.com/1235357/agent-continue/issues/12).

---

## Public HTTPS Providers Compared

Public exposure is **disabled by default** — fresh installs stay on loopback (`127.0.0.1:39140`) + OpenAI's official private tunnel until you explicitly turn Public HTTPS MCP on.

| Provider | URL Stability | Setup Requirements | Honest Tradeoff |
| --- | --- | --- | --- |
| **`cloudflare-worker`** *(Recommended Permanent URL)* | **Permanent** (`https://<worker>.workers.dev/mcp`, e.g. `1235357/agent-continue-relay`) | Your Cloudflare Worker URL + shared `RELAY_SECRET` (>= 32 chars) | Zero custom domain purchase required; Free-tier Cloudflare Workers + SQLite Durable Objects (`WebSocket` Hibernation API) stays pinned across reboots via outbound `wss://<worker>/relay/connect` with auto-reconnect. Forces `Host`/`X-Forwarded-*`/`X-Agent-Continue-Relay: 1` headers so `/ui`, `/api/*`, and `/ext/*` stay isolated (`403`). Free plan is subject to Cloudflare daily request/duration quotas. |
| **`cloudflare-quick`** *(Zero-Account Default)* | Ephemeral (`*.trycloudflare.com`) | Zero account, zero token; downloads SHA-256-verified `cloudflared v2026.12.0` automatically | **URL changes on every restart.** You must re-add the updated `https://.../mcp` URL in Gemini or Claude after a reboot or tunnel restart. |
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
