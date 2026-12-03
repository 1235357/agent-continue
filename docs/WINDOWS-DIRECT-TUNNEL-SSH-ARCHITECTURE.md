# Windows Device Control and Official Tunnel Architecture

## Scope and Status

Agent Continue separates prompt scheduling from optional Windows device tools.
This document describes the supported design and its acceptance criteria. It
does not certify a particular installed build, an institutional deployment, or
Chrome Web Store policy compliance. Linux and macOS remain deferred. A Linux
host is not automatically enrolled or reached through Windows in this release.

## Components and Trust Boundaries

| Component | Responsibility | What its evidence establishes |
| --- | --- | --- |
| ChatGPT or Your dot | Accept prompts; expose tools to conversations through the platform's authorization UI | A grant on one surface does not prove a grant on the other. |
| Manifest V3 extension | Bind a scheduler job to the selected conversation; present Setup and Devices; exchange local lifecycle commands | An extension permission or UI status is not Windows elevation or hosted tool execution. |
| Windows native messaging host | Observe and manage a separately installed runtime for an explicitly permitted extension origin | A registered manifest identifies an endpoint; a stale pointer can remain after an installation changes. |
| Official OpenAI tunnel client | Carry authorized tool requests and responses between the OpenAI service and the configured local MCP endpoint | A ready client does not prove a particular tool ran or a conversation can call it. |
| Local Windows MCP provider | Execute tools with the Windows identity and privileges of the runtime | An independent local readback proves the effect of the specific accepted operation. |

The [official tunnel client](https://github.com/openai/tunnel-client) documents
outbound HTTPS polling and responses through the OpenAI control plane. There is
no Agent Continue-operated relay. This is not peer-to-peer SSH from a browser
and it does not mean tool arguments and results stay on the Windows machine.
The local provider is based on [Desktop Commander MCP](https://github.com/wonderwhy-er/DesktopCommanderMCP).
Chrome [native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
starts an already registered local host and exchanges messages using stdio;
the browser permission alone does not install or register a native program.

## Installation, SSH Preflight, and Recovery

1. In Setup, choose current-account or administrator scope, review its risk,
   and copy the appropriate verified PowerShell or CMD bootstrap. For administrator
   setup, the verified Windows command uses explicit flags:
   `-Administrator -Apply -Consent accept-administrator-browser-installation -PromptForConnection -ExtensionId '<extensionId>'`.
   A verified npm package is a separate delivery route. Do not use an unpublished
   version URL as an installer source.
2. Run the command in a local terminal. Provide the official tunnel information
   and path to the local key file; do not paste the key into chat or the
   extension. The ordinary path uses the existing Windows account and can
   provision verified portable Node without changing the system PATH.
3. Administrator setup is a distinct opt-in path and requires native Windows
   elevation. Installation errors do not trigger automatic escalation,
   firewall changes, or an execution-policy bypass.
4. Once the Windows local MCP runtime (`DesktopCommanderMCP`) and OpenAI official
   tunnel client (`tunnel-client`) are connected, inspect the Windows host before
   attempting an enrolled research target:
   ```powershell
   node .\cli.mjs ssh-preflight --local-only
   node .\cli.mjs ssh-preflight --local-only --require-easyconnect --host 192.0.2.15
   ```
   Replace the documentation-only address with the exact authorized target.
   `--local-only` is Windows-only. It checks the system `ssh.exe`, the state
   of the Windows `ssh-agent` service, and the connected EasyConnect adapter.
   The optional target is a literal IPv4 address and checks the current local
   route table only. This mode does not load SSH configuration, query agent
   identities, resolve a hostname, or send a TCP probe. A running service
   does not establish that the intended identity is loaded or accepted; even
   with a matching route this report cannot verify SSH authentication or the
   peer host key. Use separately authorized tests for those stages.

   The legacy `ssh-preflight` invocation without `--local-only` may read
   `~/.ssh/config` and send bounded TCP probes. For an explicit VPN-only
   network test, use `--host` with `--require-easyconnect`; a mismatch or an
   unverified route suppresses TCP. This preflight does not enforce the
   egress of later SSH commands or replace an OS egress guard.
5. Browser-managed setup installs paused. After fresh consent and matching
   installation readback, the initiating Setup page may request one connection.
   Unknown or partially installed states require inspection of the original
   operation; do not delete, overwrite, rerun, or silently adopt a different
   binding. A user pause or revoke is not cleared on restart.
6. Grant tools in the selected ChatGPT or Dot conversation separately. By default,
   the scheduler keeps tool confirmations and browser handover manual; optional
   opt-in settings (`autoAllow`, `autoAuthorizeTakeover`) are disabled unless
   explicitly enabled in Settings and still pause on OAuth/login dialogs or
   CAPTCHA/2FA prompts.

The current-account and administrator installation receipts are not
interchangeable. The scheduler's manual Pause remains independent of device
Pause and Revoke. Review [data handling](../PRIVACY.md) before enabling access.

## Release Acceptance

For an exact candidate source and installation, record these observations
separately:

1. Verified extension and matching Windows artifacts, checksums, and source
   identity; clean installation and known refusal paths in isolation.
2. Ordinary ChatGPT before Dot: verify the actual effects of an authorized
   temporary-file operation, local shell operation and owned-process operation.
3. Verify Pause and Revoke against the same installation, and reopen the
   isolated browser. Confirm that saved running state may recover but a manual
   pause or revoked grant does not, and that unknown outcomes are not replayed.
4. Verify background sends and accounting separately: busy composer, pending
   approval, manual Send takeover, and resume after readiness. A local send
   count is not a delivery acknowledgement from the platform.
5. The tag workflow stages a GitHub Release draft, not a public release. A
   maintainer downloads the exact assets from the authenticated draft for
   acceptance. Use the extracted local installer in this phase; do not assume
   public release download URLs work before publication. The Git tag and its
   source archive may already be visible.
6. After live acceptance, recheck the draft tag and every asset digest
   against the tested set, then publish that same draft separately. If a
   draft is incomplete after an upload failure, reconcile the original
   draft before any retry; the workflow never replaces assets. Verify public
   download and submit only the matching Store ZIP. GitHub publication,
   Store submission, Store approval, and public Store listing are separate
   observations.

The acceptance verifier defaults to a dedicated audit. When the same local
audit contains unrelated traffic, pass `--audit-source shared` with the
existing `--audit-log` and acceptance arguments. Use a stable, private
snapshot if the live file changes during reading. Shared mode checks every
row's format and pairs only the exact requested call IDs. It does not infer
the conversation or destination from the audit, use ID prefixes, or excuse
missing, duplicate, or failed evidence for a selected call. The separate
call bindings, boot window, and control snapshots are still required.

See [runtime acceptance](RUNTIME-ACCEPTANCE.md) for dated receipts and
[Windows recovery](WINDOWS-RECOVERY-20261117.md) for the local preflight record.
