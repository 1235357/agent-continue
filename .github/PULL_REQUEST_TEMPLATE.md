## Summary

<!-- Describe what this PR changes and why. -->

## Type of Change

- [ ] Bug fix (non-breaking)
- [ ] Feature (non-breaking)
- [ ] Windows Bridge / One-Click / Tunnel supervisor update
- [ ] Documentation / UI polish
- [ ] Breaking change

## Verification Checklist

- [ ] `npm run check` passes locally (syntax, state machine, Chromium integration tests)
- [ ] `npm run test:bridge` passes locally (OAuth 2.1, MCP Streamable HTTP, One-Click Engine, Kill Switch)
- [ ] `npm run test:cws-pure` passes locally (zero `nativeMessaging`, zero CJK overflow in EN UI)
- [ ] `npm run test:support` passes locally (public documentation & privacy disclosure contracts)
- [ ] `python -m unittest discover -s tests` passes locally
- [ ] No secrets, personal paths, API keys, or private tunnel IDs were introduced
- [ ] UI changes visually verified at both desktop (`1280×820`) and narrow (`380×700`) viewports
