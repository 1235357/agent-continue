import fs from 'node:fs';
import path from 'node:path';
import { readReleasePointer, verifyImmutableReleaseDir } from '../bridge/release-manager.mjs';

function label(file, pattern) {
  const hits = [...fs.readFileSync(file, 'utf8').matchAll(pattern)];
  return hits.length === 1 ? hits[0][1] : null;
}

function inspect(root, slot) {
  const record = readReleasePointer(root, slot + '-release.json');
  if (!record.valid) return { state: record.exists ? 'InvalidPointer' : 'Missing' };
  const p = record.pointer;
  const verified = verifyImmutableReleaseDir(root, p.releaseId, { expectedManifestSha256: p.manifestSha256 });
  if (!verified.ok) return { state: 'Unverified', error: verified.error };
  const bridge = label(path.join(verified.releaseDir, 'bridge', 'streamable-http-server.mjs'),
    /^const BRIDGE_VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/gm);
  const mcp = label(verified.mcpEntry, /^export const SERVER_VERSION\s*=\s*['"](\d+\.\d+\.\d+)['"]/gm);
  const manifest = verified.manifest.version;
  const version = p.version;
  if (![version, manifest, bridge, mcp].every(v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v))) {
    return { state: 'LabelsUnavailable' };
  }
  const match = [bridge, mcp, manifest].every(v => v === version) && p.releaseId.startsWith(version + '-');
  return { state: match ? 'LabelsMatch' : 'LabelsDiffer', version, manifest, bridge, mcp };
}

const root = process.argv[2] || path.join(process.env.LOCALAPPDATA, 'AgentContinueBridge');
const report = {};
for (const slot of ['current', 'previous']) {
  try { report[slot] = inspect(root, slot); }
  catch { report[slot] = { state: 'Unverified' }; }
}
console.log(JSON.stringify(report));
if (report.current.state !== 'LabelsMatch' || !['Missing', 'LabelsMatch'].includes(report.previous.state)) {
  process.exitCode = 1;
}
