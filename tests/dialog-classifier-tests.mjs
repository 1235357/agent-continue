import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

for (const [name, replies, expectedReports] of [
  ['reports a dialog', [{ handled: true }], 1],
  ['recovers from pre-dispatch initialization failure', [{ ok: false, initializationPending: true }, { handled: true }], 2],
  ['bounds repeated initialization failure', [{ ok: false, initializationPending: true }, { ok: false, initializationPending: true }], 2],
  ['does not retry an unclassified worker error', [{ ok: false, error: 'unknown outcome' }], 1],
]) test(`content observer ${name} without opening a keepalive port`, async () => {
  const timers = new Map(), idle = [], sent = [], listeners = [];
  let portAttempts = 0, nextTimer = 0;
  let now = 10000;
  const source = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  runInNewContext(source, {
    chrome: { runtime: {
      id: 'fixture',
      connect() { portAttempts++; throw new Error('service worker unavailable'); },
      sendMessage: async ({ type, kind }) => { sent.push([type, kind]); return replies[sent.length - 1]; },
      onMessage: { addListener: listener => listeners.push(listener) },
    } },
    document: { querySelectorAll: () => [] },
    window: { addEventListener() {} },
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, delay) { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: id => timers.delete(id),
    requestIdleCallback: fn => idle.push(fn),
    __agentContinueClassifyDialog: () => ({ safe: false, kind: 'oauth-popup' }),
  });

  assert.equal(portAttempts, 0, 'opening an idle tab must not connect or start a port retry');
  assert.equal(listeners.length, 1);
  let acknowledged = false;
  listeners[0]({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, response => { acknowledged = response.ok; });
  assert.equal(acknowledged, true);
  assert.equal(timers.size, 1);
  for (let i = 0; i < expectedReports; i++) {
    const [id, { fn, delay }] = timers.entries().next().value;
    timers.delete(id);
    now += delay;
    fn();
    assert.equal(idle.length, 1);
    await idle.shift()();
  }
  assert.deepEqual(sent, Array.from({ length: expectedReports }, () => ['DIALOG_EXCEPTION', 'oauth-popup']));
  assert.equal(timers.size, 0);
});

// Helper to simulate a browser-like DOM environment in Node.js
class FakeElement {
  constructor(tagName = 'div', attributes = {}, textContent = '') {
    this.tagName = tagName.toUpperCase();
    this.attributes = { ...attributes };
    this.children = [];
    this.parentElement = null;
    this.textContent = textContent;
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  hasAttribute(name) {
    return Object.hasOwn(this.attributes, name);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  closest(selector) {
    let curr = this;
    while (curr) {
      if (curr.matches && curr.matches(selector)) return curr;
      curr = curr.parentElement;
    }
    return null;
  }

  matchesSingle(part) {
    const s = part.trim();
    if (!s) return false;
    if (s === '*') return true;
    if (s === 'dialog[open]') return this.tagName === 'DIALOG' && this.hasAttribute('open');
    if (s === 'img[alt]') return this.tagName === 'IMG' && this.hasAttribute('alt');
    if (['svg', 'canvas', 'input', 'textarea', 'select', 'a', 'iframe', 'nav', 'aside', 'header', 'footer', 'button', 'label', 'form'].includes(s)) {
      return this.tagName === s.toUpperCase();
    }
    if (s === '#prompt-textarea') return this.getAttribute('id') === 'prompt-textarea';
    if (s === 'article.message-row') return this.tagName === 'ARTICLE' && (this.attributes.class || '').split(/\s+/).includes('message-row');
    if (s === 'form[action*="login"]') return this.tagName === 'FORM' && (this.getAttribute('action') || '').includes('login');
    const eqAttr = s.match(/^(?:([a-z]+))?\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
    if (eqAttr) {
      if (eqAttr[1] && this.tagName !== eqAttr[1].toUpperCase()) return false;
      return this.getAttribute(eqAttr[2]) === eqAttr[3];
    }
    const hasAttr = s.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (hasAttr) return this.hasAttribute(hasAttr[1]);
    const starAttr = s.match(/^(?:([a-z]+))?\[([a-zA-Z0-9_-]+)\*="([^"]*)"(?:\s+i)?\]$/);
    if (starAttr) {
      if (starAttr[1] && this.tagName !== starAttr[1].toUpperCase()) return false;
      const val = this.getAttribute(starAttr[2]) || '';
      return s.endsWith(' i]') ? val.toLowerCase().includes(starAttr[3].toLowerCase()) : val.includes(starAttr[3]);
    }
    const endAttr = s.match(/^\[([a-zA-Z0-9_-]+)\$="([^"]*)"\]$/);
    if (endAttr) return (this.getAttribute(endAttr[1]) || '').endsWith(endAttr[2]);
    return false;
  }

  matches(selector) {
    return String(selector || '')
      .split(',')
      .some(part => this.matchesSingle(part));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = node => {
      for (const child of node.children || []) {
        if (child.matches && child.matches(selector)) {
          results.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

class FakeDocument {
  constructor() {
    this.title = 'ChatGPT';
    this.body = new FakeElement('body');
    this.elementsById = new Map();
  }

  getElementById(id) {
    return this.elementsById.get(id) || null;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }
}

// Set up globals before importing dialog-classifier
const doc = new FakeDocument();
globalThis.document = doc;
globalThis.window = {
  location: {
    hostname: 'chatgpt.com',
    pathname: '/c/test-chat',
  },
};
globalThis.getComputedStyle = el => ({
  display: el.getAttribute('data-display') || 'block',
  visibility: el.getAttribute('data-visibility') || 'visible',
  opacity: el.getAttribute('data-opacity') || '1',
  pointerEvents: el.getAttribute('data-pointer-events') || 'auto',
});

// Import the classifier script
await import('../dialog-classifier.js');
const classifyDialogContext = globalThis.__agentContinueClassifyDialog;

test('TC-01: Normal chat, no dialog -> safe: true, kind: none', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/c/test-chat';

  const t0 = performance.now();
  const res = classifyDialogContext();
  const elapsed = performance.now() - t0;

  assert.equal(res.safe, true);
  assert.equal(res.kind, 'none');
  assert.ok(elapsed < 10, `Elapsed ${elapsed}ms should be fast`);
});

test('TC-02: Simple ChatGPT tool-use dialog -> safe: true, kind: none', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);

  // Dialog inside assistant message row with Allow button
  const turn = new FakeElement('article', { class: 'message-row', 'data-message-author-role': 'assistant' });
  const dialog = new FakeElement('div', { role: 'dialog' }, 'Allow ChatGPT to search your messages in your room for "Smartsheet"?');
  const allowBtn = new FakeElement('button', {}, 'Allow');
  dialog.appendChild(allowBtn);
  turn.appendChild(dialog);
  doc.body.appendChild(turn);

  const res = classifyDialogContext();
  assert.equal(res.safe, true);
  assert.equal(res.kind, 'none');
});

test('TC-03: Session expired page -> safe: false, kind: session-expired', () => {
  doc.title = 'Sign in to ChatGPT — ChatGPT';
  doc.body = new FakeElement('body');
  doc.elementsById.clear(); // No prompt-textarea
  window.location.pathname = '/auth/login';

  const loginForm = new FakeElement('form', { action: '/auth/login' });
  doc.body.appendChild(loginForm);

  const res = classifyDialogContext();
  assert.equal(res.safe, false);
  assert.equal(res.kind, 'session-expired');
  assert.ok(res.confidence >= 0.9, 'Confidence should be >= 0.9 for 2+ signals');
  assert.ok(res.evidence.length >= 2);
});

test('TC-04: OAuth dialog — "Sign in with Google" -> safe: false, kind: oauth-popup', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);
  window.location.pathname = '/c/test-chat';

  const dialog = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Sign in with Google to connect your account');
  const googleBtn = new FakeElement('button', {}, 'Sign in with Google');
  dialog.appendChild(googleBtn);
  doc.body.appendChild(dialog);

  const res = classifyDialogContext();
  assert.equal(res.safe, false);
  assert.equal(res.kind, 'oauth-popup');
  assert.ok(res.confidence >= 0.8);
});

test('TC-04b: Mixed dialog with OAuth text and Allow button -> safe: false, kind: oauth-popup takes priority', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);

  const dialog = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Sign in with Google or Allow connection');
  const allowBtn = new FakeElement('button', {}, 'Allow');
  const googleBtn = new FakeElement('button', {}, 'Sign in with Google');
  dialog.appendChild(allowBtn);
  dialog.appendChild(googleBtn);
  doc.body.appendChild(dialog);

  const res = classifyDialogContext();
  assert.equal(res.safe, false);
  assert.equal(res.kind, 'oauth-popup');
});

test('TC-04c: Inline Dot assistant message card mentioning GitHub sign-in does not fire oauth-popup', () => {
  doc.title = 'Your dot';
  doc.body = new FakeElement('body');
  const turn = new FakeElement('article', { class: 'message-row', 'data-message-author-role': 'assistant' });
  const card = new FakeElement('div', { role: 'dialog' }, 'Sign-in request github.com Sign in with GitHub');
  turn.appendChild(card);
  doc.body.appendChild(turn);

  const res = classifyDialogContext();
  assert.equal(res.safe, true);
  assert.equal(res.kind, 'none');
});

test('TC-05: Unknown modal persisting over 5s -> safe: false, kind: unknown-modal', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);

  const modal = new FakeElement('div', { role: 'dialog' }, 'Cookie notice: We use cookies. Learn more.');
  const okBtn = new FakeElement('button', {}, 'Got it');
  modal.appendChild(okBtn);
  doc.body.appendChild(modal);

  // First check records timestamp in WeakMap
  const res1 = classifyDialogContext();
  assert.equal(res1.safe, true, 'First seen should not trigger unknown-modal immediately');
  assert.equal(res1.recheckAfterMs, 5000, 'A stationary modal needs a delayed observation even without DOM mutation');

  // Advance first seen timestamp by 6000ms
  const firstSeenMap = globalThis.__agentContinueFirstSeenMap;
  firstSeenMap.set(modal, performance.now() - 6000);

  const res2 = classifyDialogContext();
  assert.equal(res2.safe, false);
  assert.equal(res2.kind, 'unknown-modal');
  assert.equal(res2.recheckAfterMs, undefined);
});

