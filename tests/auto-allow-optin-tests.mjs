import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_CONFIG, readConfig, inferPromptLanguage, resolvedTakeoverPrompt, DEFAULT_TAKEOVER_REPLY_EN, DEFAULT_TAKEOVER_REPLY_ZH } from '../config.js';
import { pageAction } from '../adapter.js';
import { setLanguage } from '../i18n.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const playwright = process.env.PLAYWRIGHT_MODULE_PATH
  ? await import(pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE_PATH)).href)
  : await import('playwright');

test('opt-in autonomy defaults stay false and validate strict bounds', () => {
  assert.equal(DEFAULT_CONFIG.autoAllow, false);
  assert.equal(DEFAULT_CONFIG.autoAuthorizeTakeover, false);
  assert.equal(DEFAULT_CONFIG.takeoverReply, '');
  const parsed = readConfig({ prompt: 'SYNTHETIC', autoAllow: true, autoAuthorizeTakeover: true, takeoverReply: 'Custom ok' });
  assert.equal(parsed.autoAllow, true);
  assert.equal(parsed.autoAuthorizeTakeover, true);
  assert.equal(parsed.takeoverReply, 'Custom ok');
  assert.equal(resolvedTakeoverPrompt({ takeoverReply: '  ' }, 'en'), DEFAULT_TAKEOVER_REPLY_EN);
  assert.equal(resolvedTakeoverPrompt({ takeoverReply: '' }, 'zh_CN'), DEFAULT_TAKEOVER_REPLY_ZH);
  assert.equal(resolvedTakeoverPrompt({ takeoverReply: '' }, 'en', '继续推进 Zebra PR #42'), DEFAULT_TAKEOVER_REPLY_ZH);
  assert.equal(resolvedTakeoverPrompt({ takeoverReply: '' }, 'zh_CN', 'Continue pushing Zebra PR #42 cleanly'), DEFAULT_TAKEOVER_REPLY_EN);
  assert.equal(resolvedTakeoverPrompt({ takeoverReply: '' }, 'zh_CN', '/goal'), DEFAULT_TAKEOVER_REPLY_ZH);
  assert.equal(inferPromptLanguage('请继续推进', 'en'), 'zh_CN');
  assert.equal(inferPromptLanguage('Continue end to end verification', 'zh_CN'), 'en');
  assert.equal(resolvedTakeoverPrompt({ takeoverReply: 'User delegate' }, 'en'), 'User delegate');
  for (const prompt of [DEFAULT_TAKEOVER_REPLY_ZH, DEFAULT_TAKEOVER_REPLY_EN]) {
    assert.ok(prompt.includes('/elephant-goldfish'), 'default takeover prompt must invoke /elephant-goldfish');
    assert.doesNotMatch(prompt, /only if|stop and report|仅当必须|才明确停下|take over manually/i);
  }
  assert.ok(DEFAULT_TAKEOVER_REPLY_ZH.includes('两步验证') && DEFAULT_TAKEOVER_REPLY_EN.includes('2FA'));
  assert.ok(DEFAULT_TAKEOVER_REPLY_ZH.includes('协作邀请') && DEFAULT_TAKEOVER_REPLY_EN.includes('collaborator'));
  for (const badBool of ['true', 1, null, {}]) {
    if (badBool === null) continue;
    assert.throws(() => readConfig({ prompt: 'SYNTHETIC', autoAllow: badBool }));
    assert.throws(() => readConfig({ prompt: 'SYNTHETIC', autoAuthorizeTakeover: badBool }));
  }
  assert.throws(() => readConfig({ prompt: 'SYNTHETIC', takeoverReply: 'x'.repeat(4001) }));
  assert.throws(() => readConfig({ prompt: 'SYNTHETIC', takeoverReply: 'bad\u0000text' }));
});

