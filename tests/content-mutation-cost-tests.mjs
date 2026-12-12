import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('ordinary mutation bursts skip subtree queries and keep a single scan pending', () => {
  let notify, timers = 0, queries = 0, pending;
  const context = {
    document: {body:{}}, chrome:{runtime:{id:'fixture'}},
    setTimeout(fn) { pending = fn; return ++timers; }, clearTimeout() {},
    requestIdleCallback() {},
    MutationObserver: class {
      constructor(cb) { notify = cb; }
      observe() {}
    },
  };
  vm.runInNewContext(readFileSync(new URL('../content.js', import.meta.url), 'utf8'), context);
  const target = { nodeType:1, closest:()=>null, querySelector() { queries++; } };
  for (let i = 0; i < 10000; i++) notify([{target}]);
  assert.equal(queries, 0);
  assert.equal(timers, 1);
  pending(); // Drain the boot timer, leaving the idle callback queued.
  const editor = {...target, closest:selector => selector.includes('textarea') ? target : null};
  notify([{target:editor}]);
  assert.equal(queries, 1);
  assert.equal(timers, 1);
  let checked = false;
  const dialog = {nodeType:1, matches(selector) { checked = selector.includes('role="dialog"'); return checked; }};
  notify([{target:editor, addedNodes:[dialog]}]);
  assert.equal(checked, true);
  assert.equal(timers, 2);
});