test('TC-08: Performance — 100 rapid calls average < 2ms', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);

  // Populate 50 article message rows
  for (let i = 0; i < 50; i++) {
    const article = new FakeElement('article', { class: 'message-row' }, 'Sample message text '.repeat(30));
    doc.body.appendChild(article);
  }

  const start = performance.now();
  for (let i = 0; i < 100; i++) {
    classifyDialogContext();
  }
  const total = performance.now() - start;
  const avg = total / 100;

  assert.ok(avg < 2, `Average time per call ${avg.toFixed(3)}ms should be < 2ms`);
});

test('TC-09: Classifier outputs structured flags and ignores benign Dot handover modal on /dots/', () => {
  doc.title = 'Your dot';
  doc.body = new FakeElement('body');
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);
  window.location.pathname = '/dots/home';

  const handoverDlg = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Sign-in request github.com');
  handoverDlg.appendChild(new FakeElement('button', {}, 'Take over'));
  doc.body.appendChild(handoverDlg);
  globalThis.__agentContinueFirstSeenMap.set(handoverDlg, performance.now() - 8000);

  const dotSafe = classifyDialogContext();
  assert.equal(dotSafe.safe, true);
  assert.equal(dotSafe.kind, 'none');

  const otherDlg = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Unrecognized notice');
  otherDlg.appendChild(new FakeElement('button', {}, 'Got it'));
  doc.body.appendChild(otherDlg);
  globalThis.__agentContinueFirstSeenMap.set(otherDlg, performance.now() - 8000);

  const flagged = classifyDialogContext();
  assert.equal(flagged.safe, false);
  assert.equal(flagged.kind, 'unknown-modal');
  assert.equal(flagged.surface, 'modal');
  assert.equal(flagged.composerPresent, true);
  assert.deepEqual(flagged.evidenceFlags, ['role-dialog', 'aria-modal', 'composer-present']);
});