test('content.js uses passive scroll/wheel deferral, requestIdleCallback, and zero legacy auto-click channels', () => {
  const src = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  assert.match(src, /addEventListener\('scroll',.*passive:\s*true/);
  assert.match(src, /addEventListener\('wheel',.*passive:\s*true/);
  assert.match(src, /requestIdleCallback/);
  assert.ok(src.includes('ROUTINE_APPROVAL_OBSERVED'));
  assert.ok(src.includes('TAKEOVER_PROMPT_OBSERVED'));
  assert.equal(src.includes('AUTO_ALLOW_CLICK'), false);
  assert.equal(src.includes('APPROVAL_PROMPT_OBSERVED'), false);
});

test('adapter handles opt-in routine allow, OAuth pause, Dot handover/takeover, and CAPTCHA pause safely', async () => {
  const browser = await playwright.chromium.launch({
    headless: true,
    executablePath: process.env.TEST_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  const baseHtml = `<!doctype html><html><body>
<main id="conversation">
  <article class="message-row self" data-message-id="acct~dot~Msg~u1"><div class="message-body">Run task</div></article>
  <article class="message-row" data-message-id="acct~dot~Msg~a1"><div class="message-body">Working...</div></article>
</main>
<div data-composer-root><div data-composer-body><div data-composer-input>
  <div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div>
</div><button type="button" aria-label="Send">Send</button></div></div>
</body></html>`;
  const url = 'https://chatgpt.com/dots/home';
  const baseArgs = {
    mode: 'send', expectedUrl: url, targetIdentity: 'acct~dot', prompt: 'Continue',
    sendMethod: 'button', runId: 'run-optin-1', runDeadline: Date.now() + 12000, stopMarkers: [],
  };
  try {
    // 1. Routine approval card with autoAllow: true
    {
      const ctx = await browser.newContext();
      await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: baseHtml }));
      const page = await ctx.newPage();
      await page.goto(url);
      await page.evaluate(() => {
        window.__clicks = [];
        const art = document.querySelector('article.message-row:not(.self)');
        const p = document.createElement('p');
        p.textContent = 'Allow ChatGPT to run local tool read_file?';
        const allow = document.createElement('button'); allow.textContent = 'Always allow';
        const deny = document.createElement('button'); deny.textContent = 'Deny';
        allow.addEventListener('click', () => window.__clicks.push('allow'));
        deny.addEventListener('click', () => window.__clicks.push('deny'));
        art.append(p, allow, deny);
      });
      const r1 = await page.evaluate(pageAction, { ...baseArgs, autoAllow: true });
      assert.equal(r1.status, 'busy');
      assert.equal(r1.diagnosticCode, 'auto-allowed-prompt');
      assert.deepEqual(await page.evaluate(() => window.__clicks), ['allow']);
      const r2 = await page.evaluate(pageAction, { ...baseArgs, autoAllow: true });
      assert.equal(r2.diagnosticCode, 'agent-busy', 'cooldown observation is not a second automatic approval');
      assert.deepEqual(await page.evaluate(() => window.__clicks), ['allow'], '4s debounce prevents duplicate click');
      await page.evaluate(() => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        const text = document.createElement('p');
        text.textContent = 'Allow ChatGPT to sign this agreement. An electronic signature is legally binding.';
        const allow = document.createElement('button'); allow.textContent = 'Allow once';
        const deny = document.createElement('button'); deny.textContent = 'Deny';
        allow.addEventListener('click', () => window.__clicks.push('signature'));
        dialog.append(text, allow, deny);
        document.body.append(dialog);
      });
      const signature = await page.evaluate(pageAction, { ...baseArgs, autoAllow: true, autoAuthorizeTakeover: true });
      assert.equal(signature.diagnosticCode, 'approval-required');
      assert.deepEqual(await page.evaluate(() => window.__clicks), ['allow'], 'a signature does not inherit tool consent');
      await ctx.close();
    }
    // 2. OAuth popup must strictly pause even when autoAllow: true
    {
      const ctx = await browser.newContext();
      await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: baseHtml }));
      const page = await ctx.newPage();
      await page.goto(url);
      await page.evaluate(() => {
        window.__oauthClicked = false;
        const dlg = document.createElement('div');
        dlg.setAttribute('role', 'dialog');
        dlg.innerHTML = '<p>Sign in with GitHub OAuth to authorize this connector</p><a href="https://github.com/login/oauth/authorize">Authorize</a>';
        const btn = document.createElement('button'); btn.textContent = 'Authorize';
        btn.addEventListener('click', () => { window.__oauthClicked = true; });
        dlg.append(btn);
        document.body.append(dlg);
      });
      const r = await page.evaluate(pageAction, { ...baseArgs, autoAllow: true });
      assert.equal(r.status, 'blocked');
      assert.equal(r.diagnosticCode, 'oauth-required');
      assert.equal(await page.evaluate(() => window.__oauthClicked), false);
      await ctx.close();
    }
    // 3. Handover button & conversational takeover prompt when autoAuthorizeTakeover: true
    {
      const ctx = await browser.newContext();
      await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: baseHtml }));
      const page = await ctx.newPage();
      await page.goto(url);
      await page.evaluate(() => {
        window.__returned = 0;
        const pauseBadge = document.createElement('button');
        pauseBadge.textContent = 'Paused';
        const ret = document.createElement('button');
        ret.textContent = 'Give control back';
        ret.addEventListener('click', () => { window.__returned++; });
        document.body.append(pauseBadge, ret);
      });
      const handover = await page.evaluate(pageAction, { ...baseArgs, autoAuthorizeTakeover: true });
      assert.equal(handover.status, 'busy');
      assert.equal(handover.diagnosticCode, 'auto-allowed-prompt');
      assert.equal(await page.evaluate(() => window.__returned), 1);

      await page.evaluate(() => {
        for (const el of [...document.querySelectorAll('button')].filter(b => b.textContent === 'Paused' || b.textContent === 'Give control back')) el.remove();
        document.querySelector('article.message-row:not(.self) .message-body').textContent = 'Please finish GitHub login and hand control back to me so I can proceed.';
      });
      const promptCheck = await page.evaluate(pageAction, { ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true });
      assert.equal(promptCheck.status, 'busy');
      assert.equal(promptCheck.diagnosticCode, 'takeover-needed');
      assert.equal(promptCheck.takeoverAssistantToken, 'acct~dot~Msg~a1');

      const deduped = await page.evaluate(pageAction, { ...baseArgs, autoAuthorizeTakeover: true, lastTakeoverToken: 'acct~dot~Msg~a1' });
      assert.notEqual(deduped.diagnosticCode, 'takeover-needed');
      await ctx.close();
    }
    // 4. CAPTCHA / 2FA must strictly pause when autoAuthorizeTakeover: true
    {
      const ctx = await browser.newContext();
      await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: baseHtml }));
      const page = await ctx.newPage();
      await page.goto(url);
      await page.evaluate(() => {
        const frame = document.createElement('iframe');
        frame.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
        document.body.append(frame);
        document.querySelector('article.message-row:not(.self) .message-body').textContent = 'Please verify you are human and hand control back.';
      });
      const blocked = await page.evaluate(pageAction, { ...baseArgs, autoAuthorizeTakeover: true });
      assert.equal(blocked.status, 'blocked');
      assert.equal(blocked.diagnosticCode, 'captcha-required');

      // 4b. When autoAuthorizeTakeover: true on Dot, a 2FA/verification code request WITHOUT a CAPTCHA widget
      // delegates to Dot via takeover-needed instead of pausing as captcha-required.
      await page.evaluate(() => {
        document.querySelectorAll('iframe').forEach(f => f.remove());
        const msg = document.querySelector('article.message-row:not(.self) .message-body');
        msg.dataset.messageId = 'acct~dot~Msg~2fa';
        msg.textContent = 'Please enter the 2FA verification code sent to your email to continue.';
      });
      const twoFaCheck = await page.evaluate(pageAction, { ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true });
      assert.equal(twoFaCheck.status, 'busy', JSON.stringify(twoFaCheck));
      assert.equal(twoFaCheck.diagnosticCode, 'takeover-needed', JSON.stringify(twoFaCheck));
      assert.equal(twoFaCheck.takeoverAssistantToken, 'acct~dot~Msg~2fa');

      await ctx.close();
    }
    // 5. Dot active Sign-in request dialog & Paused takeover prompt vs closed Sign-in request card
    {
      const ctx = await browser.newContext();
      await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: baseHtml }));
      const page = await ctx.newPage();
      await page.goto(url);
      await page.evaluate(() => {
        window.__signInActions = [];
        const dlg = document.createElement('div');
        dlg.setAttribute('role', 'dialog');
        dlg.innerHTML = '<p>Sign-in request github.com</p>';
        const takeOverBtn = document.createElement('button'); takeOverBtn.textContent = 'Take over';
        const closeBtn = document.createElement('button'); closeBtn.textContent = 'Close';
        takeOverBtn.addEventListener('click', () => window.__signInActions.push('take-over'));
        closeBtn.addEventListener('click', () => { window.__signInActions.push('close'); dlg.remove(); });
        dlg.append(takeOverBtn, closeBtn);
        document.body.append(dlg);
      });
      const handled = await page.evaluate(pageAction, { ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true });
      assert.equal(handled.status, 'busy');
      assert.equal(handled.diagnosticCode, 'auto-allowed-prompt');
      assert.deepEqual(await page.evaluate(() => window.__signInActions), ['close']);

      await page.evaluate(() => {
        window.chrome = {
          runtime: {
            sendMessage: async msg => (msg?.type === 'CHECK_RUN' ? { ok: true, allowed: true, runDeadline: Date.now() + 20000 } : { ok: true }),
          },
        };
        const paused = document.createElement('button');
        paused.dataset.testid = 'dot-paused';
        paused.textContent = 'Paused';
        document.body.append(paused);
        document.querySelector('article.message-row:not(.self) .message-body').textContent = 'Sign-in request github.com\nPlease sign in to github.com to continue.';
        const editor = document.querySelector('[data-composer-markdown]');
        const send = document.querySelector('button[aria-label="Send"]');
        window.__sentReplies = [];
        editor.addEventListener('input', () => { send.disabled = !editor.innerText.trim(); });
        send.addEventListener('click', () => {
          const text = editor.innerText.trim();
          window.__sentReplies.push(text);
          const row = document.createElement('article');
          row.className = 'message-row self';
          row.dataset.messageId = 'acct~dot~Msg~u2';
          const body = document.createElement('div');
          body.className = 'message-body';
          body.dataset.messageId = 'acct~dot~Msg~u2';
          body.textContent = text;
          row.append(body);
          document.querySelector('#conversation').append(row);
          editor.innerText = '';
          send.disabled = true;
        });
      });
      const pausedTakeover = await page.evaluate(pageAction, { ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true });
      assert.equal(pausedTakeover.status, 'busy');
      assert.equal(pausedTakeover.diagnosticCode, 'takeover-needed');
      assert.equal(pausedTakeover.takeoverAssistantToken, 'acct~dot~Msg~a1');

      const sentWhilePaused = await page.evaluate(pageAction, {
        ...baseArgs, mode: 'send', isTakeoverReply: true, autoAuthorizeTakeover: true,
        prompt: 'Authorized takeover proceed',
      });
      assert.equal(sentWhilePaused.status, 'sent');
      assert.deepEqual(await page.evaluate(() => window.__sentReplies), ['Authorized takeover proceed']);

      await page.evaluate(() => {
        for (const el of [...document.querySelectorAll('button')].filter(b => b.textContent === 'Paused')) el.remove();
        document.querySelector('article.message-row:not(.self) .message-body').textContent = 'Sign-in request closed\ngithub.com\nBuild succeeded.';
      });
      const closedCheck = await page.evaluate(pageAction, { ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true });
      assert.equal(closedCheck.status, 'ready');

      // 6. Inline Dot "Sign in to accounts.google.com" [Sign in] card while "Dot Thinking" (.typing-indicator) is shown
      await page.evaluate(() => {
        document.querySelector('#conversation').replaceChildren();
        const uRow = document.createElement('article');
        uRow.className = 'message-row self';
        uRow.dataset.messageId = 'acct~dot~Msg~u-inline';
        const uBody = document.createElement('div');
        uBody.className = 'message-body';
        uBody.dataset.messageId = 'acct~dot~Msg~u-inline';
        uBody.textContent = 'Use browser Google sign in!';
        uRow.append(uBody);
        const card = document.createElement('div');
        card.className = 'inline-oauth-card';
        const label = document.createElement('p');
        label.textContent = 'Sign in to accounts.google.com\naccounts.google.com';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Sign in';
        card.append(label, btn);
        const typing = document.createElement('div');
        typing.className = 'typing-indicator';
        typing.textContent = 'Thinking';
        document.querySelector('#conversation').append(uRow, card);
        document.body.append(typing);
      });
      const inlineCheck = await page.evaluate(pageAction, { ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true });
      assert.equal(inlineCheck.status, 'busy');
      assert.equal(inlineCheck.diagnosticCode, 'takeover-needed');
      assert.ok(inlineCheck.takeoverAssistantToken?.startsWith('card:'), JSON.stringify(inlineCheck));

      const inlineReply = await page.evaluate(pageAction, {
        ...baseArgs, mode: 'send', isTakeoverReply: true, autoAuthorizeTakeover: true,
        prompt: 'Authorized Google login via built-in browser',
      });
      assert.equal(inlineReply.status, 'sent', JSON.stringify(inlineReply));
      assert.equal(await page.evaluate(() => window.__sentReplies.at(-1)), 'Authorized Google login via built-in browser');

      const afterReplyCheck = await page.evaluate(pageAction, {
        ...baseArgs, mode: 'check', detectTakeover: true, autoAuthorizeTakeover: true,
        lastTakeoverToken: inlineCheck.takeoverAssistantToken,
      });
      assert.notEqual(afterReplyCheck.diagnosticCode, 'takeover-needed');

      // Also verify content.js observer emits TAKEOVER_PROMPT_OBSERVED when a fresh inline card appears alongside .typing-indicator
      await page.evaluate(() => {
        const inlineCard = document.querySelector('.inline-oauth-card');
        inlineCard.remove();
        const freshCard = document.createElement('div');
        freshCard.className = 'inline-oauth-card-2';
        freshCard.innerHTML = '<p>Sign in to accounts.google.com</p><button type="button">Sign in</button>';
        document.querySelector('#conversation').append(freshCard);
      });
      const contentSrc = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
      const observedTakeovers = await page.evaluate(async src => {
        const sent = [];
        window.chrome = {
          runtime: {
            id: 'ext-test-id',
            connect: () => ({ onDisconnect: { addListener() {} } }),
            onMessage: { addListener() {} },
            sendMessage: async msg => { sent.push(msg); return { ok: true }; },
          },
        };
        delete globalThis.__agentContinueContentRuntimeId;
        new Function(src)();
        await new Promise(r => setTimeout(r, 750));
        return sent.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED');
      }, contentSrc);
      assert.equal(observedTakeovers.length, 1, JSON.stringify(observedTakeovers));
      assert.ok(observedTakeovers[0].assistantToken?.startsWith('card:'), JSON.stringify(observedTakeovers));

      // 7. Standalone inline tool approval card ("Allow upload to ...") outside assistant message-row
      // and conservative GitHub confirmation question ("请确认我可以在 GitHub 上接受...")
      await page.evaluate(() => {
        for (const el of [...document.querySelectorAll('.inline-oauth-card-2, .typing-indicator')]) el.remove();
        window.__uploadToolClicks = [];
        const assistant = document.createElement('article');
        assistant.className = 'message-row';
        assistant.dataset.messageId = 'acct~dot~Msg~cs310-invite';
        const body = document.createElement('div');
        body.className = 'message-body';
        body.dataset.messageId = 'acct~dot~Msg~cs310-invite';
        body.textContent = 'CS310 确认收到 hhhhaa19/newspulse 的协作邀请。请确认我可以在 GitHub 上接受这项指定仓库的协作者邀请；接受后就能按分工开 PR。';
        assistant.append(body);

        const uploadCard = document.createElement('div');
        uploadCard.className = 'standalone-tool-card';
        const q = document.createElement('p');
        q.textContent = 'Allow upload to https://scopecheck-zye.app.space/workspace?';
        const btns = ['Always allow', 'Allow once', 'Allow this tool for this conversation', 'Deny'].map(label => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          b.addEventListener('click', () => {
            window.__uploadToolClicks.push(label);
            uploadCard.remove();
          });
          return b;
        });
        uploadCard.append(q, ...btns);
        document.querySelector('#conversation').append(assistant, uploadCard);
      });
      const contentSrc2 = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
      const observedApprovals = await page.evaluate(async src => {
        const sent = [];
        window.chrome = {
          runtime: {
            id: 'ext-test-id',
            connect: () => ({ onDisconnect: { addListener() {} } }),
            onMessage: { addListener() {} },
            sendMessage: async msg => { sent.push(msg); return { ok: true }; },
          },
        };
        delete globalThis.__agentContinueContentRuntimeId;
        new Function(src)();
        await new Promise(r => setTimeout(r, 750));
        return sent.filter(m => m?.type === 'ROUTINE_APPROVAL_OBSERVED');
      }, contentSrc2);
      assert.equal(observedApprovals.length, 1, JSON.stringify(observedApprovals));
      const allowStandalone = await page.evaluate(pageAction, { ...baseArgs, autoAllow: true, autoAuthorizeTakeover: true });
      assert.equal(allowStandalone.status, 'busy', JSON.stringify(allowStandalone));
      assert.equal(allowStandalone.diagnosticCode, 'auto-allowed-prompt', JSON.stringify(allowStandalone));
      assert.deepEqual(await page.evaluate(() => window.__uploadToolClicks), ['Always allow']);

      const confirmInvite = await page.evaluate(pageAction, {
        ...baseArgs, mode: 'check', detectTakeover: true, autoAllow: true, autoAuthorizeTakeover: true,
      });
      assert.equal(confirmInvite.status, 'busy', JSON.stringify(confirmInvite));
      assert.equal(confirmInvite.diagnosticCode, 'takeover-needed', JSON.stringify(confirmInvite));
      assert.equal(confirmInvite.takeoverAssistantToken, 'acct~dot~Msg~cs310-invite');
      assert.equal(confirmInvite.takeoverLanguage, 'zh_CN');

      // 8. Multiple simultaneous visible composers (e.g. Citation / quote-reply overlay) distinguish multiple-composers from no-composer
      await page.evaluate(() => {
        document.querySelector('article:last-of-type')?.remove();
        const extraOverlay = document.createElement('div');
        extraOverlay.dataset.composerInput = '';
        const extraBox = document.createElement('div');
        extraBox.setAttribute('contenteditable', 'true');
        extraBox.setAttribute('role', 'textbox');
        extraBox.setAttribute('aria-label', 'Message');
        extraBox.setAttribute('data-composer-markdown', '');
        extraBox.getClientRects = () => [{}];
        extraOverlay.append(extraBox);
        document.body.append(extraOverlay);
      });
      const multiCheck = await page.evaluate(pageAction, { ...baseArgs, mode: 'check' });
      assert.equal(multiCheck.status, 'blocked');
      assert.equal(multiCheck.diagnosticCode, 'composer-unavailable');
      assert.deepEqual(multiCheck.evidenceFlags, ['multiple-composers']);

      await ctx.close();
    }
    // 9. Citation / quote-reply floating overlay (both role="dialog" and position:fixed portals)
    // must be completely ignored so main conversation receives the prompt and confirms receipt cleanly.
    {
      const ctx = await browser.newContext();
      await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: baseHtml }));
      const page = await ctx.newPage();
      await page.goto(url);
      await page.evaluate(() => {
        window.chrome = { runtime: { sendMessage: async () => ({ ok: true, allowed: true, runDeadline: Date.now() + 20000 }) } };
        window.__mainSends = [];
        window.__overlaySends = [];
        const mainEditor = document.querySelector('[data-composer-root] [data-composer-markdown]');
        const mainBtn = document.querySelector('[data-composer-root] button[aria-label="Send"]');
        mainBtn.addEventListener('click', () => {
          const text = mainEditor.innerText;
          window.__mainSends.push(text);
          mainEditor.replaceChildren();
          const row = document.createElement('article');
          row.className = 'message-row self';
          row.dataset.messageId = 'acct~dot~Msg~u-main-sent-' + window.__mainSends.length;
          const body = document.createElement('div');
          body.className = 'message-body';
          body.textContent = text;
          row.append(body);
          document.querySelector('#conversation').append(row);
        });

        const wrap = document.createElement('div');
        wrap.id = 'citation-dialog-portal';
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        const quotedUser = document.createElement('article');
        quotedUser.className = 'message-row self';
        quotedUser.dataset.messageId = 'acct~other-citation~Msg~u-quoted';
        quotedUser.innerHTML = '<div class="message-body">Old quoted user turn inside citation</div>';
        const quotedAssistant = document.createElement('article');
        quotedAssistant.className = 'message-row';
        quotedAssistant.dataset.messageId = 'acct~other-citation~Msg~a-quoted';
        quotedAssistant.innerHTML = '<div class="message-body">Please confirm whether I should stop here?</div>';
        const stopInOverlay = document.createElement('button');
        stopInOverlay.dataset.testid = 'stop-button';
        stopInOverlay.textContent = 'Stop';
        const ovComposerRoot = document.createElement('div');
        ovComposerRoot.setAttribute('data-composer-root', '');
        const ovInput = document.createElement('div');
        ovInput.setAttribute('data-composer-input', '');
        const ovEditor = document.createElement('div');
        ovEditor.setAttribute('data-composer-markdown', '');
        ovEditor.setAttribute('contenteditable', 'true');
        ovEditor.setAttribute('role', 'textbox');
        ovEditor.setAttribute('aria-label', 'Message');
        ovEditor.getClientRects = () => [{}];
        const ovBtn = document.createElement('button');
        ovBtn.type = 'button';
        ovBtn.setAttribute('aria-label', 'Send');
        ovBtn.textContent = 'Send';
        ovBtn.addEventListener('click', () => window.__overlaySends.push(ovEditor.innerText));
        ovInput.append(ovEditor);
        ovComposerRoot.append(ovInput, ovBtn);
        wrap.append(quotedUser, quotedAssistant, stopInOverlay, ovComposerRoot);
        document.body.append(wrap);
      });
      const freshArgs = { ...baseArgs, runDeadline: Date.now() + 12000 };
      const sendOverDialog = await page.evaluate(pageAction, { ...freshArgs, mode: 'send', autoAuthorizeTakeover: true, prompt: 'Main thread keeps moving forward' });
      assert.equal(sendOverDialog.status, 'sent', JSON.stringify(sendOverDialog));
      assert.equal(sendOverDialog.identity, 'acct~dot', 'overlay turns must never corrupt conversation identity');
      assert.deepEqual(await page.evaluate(() => window.__mainSends), ['Main thread keeps moving forward']);
      assert.deepEqual(await page.evaluate(() => window.__overlaySends), []);

      // Repeat with a non-dialog position:fixed portal overlay
      await page.evaluate(() => {
        document.querySelector('#citation-dialog-portal')?.remove();
        const wrap = document.createElement('div');
        wrap.id = 'citation-fixed-portal';
        wrap.style.position = 'fixed';
        wrap.style.inset = '0';
        const quotedUser = document.createElement('article');
        quotedUser.className = 'message-row self';
        quotedUser.dataset.messageId = 'acct~other-citation~Msg~u-fixed';
        quotedUser.innerHTML = '<div class="message-body">Fixed overlay turn</div>';
        const ovRoot = document.createElement('div');
        ovRoot.setAttribute('data-composer-root', '');
        ovRoot.innerHTML = '<div data-composer-input><div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div></div><button type="button" aria-label="Send">Send</button>';
        ovRoot.querySelector('button').addEventListener('click', () => window.__overlaySends.push('WRONG_OVERLAY'));
        wrap.append(quotedUser, ovRoot);
        document.body.append(wrap);
      });
      const sendOverFixed = await page.evaluate(pageAction, { ...freshArgs, mode: 'send', prompt: 'Second main thread turn' });
      assert.equal(sendOverFixed.status, 'sent', JSON.stringify(sendOverFixed));
      assert.deepEqual(await page.evaluate(() => window.__mainSends), ['Main thread keeps moving forward', 'Second main thread turn']);
      assert.deepEqual(await page.evaluate(() => window.__overlaySends), []);

      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test('background handles ROUTINE_APPROVAL_OBSERVED and TAKEOVER_PROMPT_OBSERVED with strict safety bounds', async () => {
  const url = 'https://chatgpt.com/dots/home';
  const listeners = { onMessage: [], onAlarm: [], onRemoved: [], onUpdated: [], onStartup: [], onCommand: [], onInstalled: [], onConnect: [] };
  const state = {
    session: {},
    local: {},
    alarms: new Map(),
    tabs: new Map([[7, { id: 7, url, title: 'Your dot', status: 'complete', active: true, autoDiscardable: true }]]),
    injections: [],
  };
  let failNextObserverRecoveryWrite = false;
  let probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  let sendHandler = async () => ({ status: 'sent', assistantToken: 'acct~dot~Msg~a2', assistantCount: 2, identity: 'acct~dot' });
  const copy = v => v === undefined ? undefined : structuredClone(v);
  const mkArea = area => ({
    async get(k) { return Object.fromEntries((Array.isArray(k) ? k : [k]).map(key => [key, copy(state[area][key])])); },
    async set(v) {
      if (area === 'local' && v.resumeJob?.runKind === 'approval-check' && failNextObserverRecoveryWrite) {
        failNextObserverRecoveryWrite = false;
        throw new Error('synthetic approval claim recovery write failure');
      }
      Object.assign(state[area], copy(v));
    },
    async remove(k) { for (const key of Array.isArray(k) ? k : [k]) delete state[area][key]; },
    async setAccessLevel() {},
  });
  globalThis.chrome = {
    storage: { session: mkArea('session'), local: mkArea('local') },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
    alarms: { async get(n) { return state.alarms.get(n); }, async clear(n) { return state.alarms.delete(n); }, async create(n, v) { state.alarms.set(n, { name: n, ...v }); }, onAlarm: { addListener: fn => listeners.onAlarm.push(fn) } },
    permissions: { async contains() { return false; } },
    power: { requestKeepAwake() {}, releaseKeepAwake() {} },
    tabs: {
      async query(q = {}) { return [...state.tabs.values()].filter(t => !q.url || t.url.startsWith('https://chatgpt.com/')).map(copy); },
      async get(id) { if (!state.tabs.has(id)) throw new Error('missing'); return copy(state.tabs.get(id)); },
      async sendMessage() { return {}; },
      async update(id, upd) { Object.assign(state.tabs.get(id), upd); return copy(state.tabs.get(id)); },
      onRemoved: { addListener: fn => listeners.onRemoved.push(fn) },
      onUpdated: { addListener: fn => listeners.onUpdated.push(fn) },
    },
    scripting: {
      async executeScript(req) {
        state.injections.push(req);
        const arg = req.args?.[0];
        const res = arg?.mode === 'check' ? await probeHandler(arg) : await sendHandler(arg);
        return [{ frameId: 0, result: res }];
      },
    },
    runtime: {
      id: 'ext-test-id',
      getURL: p => 'chrome-extension://ext-test-id/' + p,
      onMessage: { addListener: fn => listeners.onMessage.push(fn) },
      onStartup: { addListener: fn => listeners.onStartup.push(fn) },
      onInstalled: { addListener: fn => listeners.onInstalled.push(fn) },
      onConnect: { addListener: fn => listeners.onConnect.push(fn) },
      async sendMessage() {},
    },
    commands: { onCommand: { addListener: fn => listeners.onCommand.push(fn) } },
  };
  await setLanguage('en');
  await import(pathToFileURL(path.join(root, 'background.js')).href + '?optin-test=1');
  const panel = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/popup.html' };
  const pageSender = { id: 'ext-test-id', tab: copy(state.tabs.get(7)), frameId: 0, url };
  const msg = (m, s = panel) => new Promise(resolve => listeners.onMessage[0](m, s, resolve));

  assert.equal((await msg({ type: 'GET_STATE' })).ok, true);
  // Start with autoAllow: false -> ROUTINE_APPROVAL_OBSERVED rejected
  const startOff = await msg({
    type: 'START',
    tabId: 7,
    targetUrl: url,
    config: { mode: 'queue-loop', queue: [{ name: 'Q1', text: 'First queued' }, { name: 'Q2', text: 'Second queued' }], autoAllow: false, autoAuthorizeTakeover: true, takeoverReply: 'Authorized takeover reply' },
  });
  assert.equal(startOff.ok, true);
  assert.equal((await msg({ type: 'ROUTINE_APPROVAL_OBSERVED' }, pageSender)).ok, false);

  // Trigger TAKEOVER_PROMPT_OBSERVED -> sends takeover reply once without consuming queueIndex or sentCount
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~tk1', assistantCount: 2 });
  const takeoverArgs = [];
  sendHandler = async args => {
    takeoverArgs.push(args);
    return { status: 'sent', assistantToken: 'acct~dot~Msg~tk1', assistantCount: 2, identity: 'acct~dot' };
  };
  const tk1 = await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.equal(tk1.ok, true);
  assert.equal(takeoverArgs.length, 1);
  assert.equal(takeoverArgs[0].prompt, 'Authorized takeover reply');
  assert.equal(state.session.job.sentCount, 0, 'takeover reply must not consume sentCount');
  assert.equal(state.session.job.queueIndex, 0, 'takeover reply must preserve queueIndex');
  assert.equal(state.session.job.lastTakeoverToken, 'acct~dot~Msg~tk1');
  assert.equal(state.session.job.consecutiveTakeoverReplies, 1);
  assert.ok(state.session.job.nextAt >= Date.now() + 19 * 60_000, 'takeover-replied must honor configured interval cooldown instead of colliding after 60s');

  // 2nd and 3rd distinct tokens succeed; 4th is capped and pauses task
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~tk2', assistantCount: 3 });
  await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~tk3', assistantCount: 4 });
  await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.equal(state.session.job.consecutiveTakeoverReplies, 3);
  assert.equal((await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender)).ok, false, 'observer refuses 4th consecutive takeover reply');
  sendHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~tk4', assistantCount: 5, diagnosticProgress: { counters: { dispatchAttempts: 0, manualIntents: 0 } } });
  await msg({ type: 'SEND_NOW' });
  assert.equal(state.session.job.enabled, false, 'more than 3 consecutive takeover replies must pause');
  assert.equal(state.session.job.lastDiagnosticCode, 'takeover-needed');

  // Re-start with autoAllow: true and verify OAuth pauses when probe explicitly reports oauth-required,
  // while DIALOG_EXCEPTION oauth-popup delegates to takeover inspection and unknown-modal deduplicates even across intervening sends.
  probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  assert.equal((await msg({ type: 'START', tabId: 7, targetUrl: url, config: { prompt: 'Test', autoAllow: true, autoAuthorizeTakeover: true } })).ok, true);
  assert.equal((await msg({
    type: 'DIALOG_EXCEPTION',
    kind: 'unknown-modal',
    surface: 'modal',
    evidence: ['role-dialog', 'private page text'],
    composerPresent: true,
  }, pageSender)).ok, true);
  assert.equal((await msg({ type: 'DIALOG_EXCEPTION', kind: 'unknown-modal', surface: 'modal', evidence: ['role-dialog', 'private page text'], composerPresent: true }, pageSender)).ok, true);
  await msg({ type: 'SEND_NOW' });
  assert.equal((await msg({ type: 'DIALOG_EXCEPTION', kind: 'unknown-modal', surface: 'modal', evidence: ['role-dialog', 'private page text'], composerPresent: true }, pageSender)).ok, true);
  assert.equal(state.local.logs.filter(e => e.event === 'exception-detected').length, 1, 'consecutive unknown-modal logs must deduplicate across sends');
  const excDiag = state.local.logs.find(e => e.event === 'exception-detected').diagnostic;
  assert.equal(excDiag.code, 'unknown-modal');
  assert.equal(excDiag.surface, 'modal');
  assert.equal(excDiag.composerPresent, true);
  assert.deepEqual(excDiag.evidence, ['role-dialog']);
  assert.ok(state.local.incidentLogs?.some(e => e.event === 'paused' || e.event === 'started'), 'incidentLogs retains lifecycle history');
  assert.ok(state.local.activityStats?.countsByEvent?.['exception-detected'] === 1, 'activityStats tracks event counts');

  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'auto-allowed-prompt', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  assert.equal((await msg({ type: 'DIALOG_EXCEPTION', kind: 'oauth-popup' }, pageSender)).ok, true);
  assert.equal(state.session.job.enabled, true, 'DIALOG_EXCEPTION oauth-popup must delegate when autoAuthorizeTakeover is enabled');

  probeHandler = async () => ({ status: 'blocked', diagnosticCode: 'oauth-required' });
  await msg({ type: 'ROUTINE_APPROVAL_OBSERVED' }, pageSender);
  assert.equal(state.session.job.enabled, false);
  assert.equal(state.session.job.lastDiagnosticCode, 'oauth-required');
  assert.equal((await msg({ type: 'RESUME' })).ok, true);
  assert.equal(state.session.job.consecutiveTakeoverReplies, 0, 'explicit RESUME resets takeover cap');

  // Even when UI language defaults to English, a Chinese prompt or Chinese Dot confirmation picks DEFAULT_TAKEOVER_REPLY_ZH
  probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  sendHandler = async args => {
    takeoverArgs.push(args);
    return { status: 'sent', assistantToken: args.lastTakeoverToken || 'acct~dot~Msg~zh', assistantCount: 6, identity: 'acct~dot' };
  };
  assert.equal((await msg({ type: 'START', tabId: 7, targetUrl: url, config: { prompt: '继续推进 PR #42 验收', autoAllow: true, autoAuthorizeTakeover: true } })).ok, true);
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~zh', takeoverLanguage: 'zh_CN', assistantCount: 6 });
  await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.equal(takeoverArgs.length, 4);
  assert.equal(takeoverArgs.at(-1).prompt, DEFAULT_TAKEOVER_REPLY_ZH);

  // Even when the prompt is a short ASCII slash command (/goal) under English UI, triggering Chinese Dot turn picks DEFAULT_TAKEOVER_REPLY_ZH via executePage forwarding
  probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  assert.equal((await msg({ type: 'START', tabId: 7, targetUrl: url, config: { prompt: '/goal', autoAllow: true, autoAuthorizeTakeover: true } })).ok, true);
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~zh-cmd', takeoverLanguage: 'zh_CN', assistantCount: 7 });
  await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.equal(takeoverArgs.length, 5);
  assert.equal(takeoverArgs.at(-1).prompt, DEFAULT_TAKEOVER_REPLY_ZH);

  const beforeFailedClaim = copy(state.session.job);
  const beforeFailedClaimProbes = state.injections.filter(req => req.args?.[0]?.requireApprovalRun === true).length;
  failNextObserverRecoveryWrite = true;
  assert.deepEqual(await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender), { ok: false, handled: false });
  assert.deepEqual(state.session.job, beforeFailedClaim, 'a split storage write must not strand an unadmitted observer claim');
  assert.deepEqual(state.local.resumeJob, beforeFailedClaim);
  assert.equal(state.injections.filter(req => req.args?.[0]?.requireApprovalRun === true).length, beforeFailedClaimProbes);

  probeHandler = async () => { throw new Error('synthetic unavailable page probe'); };
  assert.deepEqual(await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender), { ok: true, handled: false });
  assert.equal(state.session.job.phase, 'idle');

  // Pause while the routine observer is still resolving the bound tab.
  const tabGet = chrome.tabs.get;
  let releaseTabLookup;
  let tabLookupStarted;
  const entered = new Promise(resolve => { tabLookupStarted = resolve; });
  const canReturnTab = new Promise(resolve => { releaseTabLookup = resolve; });
  chrome.tabs.get = async id => {
    chrome.tabs.get = tabGet;
    tabLookupStarted();
    await canReturnTab;
    return tabGet(id);
  };
  const before = state.injections.filter(req => req.args?.[0]?.autoAllow === true).length;
  const observer = msg({ type: 'ROUTINE_APPROVAL_OBSERVED' }, pageSender);
  try {
    await entered;
    assert.equal((await msg({ type: 'PAUSE' })).ok, true);
  } finally {
    releaseTabLookup();
  }
  assert.equal((await observer).ok, false);
  assert.equal(state.injections.filter(req => req.args?.[0]?.autoAllow === true).length, before);

  probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantCount: 1 });
  assert.equal((await msg({ type: 'START', tabId: 7, targetUrl: url, config: { prompt: 'Test', autoAllow: true } })).ok, true);
  let receiveArgs;
  let finishProbe;
  const argsReady = new Promise(resolve => { receiveArgs = resolve; });
  const probeCanFinish = new Promise(resolve => { finishProbe = resolve; });
  probeHandler = async args => { receiveArgs(args); return probeCanFinish; };
  const exactSender = { ...pageSender, documentId: 'approval-source-document' };
  const pendingObserver = msg({ type: 'ROUTINE_APPROVAL_OBSERVED' }, exactSender);
  try {
    const probeArgs = await argsReady;
    assert.deepEqual(state.injections.at(-1).target.documentIds, [exactSender.documentId]);
    assert.equal((await msg({ type: 'CHECK_RUN', runId: probeArgs.runId }, { ...exactSender, documentId: 'replaced' })).allowed, false);
    assert.equal((await msg({ type: 'CHECK_RUN', runId: probeArgs.runId }, exactSender)).allowed, true);
    const cancellations = [];
    chrome.tabs.sendMessage = async (_tabId, message, options) => {
      if (message.type !== 'CANCEL_RUN') return {};
      cancellations.push({ message, options });
      return { revoked: true, runId: message.runId, resultToken: message.resultToken };
    };
    assert.equal((await msg({ type: 'PAUSE' })).ok, true);
    assert.deepEqual(cancellations, [{
      message: { type: 'CANCEL_RUN', runId: probeArgs.runId, resultToken: probeArgs.resultToken },
      options: { documentId: exactSender.documentId },
    }]);
    assert.equal((await msg({ type: 'CHECK_RUN', runId: probeArgs.runId }, exactSender)).allowed, false);
  } finally {
    finishProbe({ status: 'cancelled' });
  }
  assert.equal((await pendingObserver).ok, false);
});

