import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareWindowsGraphicalRelease } from '../native/bootstrap/windows-release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const flags = new Map(), args = process.argv.slice(2);
    const names = ['--combined-release-dir', '--combined-release-receipt', '--graphical-installer',
      '--publisher-thumbprint', '--output-dir'];
    for (let index = 0; index < args.length; index++) {
      const flag = args[index], value = args[++index];
      if (!names.includes(flag) || flags.has(flag) || typeof value !== 'string' || !value || value.startsWith('--')) {
        throw new Error('invalid_arguments');
      }
      flags.set(flag, flag === '--publisher-thumbprint' ? value : path.resolve(value));
    }
    if (flags.size !== names.length) throw new Error('invalid_arguments');
    const receiptFile = flags.get('--combined-release-receipt');
    const info = fs.lstatSync(receiptFile, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.size <= 0n || info.size > 65536n) {
      throw new Error('invalid_combined_release_receipt');
    }
    const buildReceipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    const releaseVersion = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;
    const result = prepareWindowsGraphicalRelease(flags.get('--combined-release-dir'), buildReceipt,
      releaseVersion, flags.get('--graphical-installer'), flags.get('--publisher-thumbprint'), flags.get('--output-dir'));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(/^[a-z_]{1,80}$/.test(error.message) ? error.message : 'graphical_release_preparation_failed');
    process.exitCode = 1;
  }
}