test('TC-10: Citation/quote-reply dialog containing a composer is ignored by detectUnknownModal', () => {
  doc.title = 'Your dot';
  doc.body = new FakeElement('body');
  window.location.pathname = '/dots/home';

  const citationDlg = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Quoted thread reply');
  const citationEditor = new FakeElement('div', { 'data-composer-markdown': '', role: 'textbox', contenteditable: 'true' });
  citationDlg.querySelector = sel => sel.includes('[data-composer-markdown]') ? citationEditor : null;
  citationDlg.appendChild(citationEditor);
  doc.body.appendChild(citationDlg);
  globalThis.__agentContinueFirstSeenMap.set(citationDlg, performance.now() - 8000);

  const res = classifyDialogContext();
  assert.equal(res.safe, true);
  assert.equal(res.kind, 'none');
});

test('TC-11: isVisibleBlockingDialog rejects hidden/closed/inert/sidebar/banner/opacity:0/collapse/dialog-pointer-none while allowing ancestor pointer-events:none and hidden-tab fast path', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  doc.elementsById.clear();
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/c/test-chat';
  const textarea = new FakeElement('textarea', { id: 'prompt-textarea' });
  doc.body.appendChild(textarea);
  doc.elementsById.set('prompt-textarea', textarea);
  const aged = () => performance.now() - 8000;

  try {
    // Ancestors & attributes that must suppress unknown-modal and oauth-popup
    const suppressedCases = [
      () => {
        const wrap = new FakeElement('div', { 'data-opacity': '0' });
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Hidden opacity modal');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        wrap.appendChild(dlg);
        return { root: wrap, dlg };
      },
      () => {
        const dlg = new FakeElement('div', { role: 'dialog', 'data-visibility': 'collapse' }, 'Collapsed modal');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        return { root: dlg, dlg };
      },
      () => {
        const dlg = new FakeElement('div', { role: 'dialog', 'data-pointer-events': 'none' }, 'Non-interactive dialog');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        return { root: dlg, dlg };
      },
      () => {
        const wrap = new FakeElement('div', { inert: '' });
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Inert portal');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        wrap.appendChild(dlg);
        return { root: wrap, dlg };
      },
      () => {
        const wrap = new FakeElement('div', { 'data-state': 'closed' });
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Radix closed');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        wrap.appendChild(dlg);
        return { root: wrap, dlg };
      },
      () => {
        const wrap = new FakeElement('div', { 'data-open': 'false' });
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Headless closed');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        wrap.appendChild(dlg);
        return { root: wrap, dlg };
      },
      () => {
        const wrap = new FakeElement('div', { role: 'banner' });
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Banner notice');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        wrap.appendChild(dlg);
        return { root: wrap, dlg };
      },
      () => {
        const wrap = new FakeElement('aside', { 'data-testid': 'left-sidebar' });
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Sidebar notice');
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        wrap.appendChild(dlg);
        return { root: wrap, dlg };
      },
      () => {
        const dlg = new FakeElement('div', { role: 'dialog' }, 'Detached dialog');
        dlg.isConnected = false;
        dlg.appendChild(new FakeElement('button', {}, 'Got it'));
        return { root: dlg, dlg };
      },
    ];
    for (const make of suppressedCases) {
      doc.body = new FakeElement('body');
      doc.body.appendChild(textarea);
      const { root, dlg } = make();
      doc.body.appendChild(root);
      globalThis.__agentContinueFirstSeenMap.set(dlg, aged());
      assert.equal(classifyDialogContext().kind, 'none');
    }

    // Inherited pointer-events: none on ancestor wrapper with auto on dialog MUST detect
    doc.body = new FakeElement('body');
    doc.body.appendChild(textarea);
    const peWrap = new FakeElement('div', { 'data-pointer-events': 'none' });
    const peDlg = new FakeElement('div', { role: 'dialog', 'data-pointer-events': 'auto' }, 'Interactive blocking modal');
    peDlg.appendChild(new FakeElement('button', {}, 'Got it'));
    peWrap.appendChild(peDlg);
    doc.body.appendChild(peWrap);
    globalThis.__agentContinueFirstSeenMap.set(peDlg, aged());
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // Hidden tab skips zero-rect rejection when ancestor chain is visible, still rejects opacity:0 ancestor
    doc.visibilityState = 'hidden';
    doc.body = new FakeElement('body');
    doc.body.appendChild(textarea);
    const hiddenTabDlg = new FakeElement('div', { role: 'dialog' }, 'Blocking modal in background tab');
    hiddenTabDlg.appendChild(new FakeElement('button', {}, 'Got it'));
    hiddenTabDlg.getBoundingClientRect = () => ({ width: 0, height: 0 });
    doc.body.appendChild(hiddenTabDlg);
    globalThis.__agentContinueFirstSeenMap.set(hiddenTabDlg, aged());
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    const hiddenTabOpacity = new FakeElement('div', { 'data-opacity': '0' });
    hiddenTabOpacity.appendChild(hiddenTabDlg);
    doc.body = new FakeElement('body');
    doc.body.appendChild(textarea);
    doc.body.appendChild(hiddenTabOpacity);
    globalThis.__agentContinueFirstSeenMap.set(hiddenTabDlg, aged());
    assert.equal(classifyDialogContext().kind, 'none');

    // OAuth popup inside hidden/closed ancestor or dialog[open] filtering
    delete doc.visibilityState;
    doc.body = new FakeElement('body');
    doc.body.appendChild(textarea);
    const hiddenOauthWrap = new FakeElement('div', { 'data-state': 'closed' });
    const hiddenOauthDlg = new FakeElement('dialog', { open: '' }, 'Sign in with Google');
    hiddenOauthWrap.appendChild(hiddenOauthDlg);
    doc.body.appendChild(hiddenOauthWrap);
    assert.equal(classifyDialogContext().kind, 'none');
  } finally {
    delete doc.visibilityState;
  }
});

