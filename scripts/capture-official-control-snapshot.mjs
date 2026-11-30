import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOfficialControl, parseOfficialOperation } from '../native/bootstrap/acceptance-evidence.mjs';
import { regularEvidence } from './verify-acceptance.mjs';

const names = ['--state-dir', '--output-dir', '--phase'];
const fail = code => { const error = new Error(code); error.code = code; throw error; };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const decoder = new TextDecoder('utf-8', { fatal: true });

function parseArguments(args) {
  const flags = new Map();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index], value = args[++index];
    if (!names.includes(flag) || flags.has(flag) || typeof value !== 'string' || !value || value.startsWith('--')) {
      fail('invalid_arguments');
    }
    flags.set(flag, value);
  }
  if (names.some(flag => !flags.has(flag)) || !['revoked', 'recovered'].includes(flags.get('--phase'))) {
    fail('invalid_arguments');
  }
  return {
    stateDir: path.resolve(flags.get('--state-dir')),
    outputDir: path.resolve(flags.get('--output-dir')),
    phase: flags.get('--phase'),
  };
}

function decodeRecord(bytes, parse, code) {
  let text;
  try { text = decoder.decode(bytes); } catch { fail(code); }
  try { return parse(text); } catch (error) {
    if (error.code === code) throw error;
    fail(code);
  }
}

function main() {
  let outputDir;
  const outputFiles = [];
  try {
    const { stateDir, outputDir: resolvedOutput, phase } = parseArguments(process.argv.slice(2));
    outputDir = resolvedOutput;
    let stateInfo;
    try { stateInfo = fs.lstatSync(stateDir); } catch { fail('acceptance_input_unavailable'); }
    if (!stateInfo.isDirectory() || stateInfo.isSymbolicLink()) fail('acceptance_input_unavailable');
    const relative = path.relative(stateDir, outputDir);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
      fail('acceptance_output_inside_state');
    }

    let controlBytes, operationBytes;
    try {
      controlBytes = regularEvidence(path.join(stateDir, 'official-runtime.json'), 2048n);
      operationBytes = regularEvidence(path.join(stateDir, 'official-runtime-operation.json'), 1024n);
    } catch { fail('acceptance_input_unavailable'); }
    const control = decodeRecord(controlBytes, parseOfficialControl, 'acceptance_official_control_invalid');
    const operation = decodeRecord(operationBytes, parseOfficialOperation, 'acceptance_official_operation_invalid');
    const phaseMatches = phase === 'revoked'
      ? control.paused === true && operation.action === 'revoke' && operation.status === 'settled'
      : control.paused === false && operation.action === 'adopt' && operation.status === 'settled';
    if (!phaseMatches) fail('acceptance_official_phase_mismatch');

    const capture = {
      format: 'agent-continue-official-control-capture',
      version: 1,
      phase,
      observedAt: new Date().toISOString(),
      operationId: operation.id,
      controlSha256: sha256(controlBytes),
      operationSha256: sha256(operationBytes),
    };
    try { fs.mkdirSync(outputDir); } catch (error) {
      fail(error.code === 'EEXIST' ? 'acceptance_output_exists' : 'acceptance_output_unavailable');
    }
    try {
      for (const [name, bytes] of [
        ['official-runtime.json', controlBytes],
        ['official-runtime-operation.json', operationBytes],
        ['capture.json', Buffer.from(JSON.stringify(capture) + '\n')],
      ]) {
        const file = path.join(outputDir, name);
        outputFiles.push(file);
        fs.writeFileSync(file, bytes, { flag: 'wx' });
      }
    } catch {
      for (const file of outputFiles) {
        try { fs.unlinkSync(file); } catch {}
      }
      try { fs.rmdirSync(outputDir); } catch {}
      fail('acceptance_capture_failed');
    }
    console.log(JSON.stringify({ ok: true, phase, operationId: operation.id,
      controlSha256: capture.controlSha256, operationSha256: capture.operationSha256 }));
  } catch (error) {
    const code = typeof error.code === 'string' && /^[a-z_]{1,80}$/.test(error.code)
      ? error.code : 'acceptance_capture_failed';
    console.log(JSON.stringify({ ok: false, error: code }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
