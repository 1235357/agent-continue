import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { startStdioServer } from '../native/desktop-commander/windows-full-mcp.mjs';

function fixture(t) {
  const input = new PassThrough();
  const callbacks = [];
  const output = new Writable({write(chunk, encoding, done) { callbacks.push(done); }});
  const server = startStdioServer({ input, output, exitOnClose:false });
  t.after(() => server.shutdown());
  return { ...server, input, callbacks };
}

test('partial frame, dispatch, pending output and child each prevent idle', async t => {
  const {input, callbacks, runtime, getActivity} = fixture(t);
  assert.equal(getActivity().idle, true);
  input.write('{"jsonrpc":"2.0",');
  assert.equal(getActivity().partial, true);
  assert.equal(getActivity().idle, false);
  input.write('"id":1,"method":"ping"}\n');
  assert.equal(getActivity().dispatches, 1);
  await tick();
  assert.equal(getActivity().dispatches, 0);
  assert.equal(getActivity().writes, 1);
  assert.equal(getActivity().idle, false);
  callbacks.shift()();
  await tick();
  assert.equal(getActivity().idle, true);
  runtime.hasRunningChildren = () => true;
  assert.equal(getActivity().idle, false);
});

test('stalled output cannot hold shutdown indefinitely or report idle', async t => {
  const {input, callbacks, getActivity} = fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  input.end('{bad}\n');
  await tick();
  t.mock.timers.tick(1999);
  assert.equal(getActivity().closed, false);
  t.mock.timers.tick(1);
  assert.equal(getActivity().closed, true);
  callbacks.shift()();
  await tick();
  assert.equal(getActivity().idle, false);
});

test('EOF drains queued replies including parse errors before shutdown', async t => {
  const {input, callbacks, getActivity} = fixture(t);
  input.end('{bad}\n{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  await tick();
  assert.equal(getActivity().draining, true);
  assert.equal(getActivity().writes, 2);
  callbacks.shift()();
  await tick();
  assert.equal(getActivity().closed, false);
  callbacks.shift()();
  await tick();
  assert.equal(getActivity().closed, true);
  assert.equal(getActivity().idle, false);
});