test('TC-12: display: contents rect checks, empty-shell filter, forceMount dwell timer reset, and __agentContinueResetDialogTimers', () => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  doc.elementsById.clear();
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/c/test-chat';
  const aged = () => performance.now() - 8000;

  try {
    // 1. 0x0 non-contents portal rejected
    const zeroDlg = new FakeElement('div', { role: 'dialog' }, 'Zero rect portal');
    zeroDlg.appendChild(new FakeElement('button', {}, 'Got it'));
    zeroDlg.getBoundingClientRect = () => ({ width: 0, height: 0 });
    doc.body.appendChild(zeroDlg);
    globalThis.__agentContinueFirstSeenMap.set(zeroDlg, aged());
    assert.equal(classifyDialogContext().kind, 'none');

    // 2. display: contents with visible descendant box >= 2x2 accepted
    doc.body = new FakeElement('body');
    const dcDlg = new FakeElement('div', { role: 'dialog', 'data-display': 'contents' }, 'Contents modal');
    const dcBtn = new FakeElement('button', {}, 'Got it');
    dcBtn.getBoundingClientRect = () => ({ width: 80, height: 32 });
    dcDlg.getBoundingClientRect = () => ({ width: 0, height: 0 });
    dcDlg.appendChild(dcBtn);
    doc.body.appendChild(dcDlg);
    globalThis.__agentContinueFirstSeenMap.set(dcDlg, aged());
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // 3. display: contents with opacity: 0 text wrapper MUST NOT leak Range box; visible text child MUST detect
    const textWrapHidden = new FakeElement('span', { 'data-opacity': '0' });
    const hiddenTextNode = { nodeType: 3, nodeValue: 'Invisible banner', parentElement: textWrapHidden };
    textWrapHidden.children.push(hiddenTextNode);
    const dcTextDlg = new FakeElement('div', { role: 'dialog', 'data-display': 'contents' }, 'Text contents');
    dcTextDlg.getBoundingClientRect = () => ({ width: 0, height: 0 });
    dcTextDlg.appendChild(textWrapHidden);
    doc.body = new FakeElement('body');
    doc.body.appendChild(dcTextDlg);
    doc.createRange = () => ({
      node: null,
      selectNodeContents(n) { this.node = n; },
      getBoundingClientRect() { return this.node?.nodeType === 3 ? { width: 120, height: 24 } : { width: 0, height: 0 }; },
    });
    doc.createTreeWalker = (root, whatToShow) => {
      const nodes = [];
      const walk = cur => {
        for (const c of cur.children || []) {
          if (c.nodeType === 3 && (whatToShow & 4)) nodes.push(c);
          else walk(c);
        }
      };
      walk(root);
      let idx = 0;
      return { nextNode: () => nodes[idx++] ?? null };
    };
    globalThis.__agentContinueFirstSeenMap.set(dcTextDlg, aged());
    assert.equal(classifyDialogContext().kind, 'none', 'opacity:0 text wrapper must block TreeWalker Range fallback');
    textWrapHidden.attributes['data-opacity'] = '1';
    globalThis.__agentContinueFirstSeenMap.set(dcTextDlg, aged());
    assert.equal(classifyDialogContext().kind, 'unknown-modal', 'visible text node inside display:contents must trigger');

    // 4. Empty non-interactive shell vs graphic svg/img[alt]
    doc.body = new FakeElement('body');
    const emptyShell = new FakeElement('div', { role: 'dialog' }, '   ');
    doc.body.appendChild(emptyShell);
    globalThis.__agentContinueFirstSeenMap.set(emptyShell, aged());
    assert.equal(classifyDialogContext().kind, 'none');
    assert.equal(globalThis.__agentContinueFirstSeenMap.has(emptyShell), false);

    const svgShell = new FakeElement('div', { role: 'dialog' }, '');
    svgShell.appendChild(new FakeElement('svg', {}));
    doc.body.appendChild(svgShell);
    globalThis.__agentContinueFirstSeenMap.set(svgShell, aged());
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // 5. forceMount hidden->reopen (even while oauth-popup returns early!) clears firstSeenMap timer
    doc.body = new FakeElement('body');
    const forceMountDlg = new FakeElement('div', { role: 'dialog', 'data-state': 'open' }, 'Modal notice');
    forceMountDlg.appendChild(new FakeElement('button', {}, 'Got it'));
    doc.body.appendChild(forceMountDlg);
    classifyDialogContext();
    globalThis.__agentContinueFirstSeenMap.set(forceMountDlg, aged());
    forceMountDlg.setAttribute('data-state', 'closed');
    const authOverlay = new FakeElement('div', { role: 'dialog' }, 'Sign in with Google');
    doc.body.appendChild(authOverlay);
    const whileAuth = classifyDialogContext();
    assert.equal(whileAuth.kind, 'oauth-popup');
    assert.equal(globalThis.__agentContinueFirstSeenMap.has(forceMountDlg), false, 'pruneHiddenDialogTimers must run before oauth early return');
    authOverlay.setAttribute('hidden', '');
    forceMountDlg.setAttribute('data-state', 'open');
    const reopened = classifyDialogContext();
    assert.equal(reopened.kind, 'none', 'reopened forceMount modal must restart 5s dwell timer');

    // 6. __agentContinueResetDialogTimers & classifyDialogContext({ reset: true }) preserve WeakMap identity
    const mapBefore = globalThis.__agentContinueFirstSeenMap;
    globalThis.__agentContinueFirstSeenMap.set(forceMountDlg, aged());
    const resetRes = classifyDialogContext({ reset: true });
    assert.equal(resetRes.kind, 'none');
    assert.equal(resetRes.recheckAfterMs, 5000);
    assert.equal(globalThis.__agentContinueFirstSeenMap, mapBefore);
    globalThis.__agentContinueFirstSeenMap.set(forceMountDlg, aged());
    globalThis.__agentContinueResetDialogTimers();
    assert.equal(globalThis.__agentContinueFirstSeenMap.has(forceMountDlg), false);
    assert.equal(globalThis.__agentContinueFirstSeenMap, mapBefore);
  } finally {
    delete doc.visibilityState;
    delete doc.createRange;
    delete doc.createTreeWalker;
  }
});

