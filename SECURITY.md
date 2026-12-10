# Security Policy

## Supported Versions

| Component | Version | Security Support |
| --- | --- | --- |
| Chrome Web Store Pure Extension (`--cws-pure`) | `5.9.x` / `5.8.x` | Supported |
| Standalone Windows Companion Bridge (`bridge/`) | `5.9.x` / `5.8.x` | Supported |
| GitHub Full Extension & Native Bootstrap | `5.9.x` | Supported |
| Legacy Scheduler-Only Reference | `2.2.1` | Historical reference only |

## Security Model & Guardrails

1. **Decoupled Dual-Product Boundary**:
   - **Product A (Chrome Web Store Pure)** requests zero `nativeMessaging`, zero GitHub host permissions, and enforces a pure `'self'` Content Security Policy.
   - **Product B (Windows Companion Bridge)** runs strictly outside the browser as a local daemon with explicit user consent and OS-level isolation.
2. **Lethal Trifecta Protections (`bridge/mcp-security.mjs` & `bridge/oauth-server.mjs`)**:
   - **OAuth 2.1 + PKCE (`S256`)** with RFC 9728 / 8414 / 7591 metadata discovery and local **Operator PIN** consent gate.
   - **Loopback-Only Operator Control Plane**: `/ui` and `/api/*` reject any request carrying reverse-proxy headers (`X-Forwarded-For`, `CF-Connecting-IP`, `Forwarded`, `X-Tailscale-User`, etc.) or missing the local `X-Bridge-Local-Token`.
   - **Sensitive Path Protection (On by Default)**: Blocks reads/writes against SSH private keys, browser credential databases (`Login Data`, `Cookies`), cloud credential files, and bridge secret files.
   - **Physical Kill Switch**: One-click pause from the Windows System Tray or `/ui` immediately blocks every remote `tools/call`.
   - **SHA-256 Verified Binaries**: Official `openai/tunnel-client` binaries downloaded by the One-Click Engine are verified against upstream `SHA256SUMS.txt` before extraction.
3. **Not a Sandbox**:
   - Once authorized, the Windows Bridge / OpenAI Official Tunnel executes with the privileges of the configured Windows account. Review [`PRIVACY.md`](PRIVACY.md) before granting remote tool access.

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

Please report suspected vulnerabilities privately by emailing **zhentongye2028@u.northwestern.edu** with:
- Affected component and version (`extensionVersion`, bridge version, OS, browser)
- Minimal reproduction steps using synthetic prompts/files (never attach real API keys, cookies, `operator-pin.txt`, or private documents)
- Expected vs. actual security boundary behavior

We aim to acknowledge reports within 48 hours and coordinate a verified fix before public disclosure.
