import { stageStartupPayloadHandoff } from '../native/bootstrap/payload-audit.mjs';

const flags = { '--install-dir': 'installDir', '--package-root': 'packageRoot', '--output-dir': 'outputDir' };
try {
  const values = process.argv.slice(2), options = Object.create(null);
  if (values.length !== 6) throw new Error('invalid_arguments');
  for (let index = 0; index < values.length; index += 2) {
    const flag = values[index];
    if (!Object.hasOwn(flags, flag) || Object.hasOwn(options, flags[flag])) throw new Error('invalid_arguments');
    options[flags[flag]] = values[index + 1];
  }
  console.log(JSON.stringify(stageStartupPayloadHandoff(options)));
} catch (error) {
  const known = new Set(['invalid_arguments', 'invalid_evidence_directory', 'installed_baseline_unverified',
    'payload_snapshot_changed', 'payload_update_out_of_scope', 'source_payload_invalid', 'installed_manifest_invalid']);
  console.log(JSON.stringify({ ok: false, error: known.has(error.code) ? error.code :
    error.message === 'invalid_arguments' ? 'invalid_arguments' : 'handoff_failed', installed: false }));
  process.exitCode = 1;
}