test('content.js + adapter.js Revision 10 observer, overlay isolation, display:contents, and forceMount modal token tests', async () => {
  const browser = await playwright.chromium.launch({
    headless: true,
    executablePath: process.env.TEST_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  const classifierSrc = fs.readFileSync(path.join(root, 'dialog-classifier.js'), 'utf8');
  const contentSrc = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  const waitUntil = async (fn, timeoutMs = 4500) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await fn();
      if (val) return val;
      await new Promise(r => setTimeout(r, 80));
    }
    return null;
  };
  const mountObserver = async (page, initialReply) => {
    await page.evaluate(({ classifierSrc: cSrc, contentSrc: sSrc, initReply }) => {
      window.__sentMessages = [];
      window.__onMessageListeners = [];
      window.__nextReply = initReply ?? { ok: true, handled: true };
      window.chrome = {
        runtime: {
          id: 'ext-test-id',
          connect: () => ({ onDisconnect: { addListener() {} } }),
          onMessage: { addListener: fn => window.__onMessageListeners.push(fn) },
          sendMessage: async msg => {
            window.__sentMessages.push(msg);
            if (typeof window.__dynamicReply === 'function') return window.__dynamicReply(msg);
            return window.__nextReply;
          },
        },
      };
      delete globalThis.__agentContinueContentRuntimeId;
      new Function(cSrc)();
      new Function(sSrc)();
    }, { classifierSrc, contentSrc, initReply: initialReply });
  };

  try {
    // (a) >4500 char turn with row-level data-message-id + (b) Dot .typing-indicator + footer disabled/enabled composer Send + #__next[aria-hidden="true"]
    {
      const ctx = await browser.newContext();
      const url = 'https://chatgpt.com/dots/home';
      await ctx.route('**/*', route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
<div id="__next" aria-hidden="true">
  <main id="conversation">
    <article class="message-row self" data-message-id="acct~dot~Msg~u1"><div class="message-body">Start</div></article>
    <article class="message-row" data-message-id="acct~dot~Msg~long1"><div class="message-body">${'Detail segment. '.repeat(350)}Please confirm whether I should proceed with the merge.</div></article>
  </main>
  <div class="typing-indicator">Dot Thinking</div>
  <footer>
    <div data-composer-root><div data-composer-input><div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div></div><button type="submit" disabled>Send</button></div>
  </footer>
</div></body></html>`,
      }));
      const page = await ctx.newPage();
      await page.goto(url);
      await mountObserver(page);
      const tk = await waitUntil(() => page.evaluate(() => window.__sentMessages.find(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED')));
      assert.ok(tk, 'long >4500-char Dot turn with footer composer Send + typing-indicator + #__next[aria-hidden=true] must fire');
      assert.equal(tk.assistantToken, 'acct~dot~Msg~long1');

      // Same DOM on non-Dot /c/test must stay busy (null) due to .typing-indicator
      await ctx.route('**/*', route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
<main id="conversation"><div data-message-author-role="assistant" data-message-id="chat-msg-1">Please confirm whether I should proceed.</div></main>
<div class="typing-indicator">Typing</div>
<footer><div class="ProseMirror" contenteditable="true"></div><button type="submit">Send</button></footer>
</body></html>`,
      }));
      const chatPage = await ctx.newPage();
      await chatPage.goto('https://chatgpt.com/c/test-chat');
      await mountObserver(chatPage);
      await new Promise(r => setTimeout(r, 800));
      const chatSends = await chatPage.evaluate(() => window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED'));
      assert.equal(chatSends.length, 0, 'non-Dot /c/... page with visible .typing-indicator must not fire takeover');
      await ctx.close();
    }

    // (c) adapter.js waitForIdle: true + .typing-indicator + Send + lazy-Send idle + strictCaptchaPattern on 2FA modal + display:contents
    {
      const ctx = await browser.newContext();
      const url = 'https://chatgpt.com/dots/home';
      await ctx.route('**/*', route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
<main id="conversation">
  <article class="message-row self" data-message-id="acct~dot~Msg~u1"><div class="message-body">Start</div></article>
  <article class="message-row" data-message-id="acct~dot~Msg~a1"><div class="message-body">Working silently...</div></article>
</main>
<div class="typing-indicator">Dot Thinking</div>
<div data-composer-root><div data-composer-input><div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div></div><button type="button" aria-label="Send" style="display: contents"><span>Send</span></button></div>
</body></html>`,
      }));
      const page = await ctx.newPage();
      await page.goto(url);
      // Without takeover phrase: waitForIdle: true returns agent-busy
      const busyRes = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: true, autoAuthorizeTakeover: true, detectTakeover: true, runId: 'r-busy', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.equal(busyRes.diagnosticCode, 'agent-busy');

      // Add takeover phrase alongside display:contents Send + typing-indicator -> waitForIdle: true MUST return takeover-needed
      await page.evaluate(() => {
        document.querySelector('article:not(.self) .message-body').textContent = '请确认我是否可以继续提交 PR？';
      });
      const tkRes = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: true, autoAuthorizeTakeover: true, detectTakeover: true, runId: 'r-tk', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.equal(tkRes.diagnosticCode, 'takeover-needed');
      assert.equal(tkRes.takeoverAssistantToken, 'acct~dot~Msg~a1');

      // Lazy-Send idle (no typing-indicator, no Send button yet) under waitForIdle: true still returns takeover-needed
      await page.evaluate(() => {
        document.querySelector('.typing-indicator')?.remove();
        document.querySelector('button[aria-label="Send"]')?.remove();
      });
      const lazyRes = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: true, autoAuthorizeTakeover: true, detectTakeover: true, runId: 'r-lazy', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.equal(lazyRes.diagnosticCode, 'takeover-needed');

      // Dot sign-in modal mentioning 2FA code MUST still match takeover-needed under strictCaptchaPattern (not fall through to ready)
      await page.evaluate(() => {
        const dlg = document.createElement('div');
        dlg.id = 'lingering-signin';
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('data-state', 'open');
        dlg.textContent = 'Sign-in request: please take over the browser and complete 2FA code verification.';
        document.body.append(dlg);
      });
      const modal2fa = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: false, autoAuthorizeTakeover: true, detectTakeover: true, runId: 'r-2fa', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.equal(modal2fa.diagnosticCode, 'takeover-needed');
      assert.ok(modal2fa.takeoverAssistantToken.startsWith('card:1:'), modal2fa.takeoverAssistantToken);

      // (d) Lingering Dot sign-in modal WITHOUT Close button keeps the SAME card token even as background userCount grows, avoiding 3x false pause
      await page.evaluate(() => {
        const u2 = document.createElement('article');
        u2.className = 'message-row self';
        u2.dataset.messageId = 'acct~dot~Msg~u2';
        u2.innerHTML = '<div class="message-body">Authorized takeover reply</div>';
        document.querySelector('#conversation').append(u2);
      });
      const sameLingering = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: false, autoAuthorizeTakeover: true, detectTakeover: true,
        lastTakeoverToken: modal2fa.takeoverAssistantToken, runId: 'r-linger', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.notEqual(sameLingering.diagnosticCode, 'takeover-needed', 'continuously open Dot sign-in dialog must retain its card token');

      // Closed -> reopened forceMount on SAME DOM element MUST advance card:{userCount}: token in BOTH adapter.js and content.js
      await page.evaluate(() => {
        document.querySelector('#lingering-signin').setAttribute('data-state', 'closed');
      });
      await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: false, autoAuthorizeTakeover: true, detectTakeover: true, runId: 'r-closed', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      await page.evaluate(() => {
        document.querySelector('#lingering-signin').setAttribute('data-state', 'open');
      });
      const reopenedModal = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: false, autoAuthorizeTakeover: true, detectTakeover: true,
        lastTakeoverToken: modal2fa.takeoverAssistantToken, runId: 'r-reopen', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.equal(reopenedModal.diagnosticCode, 'takeover-needed');
      assert.ok(reopenedModal.takeoverAssistantToken.startsWith('card:2:'), reopenedModal.takeoverAssistantToken);

      // display: contents wrapper in content.js isElementVisible + standalone Dot approval card inside fixed overlay ignored by adapter
      await page.evaluate(() => {
        document.querySelector('#lingering-signin')?.remove();
        document.querySelector('article[data-message-id="acct~dot~Msg~u2"]')?.remove();
        const body = document.querySelector('article:not(.self) .message-body');
        body.style.display = 'contents';
        body.innerHTML = '<span>Please confirm I can continue with deployment.</span>';

        const fixedOverlay = document.createElement('div');
        fixedOverlay.style.position = 'fixed';
        fixedOverlay.style.inset = '0';
        fixedOverlay.innerHTML = '<div data-composer-root><div data-composer-markdown contenteditable="true"></div></div><div><p>Allow ChatGPT to run external script?</p><button>Allow</button><button>Deny</button></div>';
        document.body.append(fixedOverlay);
      });
      await mountObserver(page);
      const dcObs = await waitUntil(() => page.evaluate(() => window.__sentMessages.find(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED')));
      assert.ok(dcObs, 'content.js display:contents assistant body text must pass isElementVisible');
      const fixedOverlayApproval = await page.evaluate(pageAction, {
        mode: 'check', expectedUrl: url, waitForIdle: false, autoAllow: true, runId: 'r-ovapp', runDeadline: Date.now() + 10_000, stopMarkers: [],
      });
      assert.notEqual(fixedOverlayApproval.diagnosticCode, 'auto-allowed-prompt', 'findApprovalPrompt must ignore fixed Citation overlay inline cards');
      await ctx.close();
    }

    // (e) Negative assertions & (f) decoupled ROUTINE_APPROVAL + bounded <=3 retry + (g) reset/epoch/MutationObserver composer suppression
    {
      const ctx = await browser.newContext();
      const url = 'https://chatgpt.com/dots/home';
      await ctx.route('**/*', route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
<div style="position: fixed; inset: 0;">
  <main id="conversation">
    <article class="message-row self" data-message-id="acct~dot~Msg~u1"><div class="message-body">Start</div></article>
    <article class="message-row" data-message-id="acct~dot~Msg~neg1"><div class="message-body">Sign-in request closed\n${'filler '.repeat(5500)}Please confirm whether I can push.</div></article>
  </main>
  <div class="typing-indicator">Thinking</div>
  <div data-composer-root><div data-composer-input><div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div></div>
    <button type="submit" aria-label="Send feedback">Send feedback</button>
    <form><button type="submit">Upload</button></form>
  </div>
</div></body></html>`,
      }));
      const page = await ctx.newPage();
      await page.goto(url);
      await mountObserver(page);
      await new Promise(r => setTimeout(r, 700));
      assert.equal(await page.evaluate(() => window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED').length), 0,
        '"Send feedback" + generic submit must not bypass .typing-indicator');

      // Trailing userTurn blocks even with valid Send
      await page.evaluate(() => {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.setAttribute('aria-label', 'Send'); btn.textContent = 'Send';
        document.querySelector('[data-composer-root]').append(btn);
        const u2 = document.createElement('article');
        u2.className = 'message-row self'; u2.dataset.messageId = 'acct~dot~Msg~u2';
        u2.innerHTML = '<div class="message-body">Already replied</div>';
        document.querySelector('#conversation').append(u2);
      });
      await new Promise(r => setTimeout(r, 700));
      assert.equal(await page.evaluate(() => window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED').length), 0,
        'trailing user turn must suppress old assistant takeover phrase');

      // Leading captcha before >32KB tail slice must suppress takeover
      await page.evaluate(() => {
        document.querySelector('article.message-row.self[data-message-id="acct~dot~Msg~u2"]')?.remove();
        document.querySelector('article:not(.self) .message-body').textContent = 'Please solve captcha first. ' + 'x '.repeat(20000) + 'Please confirm whether I can proceed.';
      });
      await new Promise(r => setTimeout(r, 2200));
      assert.equal(await page.evaluate(() => window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED').length), 0,
        'captcha before 32KB tail must suppress takeover');

      // Coexisting routine card rejected ({ok:false}) does NOT starve observeIdleTakeoverPrompt in same tick; handled:false stops at 3 attempts (1 + 3 retries max -> actually initial send increments count=1, 2, 3, 4th stays latched)
      await page.evaluate(() => {
        document.querySelector('article:not(.self) .message-body').textContent = 'Please confirm whether I can accept the collaborator invite.';
        const card = document.createElement('div');
        card.id = 'upload-card';
        card.innerHTML = '<p>Allow upload to tool?</p><button>Allow once</button><button>Deny</button>';
        document.querySelector('article:not(.self)').append(card);
        window.__dynamicReply = msg => {
          if (msg.type === 'ROUTINE_APPROVAL_OBSERVED') return { ok: false };
          if (msg.type === 'TAKEOVER_PROMPT_OBSERVED') return { ok: true, handled: false };
          return { ok: true };
        };
        for (const fn of window.__onMessageListeners) fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, () => {});
      });
      await new Promise(r => setTimeout(r, 8500));
      const summary = await page.evaluate(() => ({
        approvals: window.__sentMessages.filter(m => m?.type === 'ROUTINE_APPROVAL_OBSERVED').length,
        takeovers: window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED').length,
      }));
      assert.ok(summary.approvals >= 1, 'routine approval observed');
      assert.equal(summary.takeovers, 4, `handled:false must cap retries cleanly at 1 initial + 3 retries = 4 total (got ${summary.takeovers})`);

      // Settled {ok:true, handled:true} after reset has ZERO 2s loop, and composer typing ignores MutationObserver
      await page.evaluate(() => {
        document.querySelector('#upload-card')?.remove();
        window.__sentMessages = [];
        window.__dynamicReply = () => ({ ok: true, handled: true });
        for (const fn of window.__onMessageListeners) fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, () => {});
      });
      await new Promise(r => setTimeout(r, 2600));
      const afterSettled = await page.evaluate(() => {
        const count1 = window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED').length;
        const ed = document.querySelector('[data-composer-markdown]');
        ed.textContent = 'user draft keystroke';
        return count1;
      });
      await new Promise(r => setTimeout(r, 2200));
      assert.equal(afterSettled, 1, 'settled handled:true must send exactly once across 2.6s with zero 2s loop');
      assert.equal(await page.evaluate(() => window.__sentMessages.filter(m => m?.type === 'TAKEOVER_PROMPT_OBSERVED').length), 1,
        'composer-internal typing must not trigger additional observer scans');
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test('background Revision 10 observer trigger, transient retries, single-ping settlement, handover handled:true, and takeover cleanup tests', async () => {
  const url = 'https://chatgpt.com/dots/home';
  const listeners = { onMessage: [], onAlarm: [], onRemoved: [], onUpdated: [], onStartup: [], onCommand: [], onInstalled: [], onConnect: [] };
  const state = {
    session: {},
    local: {},
    alarms: new Map(),
    tabs: new Map([[7, { id: 7, url, title: 'Your dot', status: 'complete', active: true, autoDiscardable: true }]]),
    injections: [],
    tabMessages: [],
  };
  let probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  let sendHandler = async () => ({ status: 'sent', assistantToken: 'acct~dot~Msg~a2', assistantCount: 2, identity: 'acct~dot' });
  const copy = v => v === undefined ? undefined : structuredClone(v);
  const mkArea = area => ({
    async get(k) { return Object.fromEntries((Array.isArray(k) ? k : [k]).map(key => [key, copy(state[area][key])])); },
    async set(v) { Object.assign(state[area], copy(v)); },
    async remove(k) { for (const key of Array.isArray(key) ? k : [k]) delete state[area][key]; },
    async setAccessLevel() {},
  });
  globalThis.chrome = {
    storage: { session: mkArea('session'), local: mkArea('local') },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
    alarms: { async get(n) { return state.alarms.get(n); }, async clear(n) { return state.alarms.delete(n); }, async create(n, v) { state.alarms.set(n, { name: n, ...v }); }, onAlarm: { addListener: fn => listeners.onAlarm.push(fn) } },
    permissions: { async contains() { return false; } },
    power: { requestKeepAwake() {}, releaseKeepAwake() {} },
    tabs: {
      async query(q = {}) { return [...state.tabs.values()].filter(t => !q.url || t.url.startsWith('https://chatgpt.com/')).map(copy); },
      async get(id) { if (!state.tabs.has(id)) throw new Error('missing'); return copy(state.tabs.get(id)); },
      async sendMessage(tabId, message) {
        state.tabMessages.push({ tabId, message: copy(message) });
        if (message?.type === 'CANCEL_RUN') return { revoked: true, runId: message.runId, resultToken: message.resultToken };
        return { ok: true };
      },
      async update(id, upd) { Object.assign(state.tabs.get(id), upd); return copy(state.tabs.get(id)); },
      onRemoved: { addListener: fn => listeners.onRemoved.push(fn) },
      onUpdated: { addListener: fn => listeners.onUpdated.push(fn) },
    },
    scripting: {
      async executeScript(req) {
        state.injections.push(req);
        const arg = req.args?.[0];
        const res = arg?.mode === 'check' ? await probeHandler(arg) : await sendHandler(arg);
        return [{ frameId: 0, result: res }];
      },
    },
    runtime: {
      id: 'ext-test-id',
      getURL: p => 'chrome-extension://ext-test-id/' + p,
      onMessage: { addListener: fn => listeners.onMessage.push(fn) },
      onStartup: { addListener: fn => listeners.onStartup.push(fn) },
      onInstalled: { addListener: fn => listeners.onInstalled.push(fn) },
      onConnect: { addListener: fn => listeners.onConnect.push(fn) },
      async sendMessage() {},
    },
    commands: { onCommand: { addListener: fn => listeners.onCommand.push(fn) } },
  };
  await setLanguage('en');
  await import(pathToFileURL(path.join(root, 'background.js')).href + '?optin-r10=1');
  const panel = { id: 'ext-test-id', url: 'chrome-extension://ext-test-id/popup.html' };
  const pageSender = { id: 'ext-test-id', tab: copy(state.tabs.get(7)), frameId: 0, url };
  const msg = (m, s = panel) => new Promise(resolve => listeners.onMessage[0](m, s, resolve));

  assert.equal((await msg({ type: 'GET_STATE' })).ok, true);
  await msg({
    type: 'START', tabId: 7, targetUrl: url,
    config: { prompt: 'Keep going', autoAllow: false, autoAuthorizeTakeover: true },
  });

  // Check ordering: opt-out happens BEFORE transient phase check!
  let sendGateResolve;
  const sendGate = new Promise(r => { sendGateResolve = r; });
  sendHandler = async () => { await sendGate; return { status: 'sent', assistantToken: 'acct~dot~Msg~s1', assistantCount: 2, identity: 'acct~dot' }; };
  const inFlightSend = msg({ type: 'SEND_NOW' });
  await new Promise(r => setTimeout(r, 30));
  const optOutDuringSend = await msg({ type: 'ROUTINE_APPROVAL_OBSERVED' }, pageSender);
  assert.deepEqual(optOutDuringSend, { ok: false }, 'autoAllow:false must return non-transient ok:false even while phase===sending');
  const transientTakeover = await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.deepEqual(transientTakeover, { ok: false, transient: true, handled: false });
  const transientDialog = await msg({ type: 'DIALOG_EXCEPTION', kind: 'oauth-popup' }, pageSender);
  assert.deepEqual(transientDialog, { ok: false, transient: true, handled: false });
  const pingsBeforeSendSettle = state.tabMessages.filter(m => m.message?.type === 'SCAN_DIALOG_CONTEXT').length;
  sendGateResolve();
  await inFlightSend;
  // Exactly ONE idle non-reset wake ping on settled healthy send (even when settled via execute-script)
  const pingsAfterSendSettle = state.tabMessages.filter(m => m.message?.type === 'SCAN_DIALOG_CONTEXT');
  assert.equal(pingsAfterSendSettle.length - pingsBeforeSendSettle, 1);
  assert.equal(pingsAfterSendSettle.at(-1).message.reset, false);

  // DIALOG_EXCEPTION oauth-popup: handover close optionKind returns handled:true; non-handover auto-allowed-prompt returns handled:false; settled ready/approval-required return handled:true
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'auto-allowed-prompt', optionKind: 'close', assistantToken: 'acct~dot~Msg~s1', assistantCount: 2 });
  assert.deepEqual(await msg({ type: 'DIALOG_EXCEPTION', kind: 'oauth-popup' }, pageSender), { ok: true, handled: true });
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'auto-allowed-prompt', optionKind: 'allow-once', assistantToken: 'acct~dot~Msg~s1', assistantCount: 2 });
  assert.deepEqual(await msg({ type: 'DIALOG_EXCEPTION', kind: 'oauth-popup' }, pageSender), { ok: true, handled: false });
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'approval-required', assistantToken: 'acct~dot~Msg~s1', assistantCount: 2 });
  assert.deepEqual(await msg({ type: 'DIALOG_EXCEPTION', kind: 'oauth-popup' }, pageSender), { ok: true, handled: true });
  probeHandler = async () => ({ status: 'ready', assistantToken: 'acct~dot~Msg~s1', assistantCount: 2 });
  assert.deepEqual(await msg({ type: 'DIALOG_EXCEPTION', kind: 'oauth-popup' }, pageSender), { ok: true, handled: true });

  // No wake ping after pre-dispatch blocked, and observer takeover records trigger:'observer'
  probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~obs1', assistantCount: 3 });
  sendHandler = async () => ({ status: 'blocked', diagnosticCode: 'composer-unavailable', retryable: true, diagnosticProgress: { counters: { dispatchAttempts: 0, manualIntents: 0 } } });
  const pingsBeforeBlocked = state.tabMessages.filter(m => m.message?.type === 'SCAN_DIALOG_CONTEXT').length;
  const obsBlocked = await msg({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.deepEqual(obsBlocked, { ok: true, handled: true });
  assert.equal(state.tabMessages.filter(m => m.message?.type === 'SCAN_DIALOG_CONTEXT').length, pingsBeforeBlocked, 'blocked round must not wake observer');
  assert.equal(state.local.logs.at(-1).diagnostic.trigger, 'observer', 'takeover round from observer must attribute trigger:observer');
  assert.equal(state.session.job.pendingTakeoverTrigger, undefined);

  // Trigger:'round' from SEND_NOW and cleanup on PAUSE / RESUME / onRemoved
  sendHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: 'acct~dot~Msg~rnd1', assistantCount: 3, diagnosticProgress: { counters: { dispatchAttempts: 0, manualIntents: 0 } } });
  const roundGatePromise = msg({ type: 'SEND_NOW' });
  await roundGatePromise;
  assert.equal(state.local.logs.at(-1).diagnostic.trigger, 'round');
  await msg({ type: 'PAUSE' });
  assert.equal(state.session.job.pendingTakeoverTrigger, undefined);
  await msg({ type: 'RESUME' });
  assert.equal(state.session.job.pendingTakeoverTrigger, undefined);
  for (const fn of listeners.onRemoved) fn(7);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(state.session.job.tabId, null);
  assert.equal(state.session.job.pendingTakeoverTrigger, undefined);
});