test('TC-13: Performance & pruning guard — one modal query per pass and bounded style queries', t => {
  doc.title = 'ChatGPT';
  doc.body = new FakeElement('body');
  doc.elementsById.clear();
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/dots/perf';
  let styleQueries = 0;
  let modalQueries = 0;
  const querySelectorAll = doc.querySelectorAll;
  t.mock.method(doc, 'querySelectorAll', function (selector) {
    if (selector.includes('[role="dialog"]')) modalQueries++;
    return querySelectorAll.call(this, selector);
  });
  const origGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = el => {
    styleQueries++;
    return origGetComputedStyle(el);
  };
  try {
    let container = doc.body;
    for (let d = 0; d < 20; d++) {
      const layer = new FakeElement('div', { id: `layer-${d}` });
      container.appendChild(layer);
      container = layer;
    }
    const dcDlg = new FakeElement('div', { role: 'dialog', 'data-display': 'contents' });
    dcDlg.getBoundingClientRect = () => ({ width: 0, height: 0 });
    for (let i = 0; i < 40; i++) {
      const hiddenSub = new FakeElement('div', { 'data-display': 'none' });
      for (let j = 0; j < 40; j++) {
        hiddenSub.appendChild(new FakeElement('span', {}, `hidden-${i}-${j}`));
      }
      dcDlg.appendChild(hiddenSub);
    }
    container.appendChild(dcDlg);
    styleQueries = 0;
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      assert.equal(classifyDialogContext().kind, 'none');
    }
    const elapsed = performance.now() - t0;
    assert.ok(styleQueries < 3000, `Expected pruned subtree traversal (< 3000 style queries across 20 calls), got ${styleQueries}`);
    assert.equal(modalQueries, 20, 'Expected a single document-level modal query per pass');
    t.diagnostic(`20 calls: ${elapsed.toFixed(1)}ms (informational)`);
  } finally {
    globalThis.getComputedStyle = origGetComputedStyle;
  }
});

test('TC-14: Dot second-step confirmation modal ("Always allow this tool?") with split spans/svg/whitespace never emits unknown-modal', () => {
  doc.title = 'ChatGPT';
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/dots/confirm-modal';
  const origPerfNow = performance.now;
  let fakePerfNow = 100_000;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => fakePerfNow });
  const setupComposer = () => {
    doc.body = new FakeElement('body');
    doc.elementsById.clear();
    const composer = new FakeElement('div', { 'data-composer-input': '1', role: 'textbox', contenteditable: 'true' });
    composer.getBoundingClientRect = () => ({ width: 600, height: 40 });
    doc.body.appendChild(composer);
  };
  try {
    setupComposer();
    const modal = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' });
    modal.getBoundingClientRect = () => ({ width: 420, height: 210 });
    modal.appendChild(new FakeElement('h2', {}, 'Always allow this tool?'));
    modal.appendChild(new FakeElement('p', {}, 'Allow future calls to this tool without asking.'));
    modal.appendChild(new FakeElement('button', {}, 'Cancel'));
    const alwaysBtn = new FakeElement('button', {});
    const svgIcon = new FakeElement('svg', {});
    svgIcon.appendChild(new FakeElement('style', {}, '.dot-icon{fill:none}'));
    alwaysBtn.appendChild(svgIcon);
    alwaysBtn.appendChild(new FakeElement('span', {}, 'Always'));
    alwaysBtn.appendChild(new FakeElement('span', {}, 'allow'));
    modal.appendChild(alwaysBtn);
    doc.body.appendChild(modal);

    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });

    // Even without an allow button recognized, "Always allow this tool?" wording guard avoids unknown-modal
    setupComposer();
    const strippedModal = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' });
    strippedModal.getBoundingClientRect = () => ({ width: 420, height: 210 });
    strippedModal.appendChild(new FakeElement('h2', {}, 'Always allow this tool? Allow future calls to this tool without asking.'));
    strippedModal.appendChild(new FakeElement('button', {}, 'Cancel'));
    doc.body.appendChild(strippedModal);
    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });

    // Unrelated blocking modal without allow buttons still triggers unknown-modal after 5s
    setupComposer();
    const unknown = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Workspace notice Something unexpected happened.');
    unknown.getBoundingClientRect = () => ({ width: 420, height: 200 });
    unknown.appendChild(new FakeElement('p', { hidden: '' }, 'Always allow this tool?'));
    unknown.appendChild(new FakeElement('button', {}, 'Dismiss'));
    doc.body.appendChild(unknown);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'none');
    fakePerfNow += 6500;
    assert.equal(classifyDialogContext().kind, 'unknown-modal');
  } finally {
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
  }
});

