// Agent Continue Dialog Classifier (v3.1.0)
// Classifies dialog contexts in ChatGPT and Dot pages to detect:
// 1. Session expiry (requires re-login; auto-pauses task)
// 2. OAuth sign-in popups (requires manual user authentication; pauses task and notifies)
// 3. Unknown blocking modals (logs a diagnostic without pausing)
//
// Designed according to docs/DESIGN-v3.1.0-EXCEPTION-DIALOG-ENGINE.md
// Fail-open: any internal error returns { safe: true, kind: 'none' } so normal flow is never bricked.

(() => {
  const firstSeenMap = new WeakMap();

  function getCachedStyle(node, styleCache) {
    if (!node || typeof getComputedStyle !== 'function') return null;
    if (styleCache && typeof styleCache.get === 'function') {
      if (styleCache.has(node)) return styleCache.get(node);
      const st = getComputedStyle(node);
      styleCache.set(node, st);
      return st;
    }
    return getComputedStyle(node);
  }

  function isNodeHiddenOrClosed(node, { checkAriaHidden = false } = {}, styleCache = null) {
    if (!node) return true;
    if (node.hasAttribute?.('hidden') || node.hasAttribute?.('inert')) return true;
    if (checkAriaHidden && node.getAttribute?.('aria-hidden') === 'true') return true;
    if (node.getAttribute?.('data-state') === 'closed' || node.getAttribute?.('data-open') === 'false') return true;
    try {
      const st = getCachedStyle(node, styleCache);
      if (st && (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || st.opacity === '0')) {
        return true;
      }
    } catch {
      return true;
    }
    return false;
  }

  function hasPositiveBox(node, minWidth = 2, minHeight = 2) {
    try {
      const rect = node.getBoundingClientRect?.();
      if (rect && rect.width >= minWidth && rect.height >= minHeight) return true;
      if ((node.offsetWidth || 0) >= minWidth && (node.offsetHeight || 0) >= minHeight && (node.offsetWidth > 0 || node.offsetHeight > 0)) {
        return true;
      }
      const rects = node.getClientRects?.();
      if (rects) {
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i];
          if ((r.width >= minWidth && r.height >= minHeight) || (minWidth <= 0 && r?.width === undefined)) return true;
        }
      }
    } catch {}
    return false;
  }

  function hasVisibleDescendantOrTextRect(root, { checkAriaHidden = true, minWidth = 2, minHeight = 2, styleCache = null, maxElements = 128, maxTextNodes = 64, maxChecks = 512 } = {}) {
    const opts = { checkAriaHidden };
    const canMeasureRange = typeof document !== 'undefined' && typeof document.createRange === 'function';
    const stack = [];
    const rootKids = root?.childNodes ?? root?.children;
    if (!rootKids || !rootKids.length) return false;
    for (let i = rootKids.length - 1; i >= 0; i--) stack.push(rootKids[i]);
    let visitedElements = 0;
    let visitedTexts = 0;
    let totalChecks = 0;
    while (stack.length > 0) {
      if (++totalChecks > maxChecks) break;
      const cur = stack.pop();
      if (!cur) continue;
      if (cur.nodeType === 3) {
        if (!canMeasureRange) continue;
        if (String(cur.nodeValue || '').trim().length === 0) continue;
        if (++visitedTexts > maxTextNodes) continue;
        try {
          const range = document.createRange();
          range.selectNodeContents(cur);
          const tRect = range.getBoundingClientRect?.();
          if (tRect && tRect.width >= minWidth && tRect.height >= minHeight) return true;
        } catch {}
        continue;
      }
      if (cur.nodeType !== undefined && cur.nodeType !== 1) continue;
      if (isNodeHiddenOrClosed(cur, opts, styleCache)) continue;
      if (++visitedElements > maxElements) continue;
      if (hasPositiveBox(cur, minWidth, minHeight)) return true;
      const kids = cur.childNodes ?? cur.children;
      if (kids && kids.length) {
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
    }
    return false;
  }

  const excludedDialogAncestorSelector = 'article.message-row, [data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"], nav, aside, header, footer, [role="navigation"], [role="banner"], [data-testid*="sidebar"]';

  function isVisibleBlockingDialog(dialog, styleCache = null) {
    if (!dialog || dialog.isConnected === false) return false;
    if (dialog.closest?.(excludedDialogAncestorSelector)) {
      return false;
    }
    let dialogStyle = null;
    for (let node = dialog; node; node = node.parentElement) {
      if (isNodeHiddenOrClosed(node, { checkAriaHidden: true }, styleCache)) {
        return false;
      }
      if (node === dialog) {
        try {
          dialogStyle = getCachedStyle(node, styleCache);
          if (dialogStyle?.pointerEvents === 'none') return false;
        } catch {
          return false;
        }
      }
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return true;
    }
    if (typeof dialog.getBoundingClientRect === 'function') {
      try {
        const rect = dialog.getBoundingClientRect();
        if (rect && (rect.width < 2 || rect.height < 2)) {
          if (dialogStyle?.display === 'contents') {
            return hasVisibleDescendantOrTextRect(dialog, { checkAriaHidden: true, minWidth: 2, minHeight: 2, styleCache });
          }
          return false;
        }
      } catch {}
    }
    return true;
  }

  function resetDialogTimers() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    for (let i = 0; i < dialogs.length; i++) {
      firstSeenMap.delete(dialogs[i]);
    }
  }

  function extractButtonText(node, maxChars = 0) {
    if (!node) return '';
    if (node.nodeType === 3) return node.data ?? node.nodeValue ?? '';
    if (node.nodeType !== undefined && node.nodeType !== 1) return '';
    const tag = String(node.tagName || '').toUpperCase();
    if (['SVG', 'PATH', 'G', 'CIRCLE', 'RECT', 'LINE', 'POLYGON', 'POLYLINE', 'USE', 'IMG', 'SCRIPT', 'STYLE', 'NOSCRIPT'].includes(tag)) {
      return '';
    }
    if (node.hasAttribute?.('hidden') || node.getAttribute?.('aria-hidden') === 'true') return '';
    const childNodes = node.childNodes;
    if (childNodes && childNodes.length > 0) {
      const parts = [];
      let collected = 0;
      for (let i = 0; i < childNodes.length; i++) {
        const remaining = maxChars > 0 ? Math.max(0, maxChars - collected) : 0;
        if (maxChars > 0 && remaining === 0) break;
        const piece = extractButtonText(childNodes[i], remaining).trim();
        if (piece) {
          parts.push(piece);
          collected += piece.length + 1;
        }
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    }
    const children = node.children;
    if (children && children.length > 0) {
      const parts = [];
      let collected = 0;
      for (let i = 0; i < children.length; i++) {
        const remaining = maxChars > 0 ? Math.max(0, maxChars - collected) : 0;
        if (maxChars > 0 && remaining === 0) break;
        const piece = extractButtonText(children[i], remaining).trim();
        if (piece) {
          parts.push(piece);
          collected += piece.length + 1;
        }
      }
      if (parts.length > 0) return parts.join(' ').replace(/\s+/g, ' ').trim();
    }
    const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
    return maxChars > 0 && text.length > maxChars ? text.slice(0, maxChars) : text;
  }

  function classifyButtonText(rawInput) {
    const raw = String(rawInput ?? '').replace(/[\s✓✔☑→›↗]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 88) return null;
    const badgeNormalized = raw.replace(/^([A-D1-4])(?=[A-Z\u4e00-\u9fa5])/, '$1 ');
    const core = badgeNormalized.replace(/^(?:\(?[A-D1-4]\)?[\s.:\-]+|[A-D1-4]\s+)/i, '').trim().toLowerCase();
    if (!core) return null;

    if ([
      'deny', 'decline', 'reject', "don't allow", 'do not allow', 'never allow', 'cancel',
      'dismiss', 'skip', 'not now', 'no', 'no, thanks', 'disagree', 'block', 'abort',
      '拒绝', '不允许', '取消', '驳回', '跳过', '暂不', '稍后', '不用了', '否', '不同意', '阻止', '忽略',
    ].includes(core)) {
      return { kind: 'deny' };
    }
    if (/\b(?:don't|do\s+not|never|not\s+now|no\b|cancel|deny|decline|reject|dismiss|skip|disagree|disconnect|unlink|revoke|remove|delete|sign\s*out|log\s*out|block|abort)\b|不要|不允许|拒绝|取消|驳回|跳过|暂不|稍后|不用|不同意|断开|解除|撤销|退出|注销|删除|阻止|忽略/i.test(core)) {
      return null;
    }
    if ([
      'always allow', 'allow always', 'always approve', 'always permit', 'allow all', 'allow all tools',
      'always accept', 'trust always', 'always continue', 'yes, always allow', 'yes, always approve',
      'allow this tool for this conversation', 'allow for this conversation', 'allow tool for this conversation', 'allow for conversation',
      'allow this tool for this chat', 'allow for this chat', 'allow for this session', 'allow for this thread',
      '始终允许', '总是允许', '一直允许', '全部允许', '始终同意', '始终批准', '始终授权',
      '本会话允许此工具', '此对话允许此工具', '本对话允许此工具', '此会话允许此工具',
    ].includes(core)
      || /^(?:(?:yes,?\s+)?always\s+(?:allow|approve|permit|accept|continue)|allow\s+(?:this\s+(?:tool|action)\s+)?(?:for|in)\s+(?:this\s+)?(?:conversation|chat|session|thread)|(?:本(?:会话|对话)|此(?:对话|会话|聊天))允许|始终允许|总是允许|一直允许)\b/i.test(core)) {
      return { kind: 'always-allow' };
    }
    if ([
      'allow once', 'allow this time', 'allow this action', 'approve once', 'just once', 'only this time', 'permit once', 'yes, allow once',
      '允许一次', '仅允许一次', '本次允许', '仅此一次', '这次允许',
    ].includes(core) || /^(?:(?:yes,?\s+)?allow\s+once|allow\s+this\s+(?:time|action)|approve\s+once|允许一次|仅允许一次|本次允许)\b/i.test(core)) {
      return { kind: 'allow-once' };
    }
    if ([
      'allow', 'allow access', 'allow tool', 'allow action', 'grant access', 'grant permission',
      'authorize', 'authorize access', 'authorize app', 'reauthorize', 're-authorize',
      'agree and continue', 'accept and continue', 'confirm and continue', 'confirm and allow', 'approve tool',
      'yes, allow', 'yes, continue', 'yes, confirm', 'yes, approve', 'yes, authorize',
      'connect account', 'link account',
      '允许', '允许访问', '允许工具', '允许此工具', '授予权限', '授权', '确认授权', '同意授权', '授权并继续', '去授权', '重新授权',
      '确认允许', '确认并允许', '同意并继续', '确认并继续', '授权登录', '同意登录', '同意并登录', '去登录', '重新登录',
      '连接账号', '关联账号', '绑定账号',
    ].includes(core)
      || /^(?:allow\s+(?:access|tool|action)|grant\s+access|authorize|re-?authorize|sign\s+in\s+(?:to|with)|log\s*in\s+(?:to|with)|connect\s+(?:to|with)|continue\s+with)\s+\S+/i.test(core)
      || /^(?:允许访问|允许工具|授权给?|连接(?:到|至)|使用\s*.+\s*登录|通过\s*.+\s*登录|登录(?:到))\s*\S+/.test(core)) {
      return { kind: 'allow' };
    }
    if ([
      'approve', 'confirm', 'accept', 'agree', 'i agree', 'continue', 'proceed', 'yes',
      'sign in', 'log in', 'login', 'connect', 'reconnect', 'enable', 'turn on', 'run', 'execute',
      '批准', '确认', '接受', '同意', '我同意', '继续', '是', '是的', '确定',
      '登录', '连接', '重新连接', '启用', '开启', '运行', '执行',
    ].includes(core)) {
      return { kind: 'allow' };
    }
    return null;
  }

  function detectSessionExpired() {
    const evidence = [];
    const title = typeof document !== 'undefined' ? document.title || '' : '';
    const pathname = typeof window !== 'undefined' && window.location ? window.location.pathname || '' : '';

    if (/sign\s+in|session\s+expired|log\s+in|your\s+session/i.test(title)) {
      evidence.push('title-matches-session-expired');
    }
    if (/登录|会话已过期|重新登录/.test(title)) {
      evidence.push('title-matches-chinese-login');
    }
    if (/^\/(?:auth\/|login|signin)/i.test(pathname)) {
      evidence.push('pathname-matches-auth');
    }

    const composerEl = typeof document !== 'undefined'
      ? (document.getElementById?.('prompt-textarea')
        || document.querySelector?.('[data-composer-markdown], [role="textbox"][contenteditable="true"]'))
      : null;
    const hasComposer = Boolean(composerEl);
    const loginEl = (typeof document !== 'undefined' && (!composerEl || evidence.length > 0))
      ? document.querySelector?.('[data-testid="login-button"], form[action*="login"]')
      : null;

    if (loginEl && !composerEl) {
      evidence.push('login-form-without-composer');
    }

    const flags = [];
    if (evidence.some(item => item.startsWith('title-matches-'))) flags.push('session-expired-title');
    if (loginEl) flags.push('auth-form');
    flags.push(hasComposer ? 'composer-present' : 'no-composer');

    if (evidence.length >= 2) {
      return { safe: false, kind: 'session-expired', evidence, evidenceFlags: flags, surface: 'page', composerPresent: hasComposer, confidence: 0.9 };
    }
    if (evidence.length === 1) {
      // Fail-low rule: 1 weak signal downgrades to unknown-modal level to avoid false pauses
      return { safe: false, kind: 'unknown-modal', evidence, evidenceFlags: flags, surface: 'page', composerPresent: hasComposer, confidence: 0.6 };
    }
    return { _hasComposer: hasComposer };
  }

  function detectOAuthPopup(dialogs, isDialogVisible, hasComposerHint) {
    const evidence = [];
    const hostname = typeof window !== 'undefined' && window.location ? window.location.hostname || '' : '';
    const hasComposer = hasComposerHint !== undefined
      ? hasComposerHint
      : Boolean(typeof document !== 'undefined'
        && (document.getElementById?.('prompt-textarea')
          || document.querySelector?.('[data-composer-markdown], [role="textbox"][contenteditable="true"]')));

    if (/(?:accounts\.google\.com|login\.microsoftonline\.com|github\.com|appleid\.apple\.com)$/i.test(hostname)) {
      evidence.push(`navigated-to-oauth-host:${hostname}`);
      return { safe: false, kind: 'oauth-popup', evidence, evidenceFlags: ['popup-oauth', hasComposer ? 'composer-present' : 'no-composer'], surface: 'page', composerPresent: hasComposer, confidence: 0.95 };
    }

    for (let i = 0; i < dialogs.length; i++) {
      const dialog = dialogs[i];
      if (!isDialogVisible(dialog)) continue;

      const dialogFlags = [
        dialog.getAttribute('role') === 'alertdialog' ? 'role-alertdialog' : dialog.getAttribute('role') === 'dialog' ? 'role-dialog' : 'aria-modal',
        ...(dialog.getAttribute('aria-modal') === 'true' ? ['aria-modal'] : []),
        hasComposer ? 'composer-present' : 'no-composer',
      ];
      const text = dialog.textContent || '';
      if (/sign\s*in\s+with\s+(?:google|microsoft|apple|github|facebook)/i.test(text)
          || /使用\s*(?:Google|Apple|Microsoft|GitHub)\s*登录/i.test(text)
          || /(?:通过|使用)\s*.+\s*账号登录/i.test(text)) {
        evidence.push('dialog-contains-oauth-provider-text');
        return { safe: false, kind: 'oauth-popup', evidence, evidenceFlags: [...new Set([...dialogFlags, 'oauth-text'])], surface: 'modal', composerPresent: hasComposer, confidence: 0.85 };
      }

      const oauthLink = dialog.querySelector?.(
        'a[href*="accounts.google.com"], a[href*="login.microsoftonline.com"], a[href*="github.com/login/oauth"], a[href*="appleid.apple.com"], ' +
        'button[data-href*="accounts.google.com"], button[data-href*="login.microsoftonline.com"]'
      );
      if (oauthLink) {
        evidence.push('dialog-contains-oauth-link');
        return { safe: false, kind: 'oauth-popup', evidence, evidenceFlags: [...new Set([...dialogFlags, 'external-oauth-link'])], surface: 'modal', composerPresent: hasComposer, confidence: 0.9 };
      }
    }

    return null;
  }

  function detectUnknownModal(dialogs, hasComposerHint) {
    if (!dialogs.length) return null;

    const hasComposer = hasComposerHint !== undefined
      ? hasComposerHint
      : Boolean(document.getElementById?.('prompt-textarea')
        || document.querySelector?.('[data-composer-markdown], [role="textbox"][contenteditable="true"]'));
    const isDot = typeof window !== 'undefined' && typeof window.location?.pathname === 'string' && window.location.pathname.includes('/dots/');
    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    let recheckAfterMs = Infinity;

    for (let i = 0; i < dialogs.length; i++) {
      const dialog = dialogs[i];
      if (!String(dialog.textContent || '').trim()
          && !dialog.querySelector?.('button, [role="button"], [role="option"], [role="radio"], input, textarea, select, [contenteditable="true"], [role="textbox"], a, label, iframe, img[alt], svg, canvas')) {
        firstSeenMap.delete(dialog);
        continue;
      }

      // Check if dialog contains an allow-family option button
      const buttons = dialog.querySelectorAll?.('button, [role="button"], [role="option"], [role="radio"], [role="menuitem"], a, label');
      let hasAllowButton = false;
      if (buttons) {
        for (let j = 0; j < buttons.length; j++) {
          const btnEl = buttons[j];
          let btnTxt = extractButtonText(btnEl);
          if (!btnTxt && btnEl.matches?.('button, [role="button"], [role="option"], [role="radio"], [role="menuitem"]')) {
            btnTxt = String(btnEl.getAttribute?.('aria-label') || '').trim();
          }
          const btnInfo = classifyButtonText(btnTxt);
          if (btnInfo && btnInfo.kind !== 'deny') {
            hasAllowButton = true;
            break;
          }
        }
      }
      const dlgText = String(dialog.textContent || '').replace(/\s+/g, ' ').trim();
      const hasCaptchaOrSessionText = /(?:recaptcha|hcaptcha|turnstile|captcha|verify\s+you\s+are\s+human|人机验证|图形验证码|\bsession\s+expired\b|会话已过期)/i.test(dlgText);
      const hasSensitiveWidget = Boolean(dialog.querySelector?.(
        'input[type="password"], input[autocomplete="one-time-code"], iframe[src*="captcha" i], iframe[src*="turnstile" i], iframe[src*="hcaptcha" i], iframe[src*="recaptcha" i]'
      ));

      if (hasAllowButton && !hasCaptchaOrSessionText && !hasSensitiveWidget) {
        firstSeenMap.delete(dialog);
        continue;
      }

      // Routine tool-permission confirmation dialogs (including second-step
      // "Always allow this tool? / Allow future calls to this tool without asking.")
      // must never be misclassified as unknown-modal, even with longer MCP payloads.
      const visibleDlgText = extractButtonText(dialog, 4000);
      if (visibleDlgText
          && /(?:\balways\s+allow\s+(?:this\s+(?:tool|action|command|server)|future\s+calls)\b|\ballow\s+future\s+calls\s+to\s+(?:this|the)\s+tool\b|\ballow\s+(?:chatgpt|dot)\s+to\b|\ballow\s+(?:upload|download)\s+(?:to|from)\b|\bwants\s+to\s+(?:use|call|run|access|search|read|write|execute|connect|open|view|edit|send|create|update|delete)\b|\bpermission\s+to\s+(?:use|run|access|connect|read|write|execute)\b|\bconfirm\s+(?:this\s+)?(?:tool|command|action)\b|允许未来调用(?:此|该)?工具|始终允许(?:此|该)?(?:工具|操作|命令)|允许\s*(?:chatgpt|dot)\s*(?:使用|访问|调用|运行|执行))/i.test(visibleDlgText)
          && !hasCaptchaOrSessionText && !hasSensitiveWidget) {
        firstSeenMap.delete(dialog);
        continue;
      }

      if (isDot) {
        if (/(?:sign-in request|take over browser|your dot has control|give control back|return control|接管浏览器|登录请求|归还控制权|交回控制权)/i.test(dlgText)
            && !/(?:recaptcha|hcaptcha|turnstile|captcha|verify you are human|人机验证|图形验证码)/i.test(dlgText)) {
          firstSeenMap.delete(dialog);
          continue;
        }
      }
      if (dialog.querySelector?.('[data-composer-input], [data-composer-markdown], #prompt-textarea, [role="textbox"][contenteditable="true"]')
          && !/(?:sign\s*in|log\s*in|session\s*expired|oauth|recaptcha|hcaptcha|turnstile|captcha|verify\s+you\s+are\s+human|登录|会话已过期|人机验证)/i.test(dialog.textContent || '')) {
        firstSeenMap.delete(dialog);
        continue;
      }
      // Non-modal anchored popovers (Radix / Floating UI / Base UI model pickers,
      // workspace/tool popovers) render role="dialog" without aria-modal="true"
      // alongside the active composer.
      const hasDialogAttr = (el, attr) => typeof el?.hasAttribute === 'function' ? el.hasAttribute(attr) : el?.getAttribute?.(attr) != null;
      const isAnchoredPopover = hasDialogAttr(dialog, 'data-side')
        || hasDialogAttr(dialog, 'data-placement')
        || hasDialogAttr(dialog, 'data-align')
        || hasDialogAttr(dialog, 'data-floating-ui-focusable')
        || hasDialogAttr(dialog, 'data-radix-popover-content')
        || hasDialogAttr(dialog, 'data-radix-menu-content')
        || Boolean(dialog.closest?.('[data-radix-popper-content-wrapper], [data-popover], [data-positioner]'));
      if (hasComposer
          && dialog.getAttribute('role') === 'dialog'
          && dialog.getAttribute('aria-modal') !== 'true'
          && isAnchoredPopover
          && !hasCaptchaOrSessionText
          && !hasSensitiveWidget
          && !/(?:sign\s*in|log\s*in|oauth|登录|授权登录)/i.test(dlgText)) {
        firstSeenMap.delete(dialog);
        continue;
      }

      const firstSeen = firstSeenMap.get(dialog) ?? now;
      firstSeenMap.set(dialog, firstSeen);
      const remaining = Math.ceil(5000 - (now - firstSeen));
      if (remaining <= 0) {
        const flags = [
          dialog.getAttribute('role') === 'alertdialog' ? 'role-alertdialog' : 'role-dialog',
          ...(dialog.getAttribute('aria-modal') === 'true' ? ['aria-modal'] : []),
          hasComposer ? 'composer-present' : 'no-composer',
        ];
        return {
          safe: false,
          kind: 'unknown-modal',
          evidence: ['unrecognized-modal-persisted-over-5s'],
          evidenceFlags: [...new Set(flags)],
          surface: 'modal',
          composerPresent: hasComposer,
          confidence: 0.7,
        };
      }
      recheckAfterMs = Math.min(recheckAfterMs, remaining);
    }

    return Number.isFinite(recheckAfterMs)
      ? { safe: true, kind: 'none', evidence: [], confidence: 1.0, recheckAfterMs }
      : null;
  }

  function classifyDialogContext(options) {
    try {
      if (options?.reset === true) {
        resetDialogTimers();
      }
      const styleCache = new WeakMap();
      const dialogVisibleCache = new WeakMap();
      const isDialogVisible = dialog => {
        if (!dialog) return false;
        if (dialogVisibleCache.has(dialog)) return dialogVisibleCache.get(dialog);
        const res = isVisibleBlockingDialog(dialog, styleCache);
        dialogVisibleCache.set(dialog, res);
        return res;
      };
      const dialogs = typeof document !== 'undefined'
        ? document.querySelectorAll?.('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]') ?? []
        : [];
      const visibleRoleDialogs = [];
      for (const dialog of dialogs) {
        const role = dialog.getAttribute('role');
        if (role !== 'dialog' && role !== 'alertdialog') continue;
        if (isDialogVisible(dialog)) visibleRoleDialogs.push(dialog);
        else firstSeenMap.delete(dialog);
      }

      const sessionCtx = detectSessionExpired();
      if (sessionCtx && sessionCtx.safe === false) return sessionCtx;
      const hasComposerHint = sessionCtx?._hasComposer;

      const oauthCtx = detectOAuthPopup(dialogs, isDialogVisible, hasComposerHint);
      if (oauthCtx) return oauthCtx;

      const unknownCtx = detectUnknownModal(visibleRoleDialogs, hasComposerHint);
      if (unknownCtx) return unknownCtx;

      return { safe: true, kind: 'none', evidence: [], confidence: 1.0 };
    } catch {
      return { safe: true, kind: 'none', evidence: ['classifier-error'], confidence: 0 };
    }
  }

  globalThis.__agentContinueClassifyDialog = classifyDialogContext;
  globalThis.__agentContinueFirstSeenMap = firstSeenMap;
  globalThis.__agentContinueClassifyButtonText = classifyButtonText;
  globalThis.__agentContinueResetDialogTimers = resetDialogTimers;
})();
