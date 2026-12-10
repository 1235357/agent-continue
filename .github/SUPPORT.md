# Agent Continue Support

**Developer: Zhentong Ye**

**Email: [zhentongye2028@u.northwestern.edu](mailto:zhentongye2028@u.northwestern.edu)**

[Project repository](https://github.com/Spartina-Technology/agent-continue) | [Report a bug](https://github.com/Spartina-Technology/agent-continue/issues/new/choose) | [Author's LinkedIn](https://www.linkedin.com/in/tony-zhentong-ye/)

Agent Continue is a free, MIT-licensed personal project. The university email address does not imply university endorsement or technical support.

This guide covers `v5.9.0` developer support and **schema 7** diagnostics across the Chrome/Edge/Firefox scheduler and optional local Windows Bridge. GitHub releases may ship ahead of Chrome Web Store review; this guide does not establish store approval or the version installed in your browser. Pure `--cws-pure` builds exclude `nativeMessaging` and keep `host_permissions` limited to `https://chatgpt.com/*` (optional local loopback `127.0.0.1:39140..39150` and Gemini/Claude hosts require explicit user consent).

## Report a Problem

Check [existing issues](https://github.com/Spartina-Technology/agent-continue/issues) first. For a new report, include:

1. The installed extension version (`v5.9.0`), browser version, and operating system.
2. The failing diagnostic layer (`L1 Browser` .. `L6 Revocation` from `connect.html`) and whether the target is ChatGPT / Your dot, Google Gemini, Anthropic Claude, Windows Bridge / Tray, or not applicable.
3. Reproduction steps using synthetic prompts, relevant settings, and expected versus actual behavior.
4. An optional, reviewed diagnostic JSON file exported manually from the extension (or redacted output from `node bridge/windows-bridge-cli.mjs logs`).

**GitHub issues and attachments are public.** Review and sanitize every field and attachment before posting. Do not include credentials, cookies, private prompts, conversation URLs, private chat screenshots, or documents. Do not attach configuration backups. Logs can reveal activity patterns even with relative timings; anonymity is not guaranteed.

## Diagnostic Export in `v5.9.0` (Schema 7)

Open **Developer & support** through the support link in Settings or Activity to view the developer contacts and installed extension version. The page defaults to English and offers Simplified Chinese. Browser and operating-system details are entered manually in the bug form, not auto-detected or added through fingerprinting. Choose **Not applicable / extension interface** for an interface, settings, or import problem.

The Activity export and the support page share **schema 7**. Reports include `extensionVersion`, allowlisted event/diagnostic categories, bounded `deliveryDiagnostics` timings (`preSubmitTransportBackoffs`, `timing-probe`), and up to 200 entries. Stored free-text messages and unknown fields are omitted. Logs remain timestamped locally, but exports default to relative milliseconds without exact timestamps or the export time. Only the support page offers **Include exact timestamps**, off by default; selecting it includes absolute Unix-millisecond event timestamps and the export time. The popup and full-console Activity export have no exact-timestamp option. See [Troubleshooting Matrix](../docs/TROUBLESHOOTING.md) for `L1–L6` symptom diagnostics.

Exporting diagnostics does not upload a file, create an issue, or contact the developer. Use the controls available in your installed version and review the complete JSON file before sharing it. See the [privacy policy](https://github.com/Spartina-Technology/agent-continue/blob/main/PRIVACY.md#diagnostic-log-export) for export fields and privacy limits.

## Suggestions

For general suggestions, select **Suggestion** on the [new issue page](https://github.com/Spartina-Technology/agent-continue/issues/new/choose), or use the developer email. The suggestion form does not require a conversation target or logs. Contacting support does not grant access to your browser, accounts, conversations, or computer.
