// Agent Continue Content Script
// Observes dialog exceptions, routine tool approvals, and takeover requests.

(() => {
  const runtimeId = typeof chrome !== 'undefined' && chrome.runtime?.id ? chrome.runtime.id : 'default';
  if (globalThis.__agentContinueContentRuntimeId === runtimeId) return;
  globalThis.__agentContinueContentRuntimeId = runtimeId;

  const runClassifyDialogContext = options => (globalThis.__agentContinueClassifyDialog ?? (() => ({ safe: true, kind: 'none', evidence: [], confidence: 1.0 })))(options);
  const safeSendMessage = async msg => {
    try {
      return (await chrome.runtime.sendMessage(msg)) ?? null;
    } catch {
      return null;
    }
  };
  const scheduleTimer = globalThis.setTimeout.bind(globalThis);
  const clearScheduledTimer = globalThis.clearTimeout.bind(globalThis);
  const scheduleIdle = typeof globalThis.requestIdleCallback === 'function'
    ? (fn, opts) => globalThis.requestIdleCallback(fn, opts)
    : fn => scheduleTimer(fn, 0);

  let lastScrollAt = 0;
  try {
    const markScrollActive = () => { lastScrollAt = Date.now(); };
    window.addEventListener('scroll', markScrollActive, { passive: true, capture: true });
    window.addEventListener('wheel', markScrollActive, { passive: true, capture: true });
  } catch {}

  const authOrLoginCardPattern = /\b(?:sign\s*in|log\s*in|login|oauth|re-?authorize|authorize\s+(?:app|with)|connect\s+(?:account|your)|link\s+account|password|2fa)\b|登录|授权登录|同意登录|连接账号|关联账号|绑定账号|密码/i;
  const toolPromptPattern = /\b(?:always\s+allow|allow\s+once|allow\s+(?:this\s+(?:tool|action)\s+)?(?:for|in)\s+(?:this\s+)?(?:conversation|chat|session|thread)|allow\s+(?:chatgpt|dot)\s+to|allow\s+(?:upload|download)|wants\s+to\s+(?:use|call|run|access|read|write|execute|connect)|permission\s+to\s+(?:use|run|access|connect|read|write|execute)|confirm\s+(?:this\s+)?(?:tool|command|action)|allow\s+this\s+time|approve|always\s+approve|allow)\b|始终允许|总是允许|允许一次|允许|本(?:会话|对话)允许|此(?:对话|会话|聊天)允许/i;
  const closedSignInCardPattern = /\bsign[\s-]?in\s+request\s+(?:closed|completed|canceled|cancelled|dismissed|done)\b|登录请求\s*(?:已关闭|已完成|已取消|已结束)/i;
  const stripClosedSignInLines = value => String(value ?? '').split(/\r?\n/).filter(line => !closedSignInCardPattern.test(line)).join('\n');
  const takeoverRequestPattern = /把控制权交回|交回控制权|归还控制权|请.*完成(?:GitHub|OAuth|页面|登录|授权|两步验证|2FA|验证).*交回|请.*手动登录|请.*接管.*登录|完成授权并|请回复.*授权|接管浏览器|请求接管|需要(?:你|您)?接管|请(?:你|您)?(?:先|帮忙)?(?:接管|登录|授权)|请确认我(?:可以|是否|能否)|请确认(?:后|能否|是否可)|请确认.*(?:接受|继续|执行|提交|推送|安装|配置|运行|操作|处理|clone|PR)|需要(?:你|您)?确认(?:我)?(?:可以|是否|能否)|是否(?:允许|同意|需要)我|请.{0,12}(?:提供|输入|完成).{0,12}(?:两步验证|2FA|验证码|口令)|需要(?:你|您)?.{0,12}(?:提供|输入|完成|确认).{0,12}(?:两步验证|2FA|验证码|口令)|登录请求(?!\s*(?:已关闭|已完成|已取消|已结束))|请先完成.{0,16}(?:登录|授权|验证|2FA)|需要(?:你|您)?手动完成.{0,16}(?:登录|授权|验证|2FA)|\b(?:give|hand)\s+(?:me\s+)?control\s+back\b|\bhand\s+back\s+control\b|\breturn\s+(?:browser\s+)?control\b|\btake\s+over\s+(?:the\s+)?browser\b|\btake\s+over\s+and\s+(?:sign\s+in|log\s+in|authenticate|verify)\b|\b(?:please\s+confirm|confirm)\s+(?:that\s+)?(?:I\s+can|I\s+may|I\s+should|whether\s+I|if\s+I|before\s+I|to\s+proceed)\b|\b(?:should|shall|may)\s+I\s+(?:proceed|continue|accept|push|open|create|submit|install|run|clone|merge)\b|\bawaiting\s+your\s+(?:confirmation|approval|go-ahead)\b|\b(?:please|could\s+you|need\s+you\s+to)\s+(?:[\w'-]+\s+){0,4}(?:take\s+over|sign\s+in|log\s+in|2fa|two-factor|verification\s+code|one-time\s+code)\b|\b(?:sign\s+in|log\s+in)\s+to\s+[a-z0-9.-]+\b|\bsign[\s-]?in\s+request\b(?!\s*(?:closed|completed|canceled|cancelled|dismissed|done))|\byour\s+dot\s+(?:needs|wants)\s+you\s+to\s+(?:sign\s+in|log\s+in|take\s+over|verify)\b|\bcomplete\s+(?:the\s+)?(?:sign[\s-]?in|log[\s-]?in|login|authentication|authorization|2fa|two-factor).*(?:control|continue|proceed)\b/i;
  const dotSignInModalPattern = /\bsign[\s-]?in\s+request\b(?!\s*(?:closed|completed|canceled|cancelled|dismissed|done))|\btake\s+over\s+(?:the\s+)?browser\b|登录请求(?!\s*(?:已关闭|已完成|已取消|已结束))|接管浏览器|请求接管/i;
  const signInCardTextPattern = /\b(?:sign\s*in|log\s*in)\s+to\s+[a-z0-9.-]+\b|\bsign[\s-]?in\s+request\b(?!\s*(?:closed|completed|canceled|cancelled|dismissed|done))|\b(?:accounts\.google\.com|login\.microsoftonline\.com|github\.com|appleid\.apple\.com)\b|登录请求(?!\s*(?:已关闭|已完成|已取消|已结束))|接管浏览器|请求接管/i;
  const signInButtonPattern = /^(?:sign\s*in|log\s*in|login|authorize|re-?authorize|connect\s+account|take\s+over|give\s+control\s+back|hand\s+(?:control\s+)?back|return\s+control|登录|去登录|授权登录|同意并登录|接管|交回控制权|归还控制权)$/i;
  const captchaPattern = /\b(?:captcha|recaptcha|hcaptcha|turnstile|altcha|verify\s+you\s+are\s+human)\b|人机验证|图形验证码/i;
  const overlaySelector = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
  const sidebarSelector = 'nav, aside, [role="navigation"], [data-testid*="sidebar"]';
  const stopControlSelector = 'button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]';
  const pauseControlSelector = 'button[aria-label*="Resume" i], button[aria-label*="Pause" i], button[aria-label*="继续" i], button[aria-label*="暂停" i], [data-testid*="resume" i], [data-testid*="pause" i], [data-testid*="paused" i]';
  const takeoverIdleSendSelector = 'button[data-testid="send-button"], button[data-testid="composer-submit-button"], button[data-testid="fruitjuice-send-button"], button[aria-label="Send prompt"], button[aria-label="Send message"], button[aria-label="Send"], button[aria-label="发送提示"], button[aria-label="发送消息"], button[aria-label="发送"], button[type="submit"]:not([aria-label*="feedback" i]):not([aria-label*="反馈"])';
  const isDotPage = () => typeof window !== 'undefined' && typeof window.location?.pathname === 'string' && window.location.pathname.startsWith('/dots/');
  const getEditorSelector = () => (isDotPage()
    ? '[data-composer-input] [contenteditable="true"][role="textbox"][aria-label="Message"], [contenteditable="true"][role="textbox"][data-composer-markdown], [data-composer-input] [contenteditable="true"], [data-composer-markdown][contenteditable="true"]'
    : '#prompt-textarea, form[data-chatgpt-composer] .ProseMirror[contenteditable="true"], .ProseMirror[contenteditable="true"]');
  const dotCardTokenMap = new WeakMap();
  const trackedDotCardNodes = new Set();

  const userTurnSelector = 'article.message-row.self, [data-message-author-role="user"], article.self, [data-chatgpt-search-unit-key$=":user"]';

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

  function isNodeHiddenOrClosed(node, styleCache = null) {
    if (!node) return true;
    if (node.hasAttribute?.('hidden') || node.hasAttribute?.('inert')) return true;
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

  function hasPositiveElementBox(node) {
    try {
      const rect = node.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) return true;
      if (node.offsetWidth > 0 || node.offsetHeight > 0) return true;
      const rects = node.getClientRects?.();
      if (rects) {
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i];
          if ((r.width > 0 && r.height > 0) || r?.width === undefined) return true;
        }
      }
    } catch {}
    return false;
  }

  function hasVisibleContentsDescendant(el, styleCache = null, maxElements = 96, maxTextNodes = 48, maxChecks = 384) {
    const canMeasureRange = typeof document !== 'undefined' && typeof document.createRange === 'function';
    const rootKids = el?.childNodes ?? el?.children;
    if (!rootKids || !rootKids.length) return false;
    const stack = [];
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
          if (tRect && tRect.width > 0 && tRect.height > 0) return true;
        } catch {}
        continue;
      }
      if (cur.nodeType !== undefined && cur.nodeType !== 1) continue;
      if (isNodeHiddenOrClosed(cur, styleCache)) continue;
      if (++visitedElements > maxElements) continue;
      if (hasPositiveElementBox(cur)) return true;
      const kids = cur.childNodes ?? cur.children;
      if (kids && kids.length) {
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      }
    }
    return false;
  }

  function isElementVisible(el, styleCache = null) {
    if (!el || el.isConnected === false) return false;
    for (let node = el; node; node = node.parentElement) {
      if (isNodeHiddenOrClosed(node, styleCache)) return false;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
    if (typeof el.getBoundingClientRect === 'function') {
      if (hasPositiveElementBox(el)) return true;
      try {
        if (getCachedStyle(el, styleCache)?.display === 'contents') {
          return hasVisibleContentsDescendant(el, styleCache);
        }
      } catch {}
      return false;
    }
    return true;
  }

  function hasFixedAncestor(el, styleCache = null) {
    for (let node = el?.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      try {
        if (getCachedStyle(node, styleCache)?.position === 'fixed') return true;
      } catch {}
    }
    return false;
  }

  function resolveMainEditor(styleCache = null) {
    const rawEditors = [...document.querySelectorAll(getEditorSelector())];
    const editors = [...new Set(rawEditors.filter(el => !el.closest?.(sidebarSelector) && isElementVisible(el, styleCache)))];
    if (!editors.length) return { editor: null, allEditors: editors };
    if (editors.length === 1) {
      const only = editors[0];
      if (only.closest?.(overlaySelector) && rawEditors.some(el => !el.closest?.(overlaySelector))) {
        return { editor: null, allEditors: editors };
      }
      return { editor: only, allEditors: editors };
    }
    let pool = editors.filter(el => !el.closest?.(overlaySelector));
    if (pool.length > 1) {
      const inMain = pool.filter(el => el.closest?.('main'));
      if (inMain.length === 1) pool = inMain;
    }
    if (pool.length > 1) {
      const nonFixed = pool.filter(el => !hasFixedAncestor(el, styleCache));
      if (nonFixed.length === 1) pool = nonFixed;
    }
    if (pool.length !== 1) return { editor: null, allEditors: editors };
    return { editor: pool[0], allEditors: editors };
  }

  function getOverlayContext(styleCache = null) {
    const { editor: mainEditor, allEditors } = resolveMainEditor(styleCache);
    const roots = [];
    if (mainEditor && allEditors.length > 1) {
      for (const candidate of allEditors) {
        if (candidate === mainEditor) continue;
        let top = candidate;
        let parent = top.parentElement;
        while (parent && parent !== document.body && parent !== document.documentElement && !parent.contains(mainEditor)) {
          top = parent;
          parent = top.parentElement;
        }
        if (top && !top.contains(mainEditor) && !roots.includes(top)) roots.push(top);
      }
    }
    return { mainEditor, overlayRoots: roots };
  }

  const isInOverlay = (el, overlayRoots) => Boolean(el?.closest?.(overlaySelector) || (overlayRoots.length > 0 && overlayRoots.some(root => root.contains(el))));

  function isVisibleNonOverlay(el, { allowOverlay = false, allowSidebar = false, overlayRoots = null, styleCache = null } = {}) {
    if (!el || el.isConnected === false) return false;
    if (!allowSidebar && el.closest?.(sidebarSelector)) return false;
    if (!allowOverlay && isInOverlay(el, overlayRoots ?? getOverlayContext(styleCache).overlayRoots)) return false;
    return isElementVisible(el, styleCache);
  }

  function getDedupedUserTurns(overlayRoots) {
    const raw = document.querySelectorAll(userTurnSelector);
    const nodes = [];
    const seen = new Set();
    const skipSelector = sidebarSelector + ', [hidden], [inert]';
    for (let i = 0; i < raw.length; i++) {
      const el = raw[i];
      if (el.closest?.(skipSelector) || isInOverlay(el, overlayRoots)) continue;
      const target = el.querySelector?.('.message-body') || el;
      if (!seen.has(target) && !target.closest?.(skipSelector) && !isInOverlay(target, overlayRoots)) {
        seen.add(target);
        nodes.push(target);
      }
    }
    return nodes;
  }

  function getLastUserTurn(overlayRoots) {
    const raw = document.querySelectorAll(userTurnSelector);
    const skipSelector = sidebarSelector + ', [hidden], [inert]';
    for (let i = raw.length - 1; i >= 0; i--) {
      const el = raw[i];
      if (el.closest?.(skipSelector) || isInOverlay(el, overlayRoots)) continue;
      const target = el.querySelector?.('.message-body') || el;
      if (!target.closest?.(skipSelector) && !isInOverlay(target, overlayRoots)) return target;
    }
    return null;
  }

  function readButtonText(node) {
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
      for (let i = 0; i < childNodes.length; i++) {
        const piece = readButtonText(childNodes[i]).trim();
        if (piece) parts.push(piece);
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    }
    return String(node.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function hasUnansweredRoutineToolCard(overlayRoots, styleCache) {
    if (!document.body) return { found: false };
    const nowMs = Date.now();
    const rawDialogs = document.querySelectorAll(overlaySelector);
    const dialogs = [];
    for (let i = 0; i < rawDialogs.length; i++) {
      const d = rawDialogs[i];
      if (isVisibleNonOverlay(d, { allowOverlay: true, overlayRoots, styleCache })) dialogs.push(d);
    }
    const dialogSet = new Set(dialogs);
    const rawTurns = document.querySelectorAll('article.message-row:not(.self), [data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"][data-chatgpt-search-message-ids]');
    const recentTurns = [];
    for (let i = rawTurns.length - 1; i >= 0 && recentTurns.length < 2; i--) {
      const el = rawTurns[i];
      if (isVisibleNonOverlay(el, { overlayRoots, styleCache })) recentTurns.unshift(el);
    }
    const inlineRoots = [];
    const controlSel = 'button, [role="button"], [role="option"], [role="radio"]';
    const excludedRoot = '[data-message-author-role="user"], article.message-row.self, article.self, pre, code, nav, header, aside, footer, [role="navigation"], [role="banner"], [data-testid*="sidebar"]';
    const denyButtonPattern = /^(?:deny|decline|reject|don't allow|do not allow|never allow|拒绝|不允许|驳回)$/i;
    const allButtons = document.querySelectorAll(controlSel);
    for (let i = 0; i < allButtons.length; i++) {
      const btn = allButtons[i];
      if (!btn?.isConnected || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.childElementCount > 4) continue;
      const t = readButtonText(btn);
      if (!t || t.length > 40 || !denyButtonPattern.test(t)) continue;
      if (btn.closest?.(excludedRoot)) continue;
      if (!isVisibleNonOverlay(btn, { overlayRoots, styleCache })) continue;
      let curr = btn.parentElement;
      for (let depth = 0; depth < 6 && curr && curr !== document.body && curr !== document.documentElement; depth++, curr = curr.parentElement) {
        if (curr.getAttribute('aria-hidden') === 'true' || curr.closest?.(excludedRoot)) break;
        const len = (curr.textContent || '').length;
        if (len > 4000) break;
        if (!isVisibleNonOverlay(curr, { overlayRoots, styleCache })) break;
        if (curr.querySelectorAll('article.message-row, [data-message-author-role]').length > 1) break;
        if (toolPromptPattern.test(curr.textContent?.slice(0, 4000) || '')) {
          inlineRoots.push(curr);
          break;
        }
      }
    }
    const getAllowedTimestamp = node => {
      if (!node) return 0;
      const direct = Number(node.getAttribute?.('data-agent-continue-allowed') || 0);
      const ancestor = Number(node.closest?.('[data-agent-continue-allowed]')?.getAttribute?.('data-agent-continue-allowed') || 0);
      return Math.max(Number.isFinite(direct) ? direct : 0, Number.isFinite(ancestor) ? ancestor : 0);
    };
    const roots = [...dialogs, ...recentTurns, ...inlineRoots];
    let minRecheckMs = Infinity;
    for (let r = 0; r < roots.length; r++) {
      const root = roots[r];
      const fromDialog = dialogSet.has(root);
      if (root.getAttribute('aria-hidden') === 'true' || !isVisibleNonOverlay(root, { allowOverlay: fromDialog, overlayRoots, styleCache })) continue;
      let buttons;
      try { buttons = root.querySelectorAll(controlSel); } catch { continue; }
      if (!buttons.length) continue;
      let sawAllow = false;
      let sawDeny = false;
      let sawCompleted = false;
      let sawAuth = false;
      for (let i = 0; i < buttons.length; i++) {
        const el = buttons[i];
        // O(1) fast rejection before visibility/layout work.
        if (el.childElementCount > 4) continue;
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        const rawTxt = String(el.textContent || '');
        let txt = readButtonText(el);
        if (!txt) txt = String(el.getAttribute?.('aria-label') || '').trim();
        if (!txt || txt.length > 88) continue;
        const isCompletedAttr = ['aria-checked', 'aria-pressed', 'aria-selected'].some(a => el.getAttribute(a) === 'true')
          || ['checked', 'selected', 'active'].includes(el.getAttribute('data-state'))
          || /[✓✔☑]/.test(rawTxt);
        const core = txt.replace(/[\s✓✔☑→›↗]+$/g, '').replace(/^(?:\(?[A-D1-4]\)?[\s.:\-]+|[A-D1-4]\s+)/i, '').trim();
        const isAuthBtn = authOrLoginCardPattern.test(core);
        const isDenyBtn = !isAuthBtn && /^(?:deny|decline|reject|don't allow|do not allow|never allow|cancel|拒绝|不允许|取消|驳回)$/i.test(core);
        const isAllowBtn = !isAuthBtn && !isDenyBtn && /^(?:(?:yes,?\s+)?always\s+(?:allow|approve|permit|accept|continue)(?:\s+\S.*)?|allow\s+(?:once|this\s+(?:time|action)|always|all(?:\s+tools)?|tool|action|access)|allow\s+(?:this\s+(?:tool|action)\s+)?(?:for|in)\s+(?:this\s+)?(?:conversation|chat|session|thread)|yes,?\s+(?:allow(?:\s+once)?|approve|confirm)|confirm\s+and\s+allow|allow|approve(?:\s+tool)?|confirm|始终允许.*|总是允许.*|一直允许.*|允许一次|本次允许|允许(?:访问|工具|此工具)?|批准|确认(?:允许|并允许)?|本(?:会话|对话)允许.*|此(?:对话|会话|聊天)允许.*)$/i.test(core);
        if (!isCompletedAttr && !isAuthBtn && !isDenyBtn && !isAllowBtn) continue;
        if (!isVisibleNonOverlay(el, { allowOverlay: fromDialog, overlayRoots, styleCache })) continue;
        if (isCompletedAttr) {
          sawCompleted = true;
          continue;
        }
        if (isAuthBtn) { sawAuth = true; break; }
        if (isDenyBtn) {
          sawDeny = true;
        } else if (isAllowBtn) {
          const allowedAt = Math.max(getAllowedTimestamp(el), Number(root.getAttribute?.('data-agent-continue-allowed') || 0));
          const remainingCooldown = allowedAt > 0 ? 4000 - (nowMs - allowedAt) : 0;
          if (remainingCooldown > 0) {
            minRecheckMs = Math.min(minRecheckMs, remainingCooldown);
          } else {
            sawAllow = true;
          }
        }
      }
      if (!sawAuth && !sawCompleted && sawAllow && (sawDeny || toolPromptPattern.test(root.textContent?.slice(0, 4000) || ''))) {
        return { found: true };
      }
    }
    return Number.isFinite(minRecheckMs)
      ? { found: false, recheckAfterMs: Math.max(250, Math.ceil(minRecheckMs) + 50) }
      : { found: false };
  }

  function pruneTrackedCardTokens(overlayRoots, styleCache) {
    for (const node of [...trackedDotCardNodes]) {
      const isDlg = node?.matches?.(overlaySelector);
      const stillVisible = Boolean(
        node?.isConnected
        && isVisibleNonOverlay(node, { allowOverlay: isDlg, overlayRoots, styleCache })
        && !node.closest?.(sidebarSelector)
        && !closedSignInCardPattern.test(node.textContent || '')
      );
      if (!stillVisible) {
        const prev = dotCardTokenMap.get(node);
        if (prev && prev.visible) {
          dotCardTokenMap.set(node, { ...prev, visible: false });
        }
        trackedDotCardNodes.delete(node);
      }
    }
  }

  function resolveCardToken(node, textKey, userCount) {
    const prev = dotCardTokenMap.get(node);
    if (prev && prev.visible === true && prev.textKey === textKey) {
      trackedDotCardNodes.add(node);
      return prev.token;
    }
    const token = `card:${userCount}:` + textKey;
    dotCardTokenMap.set(node, { visible: true, textKey, userCount, token });
    trackedDotCardNodes.add(node);
    return token;
  }

  function findDotSignInCardToken(overlayRoots, styleCache) {
    if (!document.body) return null;
    pruneTrackedCardTokens(overlayRoots, styleCache);
    const dotPage = isDotPage();
    let cachedUserStats = null;
    const getUserStats = () => {
      if (cachedUserStats) return cachedUserStats;
      const userTurns = dotPage ? getDedupedUserTurns(overlayRoots) : [];
      cachedUserStats = {
        lastUserTurn: userTurns.length ? userTurns[userTurns.length - 1] : null,
        userCount: userTurns.length,
      };
      return cachedUserStats;
    };
    if (dotPage) {
      const rawDialogs = document.querySelectorAll(overlaySelector);
      for (let i = 0; i < rawDialogs.length; i++) {
        const dlg = rawDialogs[i];
        if (!isVisibleNonOverlay(dlg, { allowOverlay: true, overlayRoots, styleCache })) continue;
        const dlgText = stripClosedSignInLines((dlg.innerText ?? dlg.textContent ?? '').trim());
        if (dlgText && dotSignInModalPattern.test(dlgText) && !captchaPattern.test(dlgText)) {
          const { userCount } = getUserStats();
          return {
            token: resolveCardToken(dlg, dlgText.replace(/\s+/g, ' ').trim().slice(0, 120), userCount),
            isModal: true,
          };
        }
      }
    }
    const handbackPattern = /^(?:give\s+control\s+back|hand\s+(?:control\s+)?back|return\s+control|交回控制权|归还控制权)$/i;
    const controlBtns = document.querySelectorAll('button, [role="button"]');
    const handbackBtns = [];
    const signInBtns = [];
    for (let i = 0; i < controlBtns.length; i++) {
      const btn = controlBtns[i];
      if (!btn?.isConnected || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.childElementCount > 4) continue;
      const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 48) continue;
      const isHandback = handbackPattern.test(txt);
      const isSignIn = dotPage && signInButtonPattern.test(txt);
      if (!isHandback && !isSignIn) continue;
      if (!isVisibleNonOverlay(btn, { overlayRoots, styleCache })) continue;
      if (isHandback) handbackBtns.push({ btn, txt });
      if (isSignIn) signInBtns.push(btn);
    }
    if (handbackBtns.length === 1) {
      return { token: 'handover:' + handbackBtns[0].txt, isModal: false };
    }
    if (!dotPage || !signInBtns.length) return null;
    for (let i = 0; i < signInBtns.length; i++) {
      const btn = signInBtns[i];
      let curr = btn.parentElement;
      for (let depth = 0; depth < 8 && curr && curr !== document.body && curr !== document.documentElement; depth++, curr = curr.parentElement) {
        if (!isVisibleNonOverlay(curr, { overlayRoots, styleCache })) break;
        const rawCurrText = curr.innerText ?? curr.textContent ?? '';
        const cardText = stripClosedSignInLines(rawCurrText).trim();
        if (!cardText || cardText.length > 1500) break;
        if (curr.querySelectorAll('article.message-row, [data-message-author-role], [role="textbox"]').length > 1) break;
        if (closedSignInCardPattern.test(rawCurrText)) break;
        if (signInCardTextPattern.test(cardText) && !captchaPattern.test(cardText)) {
          const { lastUserTurn, userCount } = getUserStats();
          if (lastUserTurn && typeof curr.compareDocumentPosition === 'function' && typeof Node !== 'undefined'
              && (curr.compareDocumentPosition(lastUserTurn) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY))) {
            break;
          }
          return {
            token: resolveCardToken(curr, cardText.replace(/\s+/g, ' ').trim().slice(0, 120), userCount),
            isModal: true,
          };
        }
      }
    }
    return null;
  }

  function hasAnyVisibleControl(selector, overlayRoots, styleCache) {
    const nodes = document.querySelectorAll(selector);
    for (let i = 0; i < nodes.length; i++) {
      if (isVisibleNonOverlay(nodes[i], { overlayRoots, styleCache })) return true;
    }
    return false;
  }

  function isIdleForTakeover(overlayRoots, mainEditor, styleCache) {
    if (hasAnyVisibleControl(stopControlSelector, overlayRoots, styleCache)) {
      return false;
    }
    const dotPage = isDotPage();
    if (!dotPage) {
      if (hasAnyVisibleControl('.typing-indicator, ' + pauseControlSelector, overlayRoots, styleCache)) {
        return false;
      }
      return true;
    }
    if (!hasAnyVisibleControl('.typing-indicator', overlayRoots, styleCache)) return true;
    const editorEl = mainEditor === undefined ? resolveMainEditor(styleCache).editor : mainEditor;
    const mainComposer = editorEl?.closest?.('[data-composer-root]')
      || editorEl?.closest?.('form')
      || editorEl?.closest?.('[data-composer-body]')
      || editorEl?.closest?.('[data-composer-footer-responsive]')
      || editorEl?.parentElement;
    if (!editorEl
        || !mainComposer
        || mainComposer === document.body
        || mainComposer === document.documentElement
        || isInOverlay(mainComposer, overlayRoots)
        || !isElementVisible(mainComposer, styleCache)) {
      return false;
    }
    const sendBtns = mainComposer.querySelectorAll(takeoverIdleSendSelector);
    for (let i = 0; i < sendBtns.length; i++) {
      const btn = sendBtns[i];
      if (!isElementVisible(btn, styleCache)) continue;
      if (!/\b(?:feedback|cancel|close|attach|upload|search)\b|反馈|取消|关闭|附件|上传|搜索/i.test(
        (btn.textContent || '') + ' ' + (btn.getAttribute?.('aria-label') || '')
      )) {
        return true;
      }
    }
    return false;
  }

  function observeIdleTakeoverPrompt(overlayCtx, styleCache) {
    if (!document.body) return null;
    const { overlayRoots, mainEditor } = overlayCtx;
    const cardToken = findDotSignInCardToken(overlayRoots, styleCache);
    if (cardToken) return cardToken;
    if (!isIdleForTakeover(overlayRoots, mainEditor, styleCache)) return null;
    const dotPage = isDotPage();
    const assistantTurnSelector = dotPage
      ? '[data-message-author-role="assistant"], article.message-row:not(.self)'
      : '[data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"][data-chatgpt-search-message-ids]';
    const rawTurns = document.querySelectorAll(assistantTurnSelector);
    let last = null;
    let body = null;
    for (let i = rawTurns.length - 1; i >= 0; i--) {
      const turn = rawTurns[i];
      const cand = turn?.querySelector?.('.message-body') || turn;
      if (isVisibleNonOverlay(cand, { overlayRoots, styleCache })) {
        last = turn;
        body = cand;
        break;
      }
    }
    if (!last || !body) return null;
    const rawText = (body.innerText ?? body.textContent ?? '').trim();
    if (!rawText || captchaPattern.test(rawText)) return null;
    const text = stripClosedSignInLines(rawText).trim();
    if (!text) return null;
    const boundedText = text.length > 32768 ? text.slice(-32768) : text;
    if (!takeoverRequestPattern.test(boundedText)) return null;
    const lastUserTurn = getLastUserTurn(overlayRoots);
    if (lastUserTurn && typeof body.compareDocumentPosition === 'function' && typeof Node !== 'undefined'
        && (body.compareDocumentPosition(lastUserTurn) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY))) {
      return null;
    }
    const msgId = body.getAttribute?.('data-message-id')
      || last.getAttribute?.('data-message-id')
      || last.closest?.('[data-message-id]')?.getAttribute?.('data-message-id')
      || body.getAttribute?.('data-chatgpt-search-message-ids')?.trim?.()?.split?.(/\s+/)?.[0]
      || last.getAttribute?.('data-chatgpt-search-message-ids')?.trim?.()?.split?.(/\s+/)?.[0]
      || body.getAttribute?.('data-testid')
      || last.getAttribute?.('data-testid')
      || last.getAttribute?.('id');
    return {
      token: msgId || boundedText.slice(-120).replace(/\s+/g, ' ').trim(),
      isModal: false,
    };
  }

  let scanTimer = null;
  let scanTimerTargetAt = 0;
  let scanEpoch = 0;
  let scanInFlight = false;
  let scanRescheduleQueued = false;
  let activeScanId = 0;
  let lastScanAt = 0;
  let lastKind = null;
  let lastRoutineApprovalAt = 0;
  let lastTakeoverAt = 0;
  let lastTakeoverToken = null;
  let lastTakeoverIsModal = false;
  let lastExceptionMaskToken = null;
  let lastExceptionMaskCount = 0;
  let initializationRetryKind = null;
  let lastTakeoverMaskToken = null;
  let lastTakeoverMaskCount = 0;

  function scheduleDialogCheck(delay = 500, bypassMinGap = false) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
    const waitMs = bypassMinGap ? Math.max(0, delay) : Math.max(delay, lastScanAt + 2000 - Date.now());
    const targetAt = Date.now() + waitMs;
    if (scanTimer !== null) {
      if (targetAt + 25 >= scanTimerTargetAt) return;
      clearScheduledTimer(scanTimer);
      scanTimer = null;
    }
    scanTimerTargetAt = targetAt;
    scanTimer = scheduleTimer(() => {
      scanTimer = null;
      scanTimerTargetAt = 0;
      const sinceScroll = Date.now() - lastScrollAt;
      if (sinceScroll < 450) {
        scheduleDialogCheck(450 - sinceScroll + 50);
        return;
      }
      scheduleIdle(async () => {
        if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
        if (scanInFlight) {
          scanRescheduleQueued = true;
          return;
        }
        const afterIdleScroll = Date.now() - lastScrollAt;
        if (afterIdleScroll < 450) {
          scheduleDialogCheck(450 - afterIdleScroll + 50);
          return;
        }
        scanInFlight = true;
        const myScanId = ++activeScanId;
        const scanCtxEpoch = scanEpoch;
        try {
          let context = runClassifyDialogContext();
          if (context.recheckAfterMs) scheduleDialogCheck(context.recheckAfterMs);
          const kind = context.safe ? null : context.kind;
          if (!kind) initializationRetryKind = null;
          if (kind !== lastKind) {
            lastKind = kind;
            if (!kind) {
              lastExceptionMaskToken = null;
              lastExceptionMaskCount = 0;
            } else {
              const exReply = await safeSendMessage({
                type: 'DIALOG_EXCEPTION',
                kind,
                ...(typeof context?.surface === 'string' ? { surface: context.surface } : {}),
                ...(Array.isArray(context?.evidenceFlags) ? { evidence: context.evidenceFlags } : {}),
                ...(typeof context?.composerPresent === 'boolean' ? { composerPresent: context.composerPresent } : {}),
              });
              if (scanCtxEpoch !== scanEpoch || myScanId !== activeScanId) return;
              if (exReply?.initializationPending === true) {
                if (lastKind === kind && initializationRetryKind !== kind) {
                  initializationRetryKind = kind;
                  lastKind = null;
                  scheduleDialogCheck(1500);
                }
              } else if (exReply === null || exReply?.transient === true) {
                if (lastKind === kind) {
                  lastKind = null;
                  scheduleDialogCheck(1500);
                }
              } else if (kind === 'oauth-popup' && exReply?.handled === false) {
                const exTok = String((context.evidenceFlags || []).join('|'));
                if (lastExceptionMaskToken !== exTok) {
                  lastExceptionMaskToken = exTok;
                  lastExceptionMaskCount = 0;
                }
                if (++lastExceptionMaskCount <= 3 && lastKind === kind) {
                  lastKind = null;
                  scheduleDialogCheck(1500);
                }
              }
              context = runClassifyDialogContext();
            }
          } else if (!kind) {
            lastExceptionMaskToken = null;
            lastExceptionMaskCount = 0;
          }
          let styleCache = new WeakMap();
          let overlayCtx = getOverlayContext(styleCache);
          let notBlockedByAuth = !['session-expired', 'oauth-popup'].includes(context.kind);
          if (notBlockedByAuth) {
            const routineCard = hasUnansweredRoutineToolCard(overlayCtx.overlayRoots, styleCache);
            if (routineCard.found) {
              const appElapsed = Date.now() - lastRoutineApprovalAt;
              if (appElapsed < 1500) {
                scheduleDialogCheck(1500 - appElapsed);
              } else {
                lastRoutineApprovalAt = Date.now();
                const appReply = await safeSendMessage({ type: 'ROUTINE_APPROVAL_OBSERVED' });
                if (scanCtxEpoch !== scanEpoch || myScanId !== activeScanId) return;
                if (appReply === null || appReply?.transient === true) {
                  scheduleDialogCheck(1500);
                }
                context = runClassifyDialogContext();
                notBlockedByAuth = !['session-expired', 'oauth-popup'].includes(context.kind);
                styleCache = new WeakMap();
                overlayCtx = getOverlayContext(styleCache);
                if (appReply?.handled === true && hasUnansweredRoutineToolCard(overlayCtx.overlayRoots, styleCache).found) {
                  scheduleDialogCheck(250, true);
                }
              }
            } else if (routineCard.recheckAfterMs) {
              scheduleDialogCheck(routineCard.recheckAfterMs);
            }
          }
          if (notBlockedByAuth) {
            const takeoverObs = observeIdleTakeoverPrompt(overlayCtx, styleCache);
            if (!takeoverObs) {
              if (lastTakeoverToken && (lastTakeoverIsModal || lastTakeoverToken.startsWith('handover:') || lastTakeoverToken.startsWith('card:'))) {
                lastTakeoverToken = null;
              }
              lastTakeoverIsModal = false;
              lastTakeoverMaskToken = null;
              lastTakeoverMaskCount = 0;
            } else if (takeoverObs.token !== lastTakeoverToken) {
              const tkElapsed = Date.now() - lastTakeoverAt;
              if (tkElapsed < 1500) {
                scheduleDialogCheck(1500 - tkElapsed);
              } else {
                lastTakeoverToken = takeoverObs.token;
                lastTakeoverIsModal = Boolean(takeoverObs.isModal);
                lastTakeoverAt = Date.now();
                const tkReply = await safeSendMessage({
                  type: 'TAKEOVER_PROMPT_OBSERVED',
                  assistantToken: takeoverObs.token,
                });
                if (scanCtxEpoch !== scanEpoch || myScanId !== activeScanId) return;
                if (tkReply === null || tkReply?.transient === true) {
                  if (lastTakeoverToken === takeoverObs.token) {
                    lastTakeoverToken = null;
                    lastTakeoverIsModal = false;
                    scheduleDialogCheck(1500);
                  }
                } else if (tkReply?.handled === false) {
                  if (lastTakeoverMaskToken !== takeoverObs.token) {
                    lastTakeoverMaskToken = takeoverObs.token;
                    lastTakeoverMaskCount = 0;
                  }
                  if (++lastTakeoverMaskCount <= 3 && lastTakeoverToken === takeoverObs.token) {
                    lastTakeoverToken = null;
                    lastTakeoverIsModal = false;
                    scheduleDialogCheck(1500);
                  }
                }
              }
            }
          }
        } finally {
          if (scanCtxEpoch === scanEpoch) lastScanAt = Date.now();
          scanInFlight = false;
          if (scanRescheduleQueued) {
            scanRescheduleQueued = false;
            scheduleDialogCheck(scanCtxEpoch !== scanEpoch ? 0 : 500);
          }
        }
      }, { timeout: 800 });
    }, waitMs);
  }

  chrome.runtime.onMessage?.addListener?.((message, _sender, sendResponse) => {
    if (message?.type === 'SCAN_DIALOG_CONTEXT') {
      if (message.reset === true) {
        if (scanTimer !== null) {
          clearScheduledTimer(scanTimer);
          scanTimer = null;
        }
        scanTimerTargetAt = 0;
        scanEpoch++;
        lastKind = null;
        lastTakeoverToken = null;
        lastTakeoverIsModal = false;
        lastExceptionMaskToken = null;
        lastExceptionMaskCount = 0;
        initializationRetryKind = null;
        lastTakeoverMaskToken = null;
        lastTakeoverMaskCount = 0;
        lastScanAt = 0;
        lastRoutineApprovalAt = 0;
        lastTakeoverAt = 0;
        for (const node of trackedDotCardNodes) {
          const prev = dotCardTokenMap.get(node);
          if (prev && prev.visible) {
            dotCardTokenMap.set(node, { ...prev, visible: false });
          }
        }
        trackedDotCardNodes.clear();
        globalThis.__agentContinueResetDialogTimers?.();
      }
      scheduleDialogCheck(0, true);
      try { sendResponse?.({ ok: true }); } catch {}
    }
    return false;
  });

  if (typeof MutationObserver !== 'undefined' && document.body) {
    const noiseContainerSelector = '[contenteditable="true"], textarea, #prompt-textarea, .typing-indicator, [aria-busy="true"], svg, nav, aside, [role="navigation"], [data-testid*="sidebar"]';
    new MutationObserver(records => {
      if (Array.isArray(records) && records.length > 0 && records.every(r => {
        const n = r?.target?.nodeType === 3 ? r.target.parentElement : r?.target;
        return Boolean(n?.closest?.(noiseContainerSelector));
      })) {
        return;
      }
      scheduleDialogCheck();
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'inert', 'open', 'aria-hidden', 'disabled', 'aria-disabled', 'aria-label', 'data-testid', 'data-message-id', 'data-chatgpt-search-message-ids', 'data-state', 'data-open'],
    });
  }
  scheduleDialogCheck();
})();