test('TC-15: Long >1200-char MCP tool permission modal and aria-label/chat allow buttons never emit unknown-modal', () => {
  doc.title = 'ChatGPT';
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/dots/mcp-long-modal';
  const origPerfNow = performance.now;
  let fakePerfNow = 200_000;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => fakePerfNow });
  const setupComposer = () => {
    doc.body = new FakeElement('body');
    doc.elementsById.clear();
    const composer = new FakeElement('div', { 'data-composer-input': '1', role: 'textbox', contenteditable: 'true' });
    composer.getBoundingClientRect = () => ({ width: 600, height: 40 });
    doc.body.appendChild(composer);
  };
  try {
    setupComposer();
    const modal = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' });
    modal.getBoundingClientRect = () => ({ width: 460, height: 320 });
    modal.appendChild(new FakeElement('h2', {}, 'Allow Dot to run start_process?'));
    modal.appendChild(new FakeElement('pre', {}, 'command=' + 'A'.repeat(1600)));
    const allowChat = new FakeElement('button', {}, 'Allow for this chat');
    modal.appendChild(new FakeElement('button', {}, 'Cancel'));
    modal.appendChild(allowChat);
    doc.body.appendChild(modal);

    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });

    setupComposer();
    const ariaModal = new FakeElement('div', { role: 'dialog' });
    ariaModal.getBoundingClientRect = () => ({ width: 420, height: 220 });
    ariaModal.appendChild(new FakeElement('p', {}, 'Desktop Commander wants to run read_file with payload: ' + 'X'.repeat(1500)));
    const iconBtn = new FakeElement('button', { 'aria-label': 'Always allow' }, '');
    ariaModal.appendChild(iconBtn);
    ariaModal.appendChild(new FakeElement('button', {}, 'Deny'));
    doc.body.appendChild(ariaModal);

    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
  } finally {
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
  }
});

test('TC-16: Non-modal Radix popover with composer never emits unknown-modal while modal/composerless/CAPTCHA popovers still alert', () => {
  doc.title = 'ChatGPT';
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/dots/radix-popover';
  const origPerfNow = performance.now;
  let fakePerfNow = 300_000;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => fakePerfNow });
  const setupPage = withComposer => {
    doc.body = new FakeElement('body');
    doc.elementsById.clear();
    if (withComposer) {
      const composer = new FakeElement('div', { 'data-composer-markdown': '', role: 'textbox', contenteditable: 'true' });
      composer.getBoundingClientRect = () => ({ width: 600, height: 40 });
      doc.body.appendChild(composer);
    }
  };
  try {
    // 1. Non-modal Radix popover (data-side + popper wrapper) alongside active composer -> safe
    setupPage(true);
    const popper = new FakeElement('div', { 'data-radix-popper-content-wrapper': '' });
    const popover = new FakeElement('div', { role: 'dialog', 'data-side': 'bottom', 'data-state': 'open' }, 'Model selector: GPT-5 Pro');
    popover.getBoundingClientRect = () => ({ width: 260, height: 180 });
    popover.appendChild(new FakeElement('button', {}, 'Details'));
    popper.appendChild(popover);
    doc.body.appendChild(popper);
    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    assert.equal(globalThis.__agentContinueFirstSeenMap.has(popover), false);

    // 2. Real aria-modal="true" dialog with data-side STILL alerts unknown-modal after 5s
    setupPage(true);
    const modal = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true', 'data-side': 'bottom' }, 'Blocking workspace notice');
    modal.getBoundingClientRect = () => ({ width: 420, height: 200 });
    modal.appendChild(new FakeElement('button', {}, 'Got it'));
    doc.body.appendChild(modal);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'none');
    fakePerfNow += 6500;
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // 3. Non-modal popover on composerless page STILL alerts unknown-modal after 5s
    setupPage(false);
    const noComposerPop = new FakeElement('div', { role: 'dialog', 'data-side': 'right' }, 'Workspace unavailable');
    noComposerPop.getBoundingClientRect = () => ({ width: 300, height: 180 });
    noComposerPop.appendChild(new FakeElement('button', {}, 'Reload'));
    doc.body.appendChild(noComposerPop);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'none');
    fakePerfNow += 6500;
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // 4. Popover containing CAPTCHA text + Continue button MUST NOT be suppressed
    setupPage(true);
    const captchaPop = new FakeElement('div', { role: 'dialog', 'data-side': 'bottom' }, 'Please verify you are human to continue');
    captchaPop.getBoundingClientRect = () => ({ width: 320, height: 220 });
    captchaPop.appendChild(new FakeElement('button', {}, 'Continue'));
    doc.body.appendChild(captchaPop);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'none');
    fakePerfNow += 6500;
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // 5. Popover containing password input + Continue button MUST NOT be suppressed
    setupPage(true);
    const pwPop = new FakeElement('div', { role: 'dialog', 'data-side': 'bottom' }, 'Re-enter credentials');
    pwPop.getBoundingClientRect = () => ({ width: 320, height: 220 });
    pwPop.appendChild(new FakeElement('input', { type: 'password' }));
    pwPop.appendChild(new FakeElement('button', {}, 'Continue'));
    doc.body.appendChild(pwPop);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'none');
    fakePerfNow += 6500;
    assert.equal(classifyDialogContext().kind, 'unknown-modal');

    // 6. Floating UI / Base UI anchored non-modal popovers (data-placement / [data-positioner]) are suppressed alongside composer
    setupPage(true);
    const positioner = new FakeElement('div', { 'data-positioner': '' });
    const floatingPop = new FakeElement('div', { role: 'dialog', 'data-placement': 'top-start' }, 'Connector tools menu');
    floatingPop.getBoundingClientRect = () => ({ width: 260, height: 180 });
    floatingPop.appendChild(new FakeElement('button', {}, 'windows-full-mcp'));
    positioner.appendChild(floatingPop);
    doc.body.appendChild(positioner);
    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
  } finally {
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
  }
});