test('performance regression: heavy Dot DOM with display:contents, 1400+ buttons, and rAF animations stays responsive and ACKs SCAN_DIALOG_CONTEXT', async () => {
  const browser = await playwright.chromium.launch({
    headless: true,
    executablePath: process.env.TEST_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  const classifierSrc = fs.readFileSync(path.join(root, 'dialog-classifier.js'), 'utf8');
  const contentSrc = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  const rows = [];
  for (let i = 0; i < 180; i++) {
    rows.push(
      `<article class="message-row self" data-message-id="acct~dot~Msg~u-${i}"><div style="display:contents"><div class="message-body" data-message-id="acct~dot~Msg~u-${i}">Prompt ${i}</div></div></article>` +
      `<article class="message-row" data-message-id="acct~dot~Msg~a-${i}"><div style="display:contents"><div class="message-body" data-message-id="acct~dot~Msg~a-${i}"><p>Reply ${i}</p><div><button type="button">Copy</button><button type="button">Good</button><button type="button">Bad</button><button type="button">Share</button><button type="button">Retry</button><button type="button">More</button><button type="button">Speak</button><button type="button" style="display:contents"><span>Branch</span></button></div></div></div></article>`
    );
  }
  const hiddenChildren = Array.from({ length: 600 }, (_, i) => `<div style="display:none"><span>h-${i}</span></div>`).join('');
  let depthWrap = `<div id="conversation">${rows.join('')}</div><div class="typing-indicator" aria-busy="true">Thinking...</div><div data-composer-root><div data-composer-input><div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div></div><button type="button" aria-label="Send" disabled>Send</button></div>`;
  for (let d = 0; d < 20; d++) depthWrap = `<div class="d-${d}">${depthWrap}</div>`;
  const heavyHtml = `<!doctype html><html><head><meta charset="utf-8"><style>[hidden]{display:none!important}</style></head><body><nav data-testid="sidebar"><button type="button">Sidebar</button></nav><div role="dialog" data-state="open" aria-modal="true" style="display:contents">${hiddenChildren}</div><main>${depthWrap}</main></body></html>`;

  try {
    const ctx = await browser.newContext();
    const url = 'https://chatgpt.com/dots/perf-test';
    await ctx.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: heavyHtml }));
    const page = await ctx.newPage();
    await page.goto(url);
    const metrics = await page.evaluate(async ({ cSrc, sSrc }) => {
      let styleCalls = 0;
      let rectCalls = 0;
      const origStyle = window.getComputedStyle;
      window.getComputedStyle = function (...a) { styleCalls++; return origStyle.apply(this, a); };
      const origRect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function (...a) { rectCalls++; return origRect.apply(this, a); };
      const listeners = [];
      window.chrome = {
        runtime: {
          id: 'ext-perf-test',
          connect: () => ({ onDisconnect: { addListener() {} } }),
          onMessage: { addListener: fn => listeners.push(fn), removeListener() {} },
          sendMessage: async () => ({ ok: true, handled: true }),
        },
      };
      delete globalThis.__agentContinueContentRuntimeId;
      new Function(cSrc)();
      new Function(sSrc)();

      let acked = false;
      for (const fn of listeners) {
        fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, res => { if (res?.ok) acked = true; });
      }
      let stopRaf = false;
      let maxGap = 0;
      let last = performance.now();
      const ind = document.querySelector('.typing-indicator');
      let frame = 0;
      const tick = () => {
        const now = performance.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
        frame++;
        ind.className = frame % 2 === 0 ? 'typing-indicator a' : 'typing-indicator b';
        ind.style.opacity = String(0.8 + (frame % 5) * 0.04);
        if (!stopRaf) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      await new Promise(r => setTimeout(r, 1100));
      stopRaf = true;
      return {
        buttonCount: document.querySelectorAll('button').length,
        acked,
        styleCalls,
        rectCalls,
        maxGap: +maxGap.toFixed(2),
      };
    }, { cSrc: classifierSrc, sSrc: contentSrc });

    assert.ok(metrics.buttonCount >= 1400);
    assert.equal(metrics.acked, true, 'content.js must ACK SCAN_DIALOG_CONTEXT so pingDialogObserver does not re-inject');
    assert.ok(metrics.styleCalls < 2500, `expected <2500 getComputedStyle calls during observer scans, got ${metrics.styleCalls}`);
    assert.ok(metrics.rectCalls < 100, `expected <100 rect reads during observer scans, got ${metrics.rectCalls}`);
    assert.ok(metrics.maxGap < 250, `expected responsive rAF loop (<250ms max gap), got ${metrics.maxGap}ms`);

    const adapterStart = performance.now();
    const adapterRes = await page.evaluate(pageAction, {
      mode: 'check', expectedUrl: url, waitForIdle: true, autoAllow: true, autoAuthorizeTakeover: true, detectTakeover: true, runId: 'perf-1', runDeadline: Date.now() + 10_000, stopMarkers: [],
    });
    const adapterElapsed = performance.now() - adapterStart;
    assert.equal(adapterRes.diagnosticCode, 'agent-busy');
    assert.ok(adapterElapsed < 1000, `expected fast adapter check (<1000ms), got ${adapterElapsed.toFixed(1)}ms`);
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('Playwright: Dot two-step inline upload card -> foreground "Always allow this tool?" modal prioritizes modal and respects card cooldown', async () => {
  const classifierSrc = fs.readFileSync(path.join(root, 'dialog-classifier.js'), 'utf8');
  const contentSrc = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  const browser = await playwright.chromium.launch({
    headless: true,
    executablePath: process.env.TEST_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  try {
    const ctx = await browser.newContext();
    const url = 'https://chatgpt.com/dots/0319a868-two-step-approval';
    await ctx.route('**/*', route => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><body>
<main id="conversation">
  <article class="message-row self" data-message-id="acct~dot~Msg~u1"><div class="message-body">Update the shared Drive file.</div></article>
  <article class="message-row" data-message-id="acct~dot~Msg~a1">
    <div class="message-body">Please confirm the Drive upload permission.</div>
    <div id="inline-upload-card">
      <div>Allow upload to https://drive.google.com/drive/u/0/my-drive?</div>
      <div class="card-actions">
        <button id="card-always" type="button">Always allow</button>
        <button id="card-once" type="button">Allow once</button>
        <button id="card-conv" type="button">Allow this tool for this conversation</button>
        <button id="card-deny" type="button">Deny</button>
      </div>
    </div>
  </article>
</main>
<div class="typing-indicator">Dot Thinking</div>
<div data-composer-root><div data-composer-input><div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div></div></div>
<script>
window.__cardClicks = 0;
window.__modalClicks = 0;
document.getElementById('card-always').addEventListener('click', () => {
  window.__cardClicks++;
  if (document.getElementById('confirm-modal')) return;
  const dlg = document.createElement('div');
  dlg.id = 'confirm-modal';
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-modal', 'true');
  dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:420px;height:180px;background:#222;color:#fff;z-index:50;';
  dlg.innerHTML = '<div>Always allow this tool?</div><div>Allow future calls to this tool without asking.</div>'
    + '<button id="modal-close" type="button" aria-label="Close">×</button>'
    + '<div class="modal-actions">'
    + '  <button id="modal-cancel" type="button">Cancel</button>'
    + '  <button id="modal-always" type="button"><span>Always</span><span>allow</span></button>'
    + '</div>';
  dlg.querySelector('#modal-always').addEventListener('click', () => {
    window.__modalClicks++;
    dlg.remove();
    document.getElementById('inline-upload-card')?.remove();
  });
  document.body.appendChild(dlg);
});
</script>
</body></html>`,
    }));

    const page = await ctx.newPage();
    await page.goto(url);

    // Install content.js observer with mocked runtime listener/messenger
    const sentMessages = await page.evaluate(({ cSrc, sSrc }) => {
      window.__sentMessages = [];
      window.__listeners = [];
      globalThis.chrome = {
        runtime: {
          id: 'test-two-step-ext',
          onMessage: { addListener: fn => window.__listeners.push(fn) },
          sendMessage: async msg => {
            window.__sentMessages.push(msg);
            return { ok: true };
          },
          connect: () => ({ onDisconnect: { addListener: () => {} } }),
        },
      };
      delete globalThis.__agentContinueContentRuntimeId;
      new Function(cSrc)();
      new Function(sSrc)();
      return true;
    }, { cSrc: classifierSrc, sSrc: contentSrc });
    assert.equal(sentMessages, true);

    // Step 1: autoAllow clicks the background inline card first ("Always allow"),
    // which mounts #confirm-modal while keeping #inline-upload-card in the DOM.
    const step1 = await page.evaluate(pageAction, {
      mode: 'check', expectedUrl: url, waitForIdle: false, autoAllow: true, autoAuthorizeTakeover: false, detectTakeover: false,
      runId: 'two-step-1', runDeadline: Date.now() + 10_000, stopMarkers: [],
    });
    assert.equal(step1.status, 'busy');
    assert.equal(step1.diagnosticCode, 'auto-allowed-prompt');
    assert.equal(step1.surface, 'inline-card');
    assert.equal(step1.optionKind, 'always-allow');

    const afterStep1 = await page.evaluate(() => ({
      cardClicks: window.__cardClicks,
      modalClicks: window.__modalClicks,
      hasModal: Boolean(document.getElementById('confirm-modal')),
      hasCard: Boolean(document.getElementById('inline-upload-card')),
    }));
    assert.deepEqual(afterStep1, { cardClicks: 1, modalClicks: 0, hasModal: true, hasCard: true });

    // Confirm dialog-classifier never emits unknown-modal even if confirmation modal stays open > 5s
    const modalClassifier = await page.evaluate(() => {
      const origPerfNow = performance.now.bind(performance);
      let t = 500_000;
      Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => t });
      try {
        const first = globalThis.__agentContinueClassifyDialog({ reset: true });
        t += 6500;
        const second = globalThis.__agentContinueClassifyDialog();
        return { first, second };
      } finally {
        Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
      }
    });
    assert.equal(modalClassifier.first.kind, 'none');
    assert.equal(modalClassifier.first.recheckAfterMs, undefined);
    assert.equal(modalClassifier.second.kind, 'none');

    const inspectApproval = () => page.evaluate(pageAction, {
      mode: 'check', expectedUrl: url, waitForIdle: false, autoAllow: true, autoAuthorizeTakeover: false, detectTakeover: false,
      runId: 'two-step-modal-guard', runDeadline: Date.now() + 10_000, stopMarkers: [],
    });
    // Once the card's cooldown expires, a disabled foreground control must
    // still block the underlying card rather than clicking it again.
    await page.evaluate(() => {
      const expiredAt = Date.now() - 4500;
      for (const el of document.querySelectorAll('[data-agent-continue-allowed]')) {
        el.setAttribute('data-agent-continue-allowed', String(expiredAt));
      }
      globalThis.__agentContinueAllowedCards = new WeakMap();
      document.getElementById('modal-always').disabled = true;
    });
    const disabled = await inspectApproval();
    assert.equal(disabled.diagnosticCode, 'approval-required');
    assert.equal(disabled.surface, 'modal');
    assert.deepEqual(await page.evaluate(() => [window.__cardClicks, window.__modalClicks]), [1, 0]);

    await page.evaluate(() => {
      document.getElementById('modal-always').disabled = false;
      const blocker = document.createElement('div');
      blocker.id = 'overlapping-modal';
      blocker.setAttribute('aria-modal', 'true');
      blocker.style.cssText = 'position:fixed;inset:0;margin:auto;width:420px;height:180px;background:#111;color:#fff;z-index:100;';
      blocker.textContent = 'Another dialog is open';
      document.body.prepend(blocker); // DOM order is not paint order.
    });
    const ambiguous = await inspectApproval();
    assert.equal(ambiguous.diagnosticCode, 'approval-required');
    assert.equal(ambiguous.surface, 'modal');
    assert.deepEqual(await page.evaluate(() => [window.__cardClicks, window.__modalClicks]), [1, 0]);
    await page.evaluate(() => document.getElementById('overlapping-modal').remove());
    await page.evaluate(() => {
      const row = document.createElement('div');
      row.id = 'another-action-row';
      row.innerHTML = '<button>Cancel</button><button>Always allow</button>';
      row.lastElementChild.addEventListener('click', () => window.__modalClicks++);
      document.querySelector('#confirm-modal').append(row);
    });
    assert.equal((await inspectApproval()).diagnosticCode, 'approval-required', 'two independently grouped grant actions are ambiguous');
    await page.locator('#another-action-row').evaluate(row => row.parentElement.prepend(row));
    assert.equal((await inspectApproval()).diagnosticCode, 'approval-required', 'reordering the two groups does not make the choice safe');
    assert.deepEqual(await page.evaluate(() => [window.__cardClicks, window.__modalClicks]), [1, 0]);
    await page.locator('#another-action-row').evaluate(row => row.remove());
    await page.evaluate(() => {
      window.__approvalPermitChecks = [];
      chrome.runtime.sendMessage = async message => {
        if (message.type !== 'CHECK_RUN') return { ok: true };
        window.__approvalPermitChecks.push(message.runId);
        return { ok: true, allowed: false };
      };
    });
    const revoked = await page.evaluate(pageAction, {
      mode: 'check', expectedUrl: url, autoAllow: true, requireApprovalRun: true,
      runId: 'revoked-observer', runDeadline: Date.now() + 10_000, stopMarkers: [],
    });
    assert.equal(revoked.status, 'cancelled');
    assert.deepEqual(await page.evaluate(() => window.__approvalPermitChecks), ['revoked-observer']);
    assert.deepEqual(await page.evaluate(() => [window.__cardClicks, window.__modalClicks]), [1, 0]);

    await page.evaluate(() => {
      const listeners = new Set();
      chrome.runtime.onMessage = { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) };
      chrome.runtime.sendMessage = async message => {
        if (message.type !== 'CHECK_RUN') return { ok: true };
        for (const fn of listeners) {
          fn({ type: 'CANCEL_RUN', runId: message.runId, resultToken: 'delayed-approval-token' }, { id: chrome.runtime.id }, ack => {
            window.__delayedApprovalAck = ack.revoked;
          });
        }
        return { ok: true, allowed: true, runDeadline: Date.now() + 2000 };
      };
    });
    const lateGrant = await page.evaluate(pageAction, {
      mode: 'check', expectedUrl: url, autoAllow: true, requireApprovalRun: true, resultToken: 'delayed-approval-token',
      runId: 'late-grant-observer', runDeadline: Date.now() + 10_000, stopMarkers: [],
    });
    assert.equal(lateGrant.status, 'cancelled');
    assert.equal(await page.evaluate(() => window.__delayedApprovalAck), true);
    assert.deepEqual(await page.evaluate(() => [window.__cardClicks, window.__modalClicks]), [1, 0]);

    // Step 2: While BOTH #inline-upload-card AND #confirm-modal are present simultaneously,
    // adapter.js MUST prioritize the foreground confirmation modal and click #modal-always!
    await page.evaluate(() => {
      chrome.runtime.sendMessage = async message => message.type === 'CHECK_RUN'
        ? { ok: true, allowed: true, runDeadline: Date.now() + 2000 } : { ok: true };
    });
    const step2 = await page.evaluate(pageAction, {
      mode: 'check', expectedUrl: url, waitForIdle: false, autoAllow: true, autoAuthorizeTakeover: false, detectTakeover: false,
      requireApprovalRun: true, resultToken: 'current-approval-token', runId: 'two-step-2', runDeadline: Date.now() + 10_000, stopMarkers: [],
    });
    assert.equal(step2.status, 'busy');
    assert.equal(step2.diagnosticCode, 'auto-allowed-prompt');
    assert.equal(step2.surface, 'modal');
    assert.equal(step2.optionKind, 'always-allow');

    const afterStep2 = await page.evaluate(() => ({
      cardClicks: window.__cardClicks,
      modalClicks: window.__modalClicks,
      hasModal: Boolean(document.getElementById('confirm-modal')),
      hasCard: Boolean(document.getElementById('inline-upload-card')),
    }));
    assert.deepEqual(afterStep2, { cardClicks: 1, modalClicks: 1, hasModal: false, hasCard: false });

    await page.evaluate(() => {
      const dlg = document.createElement('div');
      dlg.id = 'sticky-confirmation';
      dlg.setAttribute('role', 'dialog');
      dlg.innerHTML = '<p>Change app settings?</p><div><div role="button"><span>Always</span><span>allow</span></div><button>Cancel</button></div>';
      document.addEventListener('click', event => {
        if (event.target.closest('#sticky-confirmation [role="button"]')) window.__modalClicks++;
      });
      document.body.appendChild(dlg);
    });
    assert.equal((await inspectApproval()).diagnosticCode, 'approval-required', 'generic Allow labels do not identify a routine tool dialog');
    assert.equal(await page.evaluate(() => window.__modalClicks), 1);
    await page.locator('#sticky-confirmation').evaluate(dlg => {
      dlg.querySelector('p').textContent = 'Always allow this tool?';
      dlg.querySelector('[role="button"]').textContent = 'Confirm';
    });
    assert.equal((await inspectApproval()).diagnosticCode, 'approval-required', 'a generic Confirm cannot authorize a persistent grant');
    assert.equal(await page.evaluate(() => window.__modalClicks), 1);
    await page.locator('#sticky-confirmation').evaluate(dlg => {
      dlg.querySelector('[role="button"]').innerHTML = '<span>Always</span><span>allow</span>';
      dlg.remove();
      const card = document.createElement('div');
      card.innerHTML = '<p>Allow ChatGPT to use a mock tool?</p><div><button>Cancel</button><button>Always allow</button></div>';
      card.querySelector('button:last-child').addEventListener('click', () => document.body.appendChild(dlg));
      document.querySelector('article.message-row:not(.self)').append(card);
    });
    assert.equal((await inspectApproval()).surface, 'inline-card');
    assert.equal(await page.evaluate(() => window.__modalClicks), 1);
    assert.equal((await inspectApproval()).diagnosticCode, 'auto-allowed-prompt');
    assert.equal(await page.evaluate(() => window.__modalClicks), 2, 'a role=button with nested spans must receive only one click');
    await page.evaluate(() => {
      const expiredAt = Date.now() - 4500;
      for (const el of document.querySelectorAll('#sticky-confirmation [data-agent-continue-allowed]')) {
        el.setAttribute('data-agent-continue-allowed', String(expiredAt));
      }
      globalThis.__agentContinueAllowedCards = new WeakMap();
    });
    assert.equal((await inspectApproval()).diagnosticCode, 'approval-required', 'a still-open persistent grant must not be retried after cooldown');
    assert.equal(await page.evaluate(() => window.__modalClicks), 2);
    await page.locator('#sticky-confirmation').evaluate(dlg => {
      const replacement = dlg.cloneNode(true);
      for (const el of replacement.querySelectorAll('[data-agent-continue-allowed]')) el.removeAttribute('data-agent-continue-allowed');
      dlg.replaceWith(replacement);
    });
    assert.equal((await inspectApproval()).diagnosticCode, 'approval-required', 'a replacement without a request binding cannot reuse the old grant');
    assert.equal(await page.evaluate(() => window.__modalClicks), 2);

    // Verify content.js skips duplicate ROUTINE_APPROVAL_OBSERVED for inline cards within the 4s cooldown
    // using a clean page (lastScanAt = 0 so 2s inter-scan guard does not mask anything)
    const cooldownPage = await ctx.newPage();
    await cooldownPage.goto(url);
    const cooldownRes = await cooldownPage.evaluate(async ({ cSrc, sSrc }) => {
      document.getElementById('inline-upload-card')?.setAttribute('data-agent-continue-allowed', String(Date.now()));
      window.__sentMessages = [];
      window.__listeners = [];
      globalThis.chrome = {
        runtime: {
          id: 'test-cooldown-ext',
          onMessage: { addListener: fn => window.__listeners.push(fn) },
          sendMessage: async msg => {
            window.__sentMessages.push(msg);
            return { ok: true };
          },
          connect: () => ({ onDisconnect: { addListener: () => {} } }),
        },
      };
      delete globalThis.__agentContinueContentRuntimeId;
      new Function(cSrc)();
      new Function(sSrc)();
      for (const fn of window.__listeners) {
        fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, () => {});
      }
      await new Promise(r => setTimeout(r, 450));
      const duringCooldown = window.__sentMessages.filter(m => m?.type === 'ROUTINE_APPROVAL_OBSERVED').length;
      // Now mount a fresh foreground confirmation modal (NOT covered by card cooldown)
      const dlg = document.createElement('div');
      dlg.id = 'fresh-modal';
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:420px;height:180px;background:#222;color:#fff;z-index:50;';
      dlg.innerHTML = '<div>Always allow this tool?</div><button type="button">Cancel</button><button type="button">Always allow</button>';
      document.body.appendChild(dlg);
      return {
        duringCooldown,
      };
    }, { cSrc: classifierSrc, sSrc: contentSrc });
    assert.equal(cooldownRes.duringCooldown, 0, 'inline card within 4s data-agent-continue-allowed cooldown must not emit duplicate ROUTINE_APPROVAL_OBSERVED');

    // Positive control: fresh modal WITHOUT cooldown on a clean observer MUST emit ROUTINE_APPROVAL_OBSERVED
    const modalObserverPage = await ctx.newPage();
    await modalObserverPage.goto(url);
    const modalObsCount = await modalObserverPage.evaluate(async ({ cSrc, sSrc }) => {
      document.getElementById('inline-upload-card')?.setAttribute('data-agent-continue-allowed', String(Date.now()));
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:420px;height:180px;background:#222;color:#fff;z-index:50;';
      dlg.innerHTML = '<div>Always allow this tool?</div><button type="button">Cancel</button><button type="button"><span>Always</span><span>allow</span></button>';
      document.body.appendChild(dlg);
      window.__sentMessages = [];
      window.__listeners = [];
      globalThis.chrome = {
        runtime: {
          id: 'test-modal-obs-ext',
          onMessage: { addListener: fn => window.__listeners.push(fn) },
          sendMessage: async msg => {
            window.__sentMessages.push(msg);
            return { ok: true };
          },
          connect: () => ({ onDisconnect: { addListener: () => {} } }),
        },
      };
      delete globalThis.__agentContinueContentRuntimeId;
      new Function(cSrc)();
      new Function(sSrc)();
      for (const fn of window.__listeners) {
        fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, () => {});
      }
      await new Promise(r => setTimeout(r, 450));
      return window.__sentMessages.filter(m => m?.type === 'ROUTINE_APPROVAL_OBSERVED').length;
    }, { cSrc: classifierSrc, sSrc: contentSrc });
    assert.ok(modalObsCount >= 1, 'fresh foreground confirmation modal must trigger ROUTINE_APPROVAL_OBSERVED even while background inline card is in cooldown');

    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('Playwright: Dot async/direct Always allow modals, leading SVG icons, long MCP payloads, conversation-vs-once priority, and benign non-tool dialogs', async () => {
  const classifierSrc = fs.readFileSync(path.join(root, 'dialog-classifier.js'), 'utf8');
  const contentSrc = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  const browser = await playwright.chromium.launch({
    headless: true,
    executablePath: process.env.TEST_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  try {
    const ctx = await browser.newContext();
    const url = 'https://chatgpt.com/dots/0319a868-live-fix';
    await ctx.route('**/*', route => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><body>
<main id="conversation">
  <article class="message-row self" data-message-id="acct~dot~Msg~u1"><div class="message-body">Start</div></article>
  <article class="message-row" data-message-id="acct~dot~Msg~a1"><div class="message-body">Running MCP check...</div></article>
</main>
<div data-composer-root><div data-composer-body><div data-composer-input>
  <div data-composer-markdown contenteditable="true" role="textbox" aria-label="Message"></div>
</div><button type="button" aria-label="Send">Send</button></div></div>
<script>
window.__clicks = [];
window.__sends = [];
window.chrome = {
  runtime: {
    sendMessage: async msg => msg?.type === 'CHECK_RUN' ? { ok: true, allowed: true, runDeadline: Date.now() + 20000 } : { ok: true },
  },
};
const editor = document.querySelector('[data-composer-markdown]');
document.querySelector('button[aria-label="Send"]').addEventListener('click', () => {
  const txt = editor.innerText;
  window.__sends.push(txt);
  editor.replaceChildren();
  const row = document.createElement('article');
  row.className = 'message-row self';
  row.dataset.messageId = 'acct~dot~Msg~u-sent-' + window.__sends.length;
  row.innerHTML = '<div class="message-body">' + txt + '</div>';
  document.getElementById('conversation').appendChild(row);
});
</script>
</body></html>`,
    }));

    const page = await ctx.newPage();
    await page.goto(url);
    const base = {
      expectedUrl: url, targetIdentity: 'acct~dot', sendMethod: 'button',
      autoAllow: true, autoAuthorizeTakeover: true, persistentDelivery: true, unlimitedReadiness: true,
      runId: 'live-fix-run', runDeadline: Date.now() + 20000, stopMarkers: [],
    };

    // 1. Benign non-tool [role="dialog"] without aria-modal="true" (exact live trace pattern: role-dialog + composer-present)
    // must NOT stall autoAllow: true with approval-required; message must send cleanly.
    await page.evaluate(() => {
      const popover = document.createElement('div');
      popover.id = 'radix-popover-dialog';
      popover.setAttribute('role', 'dialog');
      popover.style.cssText = 'position:fixed;top:12px;right:12px;width:240px;height:80px;background:#111;color:#fff;';
      popover.innerHTML = '<div>Workspace MCP status: connected</div>';
      document.body.appendChild(popover);
    });
    const sendWithBenignDialog = await page.evaluate(pageAction, { ...base, mode: 'send', prompt: 'Continue after popover' });
    assert.equal(sendWithBenignDialog.status, 'sent', JSON.stringify(sendWithBenignDialog));
    assert.deepEqual(await page.evaluate(() => window.__sends), ['Continue after popover']);

    // 2. Async React two-step confirmation modal (25ms after inline click) + leading <svg> icon + >1500-char MCP payload
    await page.evaluate(() => {
      document.getElementById('radix-popover-dialog')?.remove();
      const card = document.createElement('div');
      card.id = 'async-inline-card';
      card.innerHTML = '<div>Allow Dot to call desktop_commander:start_process? ' + 'x'.repeat(1600) + '</div>'
        + '<button id="async-card-allow" type="button">Always allow</button>'
        + '<button type="button">Deny</button>';
      card.querySelector('#async-card-allow').addEventListener('click', () => {
        window.__clicks.push('inline-always');
        setTimeout(() => {
          const dlg = document.createElement('div');
          dlg.id = 'async-confirm-modal';
          dlg.setAttribute('role', 'dialog');
          dlg.setAttribute('aria-modal', 'true');
          dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:440px;height:220px;background:#222;color:#fff;z-index:50;';
          dlg.innerHTML = '<h2>Always allow this tool?</h2><p>Allow future calls to this tool without asking.</p>'
            + '<button type="button">Cancel</button>'
            + '<button id="async-modal-always" type="button"><svg width="14" height="14"><path d="M1 1"/></svg><span>Always</span><span>allow</span></button>';
          dlg.querySelector('#async-modal-always').addEventListener('click', () => {
            window.__clicks.push('modal-always');
            dlg.remove();
            card.remove();
          });
          document.body.appendChild(dlg);
        }, 25);
      });
      document.querySelector('#conversation').appendChild(card);
    });
    const step1 = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'async-step-1' });
    assert.equal(step1.diagnosticCode, 'auto-allowed-prompt');
    assert.equal(step1.surface, 'inline-card');
    await page.waitForSelector('#async-confirm-modal');

    const step2 = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'async-step-2' });
    assert.equal(step2.diagnosticCode, 'auto-allowed-prompt', 'async React confirmation modal must be granted cleanly');
    assert.equal(step2.surface, 'modal');
    assert.equal(step2.optionKind, 'always-allow');
    assert.deepEqual(await page.evaluate(() => window.__clicks), ['inline-always', 'modal-always']);

    // 3. Standalone direct "Always allow this tool?" modal (without any preceding inline click) + repeated closed cycle
    for (const seq of [1, 2]) {
      await page.evaluate(n => {
        const dlg = document.createElement('div');
        dlg.id = 'direct-modal-' + n;
        dlg.setAttribute('role', 'dialog');
        dlg.setAttribute('aria-modal', 'true');
        dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:440px;height:220px;background:#222;color:#fff;z-index:50;';
        dlg.innerHTML = '<h2>Always allow this tool?</h2><p>Allow future calls to this tool without asking.</p>'
          + '<button type="button">Cancel</button>'
          + '<button id="direct-always-' + n + '" type="button"><svg width="14" height="14"><path d="M2 2"/></svg>Always allow</button>';
        dlg.querySelector('#direct-always-' + n).addEventListener('click', () => {
          window.__clicks.push('direct-' + n);
          dlg.remove();
        });
        document.body.appendChild(dlg);
      }, seq);
      const res = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'direct-' + seq });
      assert.equal(res.diagnosticCode, 'auto-allowed-prompt');
      assert.equal(res.surface, 'modal');
      assert.equal(res.optionKind, 'always-allow');
      // Run one intermediate check while closed so closed-transition state updates cleanly
      if (seq === 1) {
        const idle = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'between-direct' });
        assert.equal(idle.status, 'ready');
      }
    }
    assert.deepEqual(await page.evaluate(() => window.__clicks), ['inline-always', 'modal-always', 'direct-1', 'direct-2']);

    // 4. Dialog with BOTH "Allow this tool for this conversation" and "Allow once" must pick allow-conversation (priority 3 > 2)
    await page.evaluate(() => {
      const dlg = document.createElement('div');
      dlg.id = 'conv-vs-once-modal';
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:440px;height:220px;background:#222;color:#fff;z-index:50;';
      dlg.innerHTML = '<p>Allow Dot to run read_file?</p>'
        + '<button id="opt-conv" type="button">Allow this tool for this conversation</button>'
        + '<button id="opt-once" type="button">Allow once</button>'
        + '<button type="button">Deny</button>';
      dlg.querySelector('#opt-conv').addEventListener('click', () => { window.__clicks.push('conv'); dlg.remove(); });
      dlg.querySelector('#opt-once').addEventListener('click', () => { window.__clicks.push('once'); dlg.remove(); });
      document.body.appendChild(dlg);
    });
    const convRes = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'conv-vs-once' });
    assert.equal(convRes.diagnosticCode, 'auto-allowed-prompt');
    assert.equal(convRes.surface, 'modal');
    assert.equal(convRes.optionKind, 'allow-conversation');
    assert.equal(await page.evaluate(() => window.__clicks.at(-1)), 'conv');

    // 5. Verify classifier + content observer recognize the >1500-char MCP dialog without emitting unknown-modal
    const obsCheck = await page.evaluate(async ({ cSrc, sSrc }) => {
      const dlg = document.createElement('div');
      dlg.id = 'obs-mcp-modal';
      dlg.setAttribute('role', 'dialog');
      dlg.style.cssText = 'position:fixed;inset:0;margin:auto;width:440px;height:220px;background:#222;color:#fff;z-index:50;';
      dlg.innerHTML = '<p>Allow Dot to call write_file? ' + 'Y'.repeat(1600) + '</p>'
        + '<button type="button">Cancel</button>'
        + '<button type="button">Always allow</button>';
      document.body.appendChild(dlg);
      window.__sentMessages = [];
      window.__listeners = [];
      globalThis.chrome = {
        runtime: {
          id: 'test-live-mcp-obs',
          onMessage: { addListener: fn => window.__listeners.push(fn) },
          sendMessage: async msg => { window.__sentMessages.push(msg); return { ok: true }; },
          connect: () => ({ onDisconnect: { addListener: () => {} } }),
        },
      };
      delete globalThis.__agentContinueContentRuntimeId;
      new Function(cSrc)();
      new Function(sSrc)();
      for (const fn of window.__listeners) fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, () => {});
      await new Promise(r => setTimeout(r, 450));
      return {
        classified: globalThis.__agentContinueClassifyDialog(),
        routines: window.__sentMessages.filter(m => m?.type === 'ROUTINE_APPROVAL_OBSERVED').length,
        exceptions: window.__sentMessages.filter(m => m?.type === 'DIALOG_EXCEPTION').length,
      };
    }, { cSrc: classifierSrc, sSrc: contentSrc });
    assert.equal(obsCheck.classified.kind, 'none');
    assert.ok(obsCheck.routines >= 1);
    assert.equal(obsCheck.exceptions, 0);

    // 6. Long 200-turn Dot thread with 40 historical disabled Deny cards + newest active standalone card
    await page.evaluate(() => {
      document.getElementById('obs-mcp-modal')?.remove();
      const feed = document.getElementById('conversation');
      for (let i = 0; i < 120; i++) {
        const u = document.createElement('article');
        u.className = 'message-row self';
        u.setAttribute('data-message-id', `acct~dot~Msg~u${i + 2}`);
        u.innerHTML = `<div class="message-body">Prompt ${i}</div>`;
        const a = document.createElement('article');
        a.className = 'message-row';
        a.setAttribute('data-message-id', `acct~dot~Msg~a${i + 2}`);
        a.innerHTML = `<div class="message-body">Reply ${i}</div>`;
        feed.append(u, a);
        if (i < 40) {
          const hist = document.createElement('div');
          hist.className = 'hist-approval-card';
          hist.innerHTML = '<p>Allow Dot to run read_file?</p>'
            + '<button type="button" disabled>Always allow</button>'
            + '<button type="button" disabled>Deny</button>';
          feed.append(hist);
        }
      }
      const olderActive = document.createElement('div');
      olderActive.className = 'standalone-active-card';
      olderActive.innerHTML = '<p>Allow Dot to run older_tool?</p>'
        + '<button id="older-active-allow" type="button">Always allow</button>'
        + '<button type="button">Deny</button>';
      olderActive.querySelector('#older-active-allow').addEventListener('click', () => window.__clicks.push('older-active'));
      const newestActive = document.createElement('div');
      newestActive.className = 'standalone-active-card';
      newestActive.innerHTML = '<p>Allow Dot to run newest_tool?</p>'
        + '<button id="newest-active-allow" type="button">Always allow</button>'
        + '<button type="button">Deny</button>';
      newestActive.querySelector('#newest-active-allow').addEventListener('click', () => window.__clicks.push('newest-active'));
      feed.append(olderActive, newestActive);
    });
    const t0 = performance.now();
    const heavyRes = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'heavy-dot-perf' });
    const heavyMs = performance.now() - t0;
    assert.equal(heavyRes.diagnosticCode, 'auto-allowed-prompt');
    assert.equal(await page.evaluate(() => window.__clicks.at(-1)), 'newest-active',
      'newest standalone Dot card must win over older active cards and 40 historical disabled cards');
    assert.ok(heavyMs < 3000, `Heavy Dot check should stay fast (<3000ms), got ${Math.round(heavyMs)}ms`);

    // 7. Nested portal wrapper [role="dialog"] around "Always allow this tool?" must not false-block as overlappingBackdropModal
    await page.evaluate(() => {
      document.querySelectorAll('.standalone-active-card').forEach(el => el.remove());
      const wrapper = document.createElement('div');
      wrapper.id = 'radix-portal-wrapper';
      wrapper.setAttribute('role', 'dialog');
      wrapper.setAttribute('aria-modal', 'true');
      wrapper.style.cssText = 'position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;';
      const inner = document.createElement('div');
      inner.id = 'nested-always-allow-modal';
      inner.setAttribute('role', 'dialog');
      inner.setAttribute('aria-modal', 'true');
      inner.style.cssText = 'width:400px;height:200px;background:#111;color:#fff;';
      inner.innerHTML = '<h2>Always allow this tool?</h2><p>Allow future calls to this tool without asking.</p>'
        + '<button type="button">Cancel</button>'
        + '<button id="nested-always-btn" type="button">Always allow</button>';
      inner.querySelector('#nested-always-btn').addEventListener('click', () => {
        window.__clicks.push('nested-always');
        wrapper.remove();
      });
      wrapper.appendChild(inner);
      document.body.appendChild(wrapper);
    });
    const nestedRes = await page.evaluate(pageAction, { ...base, mode: 'check', runId: 'nested-modal-1' });
    assert.equal(nestedRes.diagnosticCode, 'auto-allowed-prompt', 'nested portal wrapper must not block Always allow modal');
    assert.equal(await page.evaluate(() => window.__clicks.at(-1)), 'nested-always');

    // 8. autoContinueGeneration clicks "Continue generating", and clicks "Retry" only when error banner is visible (even without composer)
    await page.evaluate(() => {
      const feed = document.getElementById('conversation');
      const healthyRegen = document.createElement('button');
      healthyRegen.id = 'healthy-regen';
      healthyRegen.type = 'button';
      healthyRegen.textContent = 'Regenerate';
      healthyRegen.addEventListener('click', () => window.__clicks.push('healthy-regen'));
      feed.appendChild(healthyRegen);
    });
    const noErrorCheck = await page.evaluate(pageAction, { ...base, mode: 'check', autoContinueGeneration: true, runId: 'gen-no-err' });
    assert.equal(noErrorCheck.status, 'ready', 'healthy Regenerate without error context must never be auto-clicked');

    await page.evaluate(() => {
      document.getElementById('healthy-regen')?.remove();
      const feed = document.getElementById('conversation');
      const contBtn = document.createElement('button');
      contBtn.id = 'continue-gen-btn';
      contBtn.type = 'button';
      contBtn.textContent = 'Continue generating';
      contBtn.addEventListener('click', () => {
        window.__clicks.push('continue-gen');
        contBtn.remove();
      });
      feed.appendChild(contBtn);
    });
    const contRes = await page.evaluate(pageAction, { ...base, mode: 'check', autoContinueGeneration: true, runId: 'gen-cont' });
    assert.equal(contRes.diagnosticCode, 'auto-continued-generation');
    assert.equal(await page.evaluate(() => window.__clicks.at(-1)), 'continue-gen');

    await page.evaluate(() => {
      document.querySelector('[data-composer-input]')?.setAttribute('hidden', '');
      const errBox = document.createElement('div');
      errBox.id = 'error-retry-box';
      errBox.setAttribute('role', 'alert');
      errBox.innerHTML = '<span>There was an error generating a response.</span><button id="err-retry-btn" type="button">Retry</button>';
      errBox.querySelector('#err-retry-btn').addEventListener('click', () => {
        window.__clicks.push('error-retry');
        errBox.remove();
        document.querySelector('[data-composer-input]')?.removeAttribute('hidden');
      });
      document.getElementById('conversation').appendChild(errBox);
    });
    const errRes = await page.evaluate(pageAction, { ...base, mode: 'check', autoContinueGeneration: true, runId: 'gen-err-retry' });
    assert.equal(errRes.diagnosticCode, 'auto-retried-error');
    assert.equal(await page.evaluate(() => window.__clicks.at(-1)), 'error-retry');

    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('background unlimitedTakeover allows >3 distinct takeover replies without pausing while still deduplicating unchanged tokens', async () => {
  const { readConfig } = await import(pathToFileURL(path.join(root, 'config.js')).href);
  const cfg = readConfig({ prompt: 'Run unlimited', autoAllow: true, autoAuthorizeTakeover: true, unlimitedTakeover: true, autoContinueGeneration: true });
  assert.equal(cfg.unlimitedTakeover, true);
  assert.equal(cfg.autoContinueGeneration, true);

  const url = 'https://chatgpt.com/dots/home';
  const listeners = { message: [], alarm: [] };
  const state = { local: {}, session: {}, alarms: new Map() };
  let tab = { id: 9, url, pendingUrl: '', title: 'Your dot', discarded: false, frozen: false, autoDiscardable: true };
  let probeHandler = async () => ({ status: 'ready', identity: 'acct~dot', assistantToken: 'acct~dot~Msg~a1', assistantCount: 1 });
  let sendHandler = async args => ({ status: 'sent', assistantToken: args.lastTakeoverToken || 'acct~dot~Msg~tk', assistantCount: 2, identity: 'acct~dot' });
  const takeoverPrompts = [];

  globalThis.chrome = {
    runtime: { id: 'ext-unlim-1', lastError: null, getURL: (p = '') => 'chrome-extension://ext-unlim-1/' + p, onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onConnect: { addListener() {} }, onMessage: { addListener(fn) { listeners.message.push(fn); } }, getManifest: () => ({}), async sendMessage() {} },
    storage: {
      local: { async get(k) { return k === undefined ? structuredClone(state.local) : Object.fromEntries((Array.isArray(k) ? k : [k]).map(x => [x, structuredClone(state.local[x])])); }, async set(o) { Object.assign(state.local, structuredClone(o)); }, async remove(k) { for (const x of Array.isArray(k) ? k : [k]) delete state.local[x]; } },
      session: { async get(k) { return k === undefined ? structuredClone(state.session) : Object.fromEntries((Array.isArray(k) ? k : [k]).map(x => [x, structuredClone(state.session[x])])); }, async set(o) { Object.assign(state.session, structuredClone(o)); }, async remove(k) { for (const x of Array.isArray(k) ? k : [k]) delete state.session[x]; }, async setAccessLevel() {} },
    },
    tabs: { async query() { return [tab]; }, async get(id) { if (id !== tab.id) throw Error('missing'); return tab; }, async sendMessage() { return {}; }, async update(_id, p) { tab = { ...tab, ...p }; return tab; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
    alarms: { async clearAll() { state.alarms.clear(); }, async clear(n) { return state.alarms.delete(n); }, async create(n, v) { state.alarms.set(n, { name: n, ...v }); }, async get(n) { return state.alarms.get(n); }, onAlarm: { addListener(fn) { listeners.alarm.push(fn); } } },
    commands: { onCommand: { addListener() {} } }, action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
    power: { requestKeepAwake() {}, releaseKeepAwake() {} },
    permissions: { async contains() { return false; } },
    scripting: {
      async executeScript({ world, args }) {
        if (world === 'MAIN') return [{ frameId: 0, result: { supported: false, dispatched: false } }];
        const arg = args?.[0];
        if (!arg) return [{ frameId: 0, result: { ok: true } }];
        if (arg.mode === 'check') return [{ frameId: 0, result: await probeHandler(arg) }];
        takeoverPrompts.push(arg);
        return [{ frameId: 0, result: await sendHandler(arg) }];
      },
    },
  };
  await import(pathToFileURL(path.join(root, 'background.js')).href + '?unlim=' + Date.now());
  const dispatch = (msg, sender = { id: 'ext-unlim-1', url: 'chrome-extension://ext-unlim-1/popup.html' }) => new Promise(resolve => listeners.message.at(-1)(msg, sender, resolve));
  const pageSender = { id: 'ext-unlim-1', frameId: 0, tab: { id: 9, url }, url };

  const startRes = await dispatch({ type: 'START', tabId: 9, targetUrl: url, config: cfg });
  assert.equal(startRes.ok, true, 'START with unlimitedTakeover must succeed: ' + (startRes.error || ''));
  for (let i = 1; i <= 5; i++) {
    probeHandler = async () => ({ status: 'busy', diagnosticCode: 'takeover-needed', takeoverAssistantToken: `acct~dot~Msg~u${i}`, assistantCount: i });
    const res = await dispatch({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
    assert.equal(res.ok, true, `takeover #${i} must succeed under unlimitedTakeover`);
    assert.equal(state.session.job.enabled, true);
    assert.equal(state.session.job.consecutiveTakeoverReplies, i);
  }
  assert.equal(takeoverPrompts.length, 5);
  assert.equal(takeoverPrompts[0].autoContinueGeneration, true);
  // Same token still deduplicates cleanly
  const dup = await dispatch({ type: 'TAKEOVER_PROMPT_OBSERVED' }, pageSender);
  assert.equal(dup.ok, true);
  assert.equal(takeoverPrompts.length, 5, 'unchanged token must still dedupe without double-replying');
});
