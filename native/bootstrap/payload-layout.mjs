export const BOOTSTRAP_VERSION = '0.3.0';
export const PROVIDER = Object.freeze({ name: '@wonderwhy-er/desktop-commander', version: '0.3.1' });
// Ordinary/current-account closure. host.mjs loads windows-admin-owner.mjs only
// with --administrator-owner; build-windows-administrator-bundle.mjs supplies
// that protected sidecar and its dependencies separately, never in this payload.
export const RUNTIME_FILES = Object.freeze([
  'device-native-host.mjs', 'device-operations.mjs', 'device-owner.mjs', 'device-server.mjs', 'device-ssh.mjs',
  'host.mjs', 'lifecycle.mjs', 'official-startup-maintenance.mjs', 'official-startup-runtime.mjs', 'official-startup.mjs',
  'operation-receipts.mjs', 'package-lock.json', 'package.json', 'prepared-process.mjs',
  'process-observation.mjs', 'profile.mjs', 'research-handoff.mjs', 'research-runner.mjs', 'runtime-diagnostics.mjs', 'runtime.mjs', 'setup-cli.mjs',
  'tunnel-pins.json', 'upstream-pin.json', 'windows-child.mjs', 'windows-full-mcp.mjs', 'windows-process-query.cs',
]);
export const PACKAGE_FILES = Object.freeze(['bin.mjs', 'bootstrap.mjs', 'browser-control.mjs', 'browser-wake-registration.mjs', 'client-acquisition.mjs', 'device-enrollment.mjs', 'device-setup.mjs', 'payload-layout.mjs', 'payload-audit.mjs', 'package.json', 'install-plan.mjs', 'registration-guidance.mjs', 'registration-plan.mjs', 'registration-render.mjs', 'registration-status.mjs', 'registration-status-view.mjs', 'registration-execution.mjs', 'registration-writer.mjs', 'registry-win.mjs', 'runtime-precheck.mjs', 'ssh-preflight.mjs', 'README.md', 'LICENSE', 'Prepare-ReleaseNative.ps1', 'native-publishers.json', 'install.ps1', 'install.cmd']);