test('TC-17: Expanded classifyButtonText handles Allow for this site, Chinese/English authorization synonyms, sentence-length deny, and Floating UI / HoverCard popovers', () => {
  const classifyBtn = globalThis.__agentContinueClassifyButtonText;
  assert.equal(classifyBtn('Allow for this site')?.kind, 'always-allow');
  assert.equal(classifyBtn('始终允许此网站')?.kind, 'always-allow');
  assert.equal(classifyBtn('授权合并并正式上线')?.kind, 'allow');
  assert.equal(classifyBtn('Approve and merge PR #26 (Recommended)')?.kind, 'allow');
  assert.equal(classifyBtn('Authorize merge and deploy')?.kind, 'allow');
  assert.equal(classifyBtn('暂不发布，保留已验证的 PR')?.kind, 'deny');
  assert.equal(classifyBtn('保留课程锁定版本，暂不发布网站')?.kind, 'deny');
  assert.equal(classifyBtn('Hold release for now')?.kind, 'deny');
  assert.equal(classifyBtn('Not now, keep current PR')?.kind, 'deny');
  assert.equal(classifyBtn('Delete account permanently'), null);
  assert.equal(classifyBtn('Force push to main'), null);
  assert.equal(classifyBtn('删除此仓库'), null);
  assert.equal(classifyBtn('Pay €49.00'), null);
  assert.equal(classifyBtn('1允许')?.kind, 'allow');
  assert.equal(classifyBtn('2FA code'), null);
  assert.equal(classifyBtn('a confirm'), null);
  assert.equal(classifyBtn('1 reply'), null);
  assert.equal(classifyBtn('Copy'), null);

  doc.title = 'ChatGPT';
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/dots/floating-popover';
  const origPerfNow = performance.now;
  let fakePerfNow = 400_000;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => fakePerfNow });
  try {
    doc.body = new FakeElement('body');
    doc.elementsById.clear();
    const composer = new FakeElement('div', { 'data-composer-markdown': '', role: 'textbox', contenteditable: 'true' });
    composer.getBoundingClientRect = () => ({ width: 600, height: 40 });
    doc.body.appendChild(composer);

    const floatingWrap = new FakeElement('div', { 'data-floating-ui-portal': '' });
    const hoverDlg = new FakeElement('div', { role: 'dialog', 'data-radix-hover-card-content': '' }, 'Branch preview');
    hoverDlg.getBoundingClientRect = () => ({ width: 220, height: 120 });
    floatingWrap.appendChild(hoverDlg);
    doc.body.appendChild(floatingWrap);
    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
  } finally {
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
  }
});

test('TC-18: Gemini & Claude tool dialogs, Account Linking OAuth blocks, and non-Dot path isolation', () => {
  doc.title = 'Google Gemini';
  window.location.hostname = 'gemini.google.com';
  window.location.pathname = '/app/abc123';
  const origPerfNow = performance.now;
  let fakePerfNow = 500_000;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => fakePerfNow });
  try {
    doc.body = new FakeElement('body');
    doc.elementsById.clear();
    const ql = new FakeElement('div', { class: 'ql-editor', contenteditable: 'true', role: 'textbox' });
    ql.getBoundingClientRect = () => ({ width: 500, height: 36 });
    doc.body.appendChild(ql);

    const dlg = new FakeElement('div', { role: 'dialog' }, 'Let Gemini use Google Workspace?');
    dlg.getBoundingClientRect = () => ({ width: 320, height: 140 });
    dlg.appendChild(new FakeElement('button', {}, 'Allow once'));
    dlg.appendChild(new FakeElement('button', {}, "Don't allow"));
    doc.body.appendChild(dlg);
    assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    fakePerfNow += 6500;
    assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });

    doc.body = new FakeElement('body');
    doc.body.appendChild(ql);
    const linkDlg = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Requires account linking to continue');
    linkDlg.getBoundingClientRect = () => ({ width: 320, height: 140 });
    doc.body.appendChild(linkDlg);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'oauth-popup');

    doc.title = 'Claude';
    window.location.hostname = 'claude.ai';
    window.location.pathname = '/chat/conv-1';
    doc.body = new FakeElement('body');
    const pm = new FakeElement('div', { class: 'ProseMirror', contenteditable: 'true' });
    pm.getBoundingClientRect = () => ({ width: 500, height: 36 });
    doc.body.appendChild(pm);
    const anthropicDlg = new FakeElement('div', { role: 'dialog', 'aria-modal': 'true' }, 'Sign in with Anthropic to authorize MCP');
    anthropicDlg.getBoundingClientRect = () => ({ width: 320, height: 140 });
    doc.body.appendChild(anthropicDlg);
    assert.equal(classifyDialogContext({ reset: true }).kind, 'oauth-popup');
  } finally {
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
  }
});

