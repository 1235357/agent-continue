// Agent Continue Content Script
// Keeps the chat tab active against background discarding/freezing in Chrome/Edge,
// reports dialog exceptions, and performs zero-lag idle observation of routine tool approval & takeover requests.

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

  let keepalivePort = null;

  function connectKeepalive() {
    if (keepalivePort) return;
    if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
    try {
      keepalivePort = chrome.runtime.connect({ name: 'agent-continue-keepalive' });
      keepalivePort.onDisconnect.addListener(() => {
        keepalivePort = null;
        if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
          scheduleTimer(connectKeepalive, 3000);
        }
      });
    } catch {
      if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
        scheduleTimer(connectKeepalive, 5000);
      }
    }
  }

  connectKeepalive();

  let lastScrollAt = 0;
  try {
    const markScrollActive = () => { lastScrollAt = Date.now(); };
    window.addEventListener('scroll', markScrollActive, { passive: true, capture: true });
    window.addEventListener('wheel', markScrollActive, { passive: true, capture: true });
  } catch {}

  const authOrLoginCardPattern = /\b(?:sign\s*in|log\s*in|login|oauth|re-?authorize|authorize\s+(?:app|with)|connect\s+(?:account|your)|link\s+account|password|2fa)\b|登录|授权登录|同意登录|连接账号|关联账号|绑定账号|密码/i;
  const toolPromptPattern = /\b(?:always\s+allow|allow\s+once|allow\s+(?:this\s+tool\s+)?for\s+(?:this\s+)?conversation|allow\s+upload|allow|allow\s+this\s+time|approve|always\s+approve)\b|始终允许|总是允许|允许一次|允许|本会话允许此工具|此对话允许此工具/i;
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

  function isNodeHiddenOrClosed(node) {
    if (!node) return true;
    if (node.hasAttribute?.('hidden') || node.hasAttribute?.('inert')) return true;
    if (node.getAttribute?.('data-state') === 'closed' || node.getAttribute?.('data-open') === 'false') return true;
    try {
      const st = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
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
      const rect = node.getBoundingClientRect();
      const hasPositiveRect = [...(node.getClientRects?.() || [])].some(r => (r.width > 0 && r.height > 0) || r?.width === undefined);
      return Boolean((rect && rect.width > 0 && rect.height > 0) || hasPositiveRect || node.offsetWidth > 0 || node.offsetHeight > 0);
    } catch {
      return false;
    }
  }

  function isChainVisibleUpTo(node, boundary) {
    for (let cur = node; cur && cur !== boundary; cur = cur.parentElement) {
      if (isNodeHiddenOrClosed(cur)) return false;
    }
    return true;
  }

  function isElementVisible(el) {
    if (!el || el.isConnected === false) return false;
    for (let node = el; node; node = node.parentElement) {
      if (isNodeHiddenOrClosed(node)) return false;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return true;
    if (typeof el.getBoundingClientRect === 'function') {
      if (hasPositiveElementBox(el)) return true;
      try {
        if (typeof getComputedStyle === 'function' && getComputedStyle(el)?.display === 'contents') {
          const descendants = el.querySelectorAll?.('*') || [];
          for (let i = 0; i < descendants.length; i++) {
            const desc = descendants[i];
            if (!isChainVisibleUpTo(desc, el)) continue;
            if (hasPositiveElementBox(desc)) return true;
          }
          if (typeof document !== 'undefined'
              && typeof document.createRange === 'function'
              && typeof document.createTreeWalker === 'function') {
            const showText = typeof NodeFilter !== 'undefined' && NodeFilter.SHOW_TEXT ? NodeFilter.SHOW_TEXT : 4;
            const walker = document.createTreeWalker(el, showText);
            let textNode = walker?.nextNode?.();
            while (textNode) {
              if (String(textNode.nodeValue || '').trim().length > 0 && isChainVisibleUpTo(textNode.parentElement, el)) {
                const range = document.createRange();
                range.selectNodeContents(textNode);
                const tRect = range.getBoundingClientRect?.();
                if (tRect && tRect.width > 0 && tRect.height > 0) return true;
              }
              textNode = walker.nextNode();
            }
          }
        }
      } catch {}
      return false;
    }
    return true;
  }

  function hasFixedAncestor(el) {
    for (let node = el?.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      try {
        if (typeof getComputedStyle === 'function' && getComputedStyle(node).position === 'fixed') return true;
      } catch {}
    }
    return false;
  }

  function resolveMainEditor() {
    const rawEditors = [...document.querySelectorAll(getEditorSelector())];
    const editors = [...new Set(rawEditors.filter(el => isElementVisible(el) && !el.closest?.(sidebarSelector)))];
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
      const nonFixed = pool.filter(el => !hasFixedAncestor(el));
      if (nonFixed.length === 1) pool = nonFixed;
    }
    if (pool.length !== 1) return { editor: null, allEditors: editors };
    return { editor: pool[0], allEditors: editors };
  }

  function getOverlayRoots() {
    const { editor: mainEditor, allEditors } = resolveMainEditor();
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
    return roots;
  }

  const isInOverlay = (el, overlayRoots) => Boolean(el?.closest?.(overlaySelector) || overlayRoots.some(root => root.contains(el)));

  function isVisibleNonOverlay(el, { allowOverlay = false, allowSidebar = false, overlayRoots = null } = {}) {
    if (!isElementVisible(el)) return false;
    if (!allowSidebar && el.closest?.(sidebarSelector)) return false;
    if (!allowOverlay && isInOverlay(el, overlayRoots ?? getOverlayRoots())) return false;
    return true;
  }

  function getDedupedUserTurns(overlayRoots) {
    const raw = [...document.querySelectorAll('article.message-row.self, [data-message-author-role="user"], article.self, [data-chatgpt-search-unit-key$=":user"]')];
    const nodes = [];
    for (const el of raw) {
      if (isInOverlay(el, overlayRoots) || el.closest?.(sidebarSelector + ', [hidden], [inert]')) continue;
      const target = el.querySelector?.('.message-body') || el;
      if (!isInOverlay(target, overlayRoots) && !target.closest?.(sidebarSelector + ', [hidden], [inert]') && !nodes.includes(target)) {
        nodes.push(target);
      }
    }
    return nodes;
  }

  function hasUnansweredRoutineToolCard() {
    if (!document.body) return false;
    const overlayRoots = getOverlayRoots();
    const dialogs = [...document.querySelectorAll(overlaySelector)]
      .filter(d => isVisibleNonOverlay(d, { allowOverlay: true, overlayRoots }));
    const dialogSet = new Set(dialogs);
    const recentTurns = [...document.querySelectorAll('article.message-row:not(.self), [data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"][data-chatgpt-search-message-ids]')]
      .filter(el => isVisibleNonOverlay(el, { overlayRoots }))
      .slice(-2);
    const inlineRoots = [];
    const controlSel = 'button, [role="button"], [role="option"], [role="radio"]';
    const excludedRoot = '[data-message-author-role="user"], article.message-row.self, article.self, pre, code, nav, header, aside, footer, [role="navigation"], [role="banner"], [data-testid*="sidebar"]';
    const allButtons = document.querySelectorAll(controlSel);
    for (let i = 0; i < allButtons.length; i++) {
      const btn = allButtons[i];
      if (!isVisibleNonOverlay(btn, { overlayRoots }) || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.childElementCount > 4) continue;
      const t = btn.textContent?.trim();
      if (!t || t.length > 40 || !/^(?:deny|decline|reject|don't allow|do not allow|never allow|拒绝|不允许|驳回)$/i.test(t)) continue;
      if (btn.closest?.(excludedRoot)) continue;
      let curr = btn.parentElement;
      for (let depth = 0; depth < 6 && curr && curr !== document.body && curr !== document.documentElement; depth++, curr = curr.parentElement) {
        if (!isVisibleNonOverlay(curr, { overlayRoots }) || curr.getAttribute('aria-hidden') === 'true' || curr.closest?.(excludedRoot)) break;
        const len = (curr.textContent || '').length;
        if (len > 1500) break;
        if (curr.querySelectorAll('article.message-row, [data-message-author-role]').length > 1) break;
        if (toolPromptPattern.test(curr.textContent?.slice(0, 800) || '')) {
          inlineRoots.push(curr);
          break;
        }
      }
    }
    const roots = [...dialogs, ...recentTurns, ...inlineRoots];
    for (let r = 0; r < roots.length; r++) {
      const root = roots[r];
      const fromDialog = dialogSet.has(root);
      if (!isVisibleNonOverlay(root, { allowOverlay: fromDialog, overlayRoots }) || root.getAttribute('aria-hidden') === 'true') continue;
      let buttons;
      try { buttons = root.querySelectorAll(controlSel); } catch { continue; }
      if (!buttons.length) continue;
      let sawAllow = false;
      let sawDeny = false;
      let sawCompleted = false;
      let sawAuth = false;
      for (let i = 0; i < buttons.length; i++) {
        const el = buttons[i];
        if (!isVisibleNonOverlay(el, { allowOverlay: fromDialog, overlayRoots })) continue;
        // O(1) fast rejection before touching text or attributes heavily.
        if (el.childElementCount > 4) continue;
        const txt = el.textContent?.trim();
        if (!txt || txt.length > 80) continue;
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
        if (['aria-checked', 'aria-pressed', 'aria-selected'].some(a => el.getAttribute(a) === 'true')
            || ['checked', 'selected', 'active'].includes(el.getAttribute('data-state'))
            || /[✓✔☑]/.test(txt)) {
          sawCompleted = true;
          continue;
        }
        const core = txt.replace(/[\s✓✔☑→›↗]+$/g, '').replace(/^(?:\(?[A-D1-4]\)?[\s.:\-]+|[A-D1-4]\s+)/i, '').trim();
        if (authOrLoginCardPattern.test(core)) { sawAuth = true; break; }
        if (/^(?:deny|decline|reject|don't allow|do not allow|never allow|cancel|拒绝|不允许|取消|驳回)$/i.test(core)) {
          sawDeny = true;
        } else if (/^(?:always\s+(?:allow|approve|permit|accept)|allow\s+(?:once|this\s+time)|allow\s+(?:this\s+tool\s+)?for\s+(?:this\s+)?conversation|allow|approve|始终允许|总是允许|允许一次|本次允许|允许|批准|本会话允许此工具|此对话允许此工具)$/i.test(core)) {
          sawAllow = true;
        }
      }
      if (!sawAuth && !sawCompleted && sawAllow && (sawDeny || toolPromptPattern.test(root.textContent?.slice(0, 600) || ''))) {
        return true;
      }
    }
    return false;
  }

  function pruneTrackedCardTokens(overlayRoots) {
    for (const node of [...trackedDotCardNodes]) {
      const isDlg = node?.matches?.(overlaySelector);
      const stillVisible = Boolean(
        node?.isConnected
        && isVisibleNonOverlay(node, { allowOverlay: isDlg, overlayRoots })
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

  function findDotSignInCardToken(overlayRoots) {
    if (!document.body) return null;
    pruneTrackedCardTokens(overlayRoots);
    const dotPage = isDotPage();
    const userTurns = dotPage ? getDedupedUserTurns(overlayRoots) : [];
    const lastUserTurn = userTurns.length ? userTurns[userTurns.length - 1] : null;
    const userCount = userTurns.length;
    if (dotPage) {
      const dialogs = [...document.querySelectorAll(overlaySelector)]
        .filter(dlg => isVisibleNonOverlay(dlg, { allowOverlay: true, overlayRoots }));
      for (const dlg of dialogs) {
        const dlgText = stripClosedSignInLines((dlg.innerText ?? dlg.textContent ?? '').trim());
        if (dlgText && dotSignInModalPattern.test(dlgText) && !captchaPattern.test(dlgText)) {
          return {
            token: resolveCardToken(dlg, dlgText.replace(/\s+/g, ' ').trim().slice(0, 120), userCount),
            isModal: true,
          };
        }
      }
    }
    const controlBtns = document.querySelectorAll('button, [role="button"]');
    const handbackBtns = [];
    for (let i = 0; i < controlBtns.length; i++) {
      const btn = controlBtns[i];
      if (!isVisibleNonOverlay(btn, { overlayRoots }) || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.childElementCount > 4) continue;
      const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 48) continue;
      if (/^(?:give\s+control\s+back|hand\s+(?:control\s+)?back|return\s+control|交回控制权|归还控制权)$/i.test(txt)) {
        handbackBtns.push({ btn, txt });
      }
    }
    if (handbackBtns.length === 1) {
      return { token: 'handover:' + handbackBtns[0].txt, isModal: false };
    }
    if (!dotPage) return null;
    for (let i = 0; i < controlBtns.length; i++) {
      const btn = controlBtns[i];
      if (!isVisibleNonOverlay(btn, { overlayRoots }) || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.childElementCount > 4) continue;
      const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 48 || !signInButtonPattern.test(txt)) continue;
      let curr = btn.parentElement;
      for (let depth = 0; depth < 8 && curr && curr !== document.body && curr !== document.documentElement; depth++, curr = curr.parentElement) {
        if (!isVisibleNonOverlay(curr, { overlayRoots })) break;
        const rawCurrText = curr.innerText ?? curr.textContent ?? '';
        const cardText = stripClosedSignInLines(rawCurrText).trim();
        if (!cardText || cardText.length > 1500) break;
        if (curr.querySelectorAll('article.message-row, [data-message-author-role], [role="textbox"]').length > 1) break;
        if (closedSignInCardPattern.test(rawCurrText)) break;
        if (signInCardTextPattern.test(cardText) && !captchaPattern.test(cardText)) {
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

  function isIdleForTakeover(overlayRoots) {
    if ([...document.querySelectorAll(stopControlSelector)].some(el => isVisibleNonOverlay(el, { overlayRoots }))) {
      return false;
    }
    const dotPage = isDotPage();
    if (!dotPage) {
      if ([...document.querySelectorAll('.typing-indicator, ' + pauseControlSelector)].some(el => isVisibleNonOverlay(el, { overlayRoots }))) {
        return false;
      }
      return true;
    }
    const hasTyping = [...document.querySelectorAll('.typing-indicator')].some(el => isVisibleNonOverlay(el, { overlayRoots }));
    if (!hasTyping) return true;
    const { editor: mainEditor } = resolveMainEditor();
    const mainComposer = mainEditor?.closest?.('[data-composer-root]')
      || mainEditor?.closest?.('form')
      || mainEditor?.closest?.('[data-composer-body]')
      || mainEditor?.closest?.('[data-composer-footer-responsive]')
      || mainEditor?.parentElement;
    return Boolean(
      mainEditor
      && mainComposer
      && mainComposer !== document.body
      && mainComposer !== document.documentElement
      && !isInOverlay(mainComposer, overlayRoots)
      && isElementVisible(mainComposer)
      && [...mainComposer.querySelectorAll(takeoverIdleSendSelector)].some(btn => (
        isElementVisible(btn)
        && !/\b(?:feedback|cancel|close|attach|upload|search)\b|反馈|取消|关闭|附件|上传|搜索/i.test(
          (btn.textContent || '') + ' ' + (btn.getAttribute?.('aria-label') || '')
        )
      ))
    );
  }

  function observeIdleTakeoverPrompt() {
    if (!document.body) return null;
    const overlayRoots = getOverlayRoots();
    const cardToken = findDotSignInCardToken(overlayRoots);
    if (cardToken) return cardToken;
    if (!isIdleForTakeover(overlayRoots)) return null;
    const dotPage = isDotPage();
    const assistantTurnSelector = dotPage
      ? '[data-message-author-role="assistant"], article.message-row:not(.self)'
      : '[data-message-author-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"][data-chatgpt-search-message-ids]';
    const turns = [...document.querySelectorAll(assistantTurnSelector)]
      .filter(el => isVisibleNonOverlay(el.querySelector?.('.message-body') || el, { overlayRoots }));
    if (!turns.length) return null;
    const last = turns.at(-1);
    const body = last?.querySelector?.('.message-body') || last;
    const rawText = (body.innerText ?? body.textContent ?? '').trim();
    if (!rawText || captchaPattern.test(rawText)) return null;
    const text = stripClosedSignInLines(rawText).trim();
    if (!text) return null;
    const boundedText = text.length > 32768 ? text.slice(-32768) : text;
    if (!takeoverRequestPattern.test(boundedText)) return null;
    const userTurns = getDedupedUserTurns(overlayRoots);
    const lastUserTurn = userTurns.at(-1);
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
  let lastTakeoverMaskToken = null;
  let lastTakeoverMaskCount = 0;

  function scheduleDialogCheck(delay = 500) {
    if (typeof chrome === 'undefined' || !chrome.runtime?.id) return;
    const waitMs = Math.max(delay, lastScanAt + 2000 - Date.now());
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
        try {
          const scanCtxEpoch = scanEpoch;
          lastScanAt = Date.now();
          let context = runClassifyDialogContext();
          if (context.recheckAfterMs) scheduleDialogCheck(context.recheckAfterMs);
          const kind = context.safe ? null : context.kind;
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
              if (exReply === null || exReply?.transient === true) {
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
          let notBlockedByAuth = !['session-expired', 'oauth-popup'].includes(context.kind);
          if (notBlockedByAuth && hasUnansweredRoutineToolCard()) {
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
            }
          }
          if (notBlockedByAuth) {
            const takeoverObs = observeIdleTakeoverPrompt();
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
          scanInFlight = false;
          if (scanRescheduleQueued) {
            scanRescheduleQueued = false;
            scheduleDialogCheck(150);
          }
        }
      }, { timeout: 800 });
    }, waitMs);
  }

  chrome.runtime.onMessage?.addListener?.(message => {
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
      scheduleDialogCheck(0);
    }
    return false;
  });

  if (typeof MutationObserver !== 'undefined' && document.body) {
    new MutationObserver(records => {
      if (Array.isArray(records) && records.length > 0 && records.every(r => {
        const n = r?.target?.nodeType === 3 ? r.target.parentElement : r?.target;
        return Boolean(n?.closest?.('[contenteditable="true"], textarea, #prompt-textarea'));
      })) {
        return;
      }
      scheduleDialogCheck();
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'inert', 'open', 'aria-hidden', 'disabled', 'aria-disabled', 'aria-label', 'data-testid', 'data-message-id', 'data-chatgpt-search-message-ids', 'data-state', 'data-open', 'class', 'style'],
    });
  }
  scheduleDialogCheck();
})();
