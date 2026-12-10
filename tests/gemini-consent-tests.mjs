import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('content.js enforces Gemini-Bridge paired consent, OUTER_GUARD_WORDS, FORBIDDEN_HIDE_TAGS, and highRisk exclusions', async () => {
  const contentScript = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  const classifierScript = fs.readFileSync(path.join(root, 'dialog-classifier.js'), 'utf8');

  for (const token of [
    'remy-confirmation-card',
    'remy-confirmation-card-v2',
    'section.gem-banner-container',
    '.gem-banner-container',
    'gem-banner',
    '[data-preview-consent-card]',
    '[data-test-id="gem-banner-title-slot"]',
    '[data-test-id="gem-banner-description-slot"]',
    'OUTER_GUARD_WORDS',
    'FORBIDDEN_HIDE_TAGS',
    'highRiskActionOptionPattern',
  ]) {
    assert.ok(contentScript.includes(token), `content.js must include ${token}`);
  }

  const browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_CHROMIUM_PATH || undefined });
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><body><main id="host-root"></main></body></html>',
    }));

    const runCase = async (html, expectApproved, label) => {
      const page = await context.newPage();
      await page.addInitScript(() => {
        window.__ipc = [];
        window.__onMsg = [];
        window.chrome = {
          runtime: {
            id: 'gem-consent-test',
            onMessage: { addListener(fn) { window.__onMsg.push(fn); } },
            sendMessage: async m => { window.__ipc.push(m); return { ok: true }; },
          },
        };
      });
      await page.goto('https://gemini.google.com/app/consent-fixture');
      await page.addScriptTag({ content: classifierScript });
      await page.addScriptTag({ content: contentScript });
      await page.evaluate(markup => {
        window.__ipc = [];
        document.getElementById('host-root').innerHTML = markup;
        for (const fn of window.__onMsg) fn({ type: 'SCAN_DIALOG_CONTEXT', reset: true }, {}, () => {});
      }, html);
      await page.waitForTimeout(250);
      const msgs = await page.evaluate(() => window.__ipc.map(m => m.type));
      await page.close();
      assert.equal(
        msgs.includes('ROUTINE_APPROVAL_OBSERVED'),
        expectApproved,
        `${label} (got ${JSON.stringify(msgs)})`,
      );
    };

    // Positive: paired controls across all Gemini consent card schemas
    await runCase(
      `<remy-confirmation-card><p>Allow tool call?</p><div><button>Don't allow</button><button>Allow once</button></div></remy-confirmation-card>`,
      true,
      'remy-confirmation-card paired Don\'t allow + Allow once',
    );
    await runCase(
      `<remy-confirmation-card-v2><p>Allow MCP command?</p><div><button><span><span>不允许</span></span></button><button><span><span>允许一次</span></span></button></div></remy-confirmation-card-v2>`,
      true,
      'remy-confirmation-card-v2 nested ZH 不允许 + 允许一次',
    );
    await runCase(
      `<section class="gem-banner-container"><gem-banner><div data-test-id="gem-banner-title-slot">Run windows_status?</div><div data-test-id="gem-banner-description-slot">MCP tool request</div><div class="actions"><gem-button><button>Deny</button></gem-button><gem-button><button>Allow</button></gem-button></div></gem-banner></section>`,
      true,
      'section.gem-banner-container + gem-button paired Deny + Allow',
    );
    await runCase(
      `<div data-preview-consent-card="1"><p>Allow preview tool?</p><div><button>Cancel</button><button>Allow once</button></div></div>`,
      true,
      '[data-preview-consent-card] paired Cancel + Allow once',
    );

    // Negative: missing paired Deny control
    await runCase(
      `<section class="gem-banner-container"><gem-banner><div data-test-id="gem-banner-title-slot">Unpaired card</div><div><button>Allow once</button></div></gem-banner></section>`,
      false,
      'must reject lone Allow once without paired Deny button',
    );

    // Negative: outer response/chrome action bar (OUTER_GUARD_WORDS)
    await runCase(
      `<model-response><div class="response-text">Click Allow once if prompted.</div><div class="actions"><button>Good response</button><button>Bad response</button><button>Copy response</button><button>Allow</button></div></model-response>`,
      false,
      'must reject outer response action bar matching OUTER_GUARD_WORDS',
    );

    // Negative: high-risk option pattern & OAuth sign-in exclusions
    await runCase(
      `<remy-confirmation-card><p>Confirm production action?</p><div><button>Cancel</button><button>Merge and deploy</button></div></remy-confirmation-card>`,
      false,
      'must exclude highRiskActionOptionPattern (Merge and deploy)',
    );
    await runCase(
      `<remy-confirmation-card><p>确认操作？</p><div><button>取消</button><button>确认并发布</button></div></remy-confirmation-card>`,
      false,
      'must exclude ZH highRiskActionOptionPattern (确认并发布)',
    );
    await runCase(
      `<remy-confirmation-card><p>Sign in required</p><div><button>Cancel</button><button>Authorize with GitHub</button></div></remy-confirmation-card>`,
      false,
      'must reject OAuth authorization card',
    );

    // Negative: disabled gem-button / aria-hidden card
    await runCase(
      `<section class="gem-banner-container"><gem-banner><div><gem-button class="gem-button-disabled"><button>Reject</button></gem-button><gem-button class="gem-button-disabled"><button>Allow once</button></gem-button></div></gem-banner></section>`,
      false,
      'must ignore disabled .gem-button-disabled controls',
    );
    await runCase(
      `<remy-confirmation-card aria-hidden="true"><div><button>Cancel</button><button>Allow</button></div></remy-confirmation-card>`,
      false,
      'must ignore aria-hidden="true" consent cards',
    );

    await context.close();
  } finally {
    await browser.close();
  }
});