test('TC-19: Phase 6 D2 Popover/Tippy/React-Aria/anchored HeadlessUI pass with composer while unanchored HeadlessUI, modal popover, and 2FA/OTP/passkey/SSO/CN auth popovers stay blocked', () => {
  doc.title = 'ChatGPT';
  window.location.hostname = 'chatgpt.com';
  window.location.pathname = '/dots/d2-popovers';
  const origPerfNow = performance.now;
  let fakePerfNow = 600_000;
  Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => fakePerfNow });
  try {
    const composer = () => {
      const el = new FakeElement('div', { 'data-composer-markdown': '', role: 'textbox', contenteditable: 'true' });
      el.getBoundingClientRect = () => ({ width: 600, height: 40 });
      return el;
    };

    const safeCases = [
      () => new FakeElement('div', { role: 'dialog', popover: 'auto' }, 'Model picker'),
      () => {
        const root = new FakeElement('div', { 'data-tippy-root': '' });
        const d = new FakeElement('div', { role: 'dialog' }, 'Citation source preview');
        d.getBoundingClientRect = () => ({ width: 220, height: 110 });
        root.appendChild(d);
        return root;
      },
      () => new FakeElement('div', { role: 'dialog', 'data-aria-popover': '' }, 'Keyboard shortcuts'),
      () => new FakeElement('div', { role: 'dialog', 'data-popover-content': '' }, 'Prompt attachments'),
      () => new FakeElement('div', { role: 'dialog', 'data-headlessui-state': 'open', 'data-anchor': 'bottom start' }, 'Canvas menu'),
      () => {
        const wrap = new FakeElement('div', { 'data-headlessui-state': 'open', 'data-placement': 'top-end' });
        const d = new FakeElement('div', { role: 'dialog' }, 'Export format menu');
        d.getBoundingClientRect = () => ({ width: 210, height: 100 });
        wrap.appendChild(d);
        return wrap;
      },
    ];
    for (const build of safeCases) {
      doc.body = new FakeElement('body');
      doc.elementsById.clear();
      doc.body.appendChild(composer());
      const node = build();
      if (!node.children.length) node.getBoundingClientRect = () => ({ width: 220, height: 110 });
      doc.body.appendChild(node);
      assert.deepEqual(classifyDialogContext({ reset: true }), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
      fakePerfNow += 6500;
      assert.deepEqual(classifyDialogContext(), { safe: true, kind: 'none', evidence: [], confidence: 1.0 });
    }

    const blockedCases = [
      ['unanchored headlessui', new FakeElement('div', { role: 'dialog', 'data-headlessui-state': 'open' }, 'Blocking workspace notice'), 'Got it'],
      ['modal popover', new FakeElement('div', { role: 'dialog', popover: 'auto', 'aria-modal': 'true' }, 'Blocking modal notice'), 'Got it'],
      ['2fa popover', new FakeElement('div', { role: 'dialog', popover: 'auto' }, 'Enter 2FA code to verify'), 'Verify'],
      ['otp popover', new FakeElement('div', { role: 'dialog', 'data-popover-content': '' }, 'One-time OTP required'), 'Verify'],
      ['passkey popover', new FakeElement('div', { role: 'dialog', 'data-aria-popover': '' }, 'Use Passkey to unlock'), 'Unlock'],
      ['sso popover', new FakeElement('div', { role: 'dialog', 'data-side': 'bottom' }, 'Corporate SSO verification required'), 'Next'],
      ['verification code popover', new FakeElement('div', { role: 'dialog', 'data-placement': 'bottom' }, 'Enter verification code'), 'Verify'],
      ['cn identity verify', new FakeElement('div', { role: 'dialog', 'data-headlessui-state': 'open', 'data-anchor': 'bottom' }, '需要身份验证或二次验证，请输入验证码'), '提交'],
    ];
    for (const [label, el, btnText] of blockedCases) {
      doc.body = new FakeElement('body');
      doc.elementsById.clear();
      doc.body.appendChild(composer());
      el.appendChild(new FakeElement('button', {}, btnText));
      el.getBoundingClientRect = () => ({ width: 260, height: 140 });
      doc.body.appendChild(el);
      assert.equal(classifyDialogContext({ reset: true }).kind, 'none', `${label}: initial pass waits 5s`);
      fakePerfNow += 5500;
      const blocked = classifyDialogContext();
      assert.equal(blocked.safe, false, `${label}: must block`);
      assert.equal(blocked.kind, 'unknown-modal', `${label}: must classify unknown-modal`);
    }
  } finally {
    Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: origPerfNow });
  }
});
