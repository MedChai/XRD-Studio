const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function load(file, imports = {}, window = {}, localStorage) {
  const source = readFileSync(join(__dirname, '../src/features/update', file), 'utf8');
  const { outputText } = ts.transpileModule(source.replaceAll('import.meta.env.DEV', 'false'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  new Function('exports', 'require', 'window', 'localStorage', outputText)(
    result, name => imports[name] ?? require(name), window, localStorage,
  );
  return result;
}

const policy = load('updatePolicy.ts');
const { shouldRunAutoCheck, shouldPromptUpdate, normalizeMirrorPrefix, buildEndpointUrls, formatBytes } = policy;
const defaults = policy.readUpdatePrefs();
const day = 24 * 60 * 60 * 1000;

test('daily checks run on first launch and at the exact 24 hour boundary', () => {
  assert.equal(shouldRunAutoCheck(defaults, 1, false, 'startup'), true);
  assert.equal(shouldRunAutoCheck(defaults, 1, false, 'periodic'), false);
  for (const trigger of ['startup', 'periodic']) {
    const prefs = { ...defaults, lastCheckedAt: 10 };
    assert.equal(shouldRunAutoCheck(prefs, day + 9, false, trigger), false);
    assert.equal(shouldRunAutoCheck(prefs, day + 10, false, trigger), true);
    assert.equal(shouldRunAutoCheck(prefs, day + 11, true, trigger), false);
    assert.equal(shouldRunAutoCheck({ ...prefs, frequency: 'manual' }, day + 10, false, trigger), false);
    assert.equal(shouldRunAutoCheck({ ...prefs, frequency: 'startup' }, 11, false, trigger), trigger === 'startup');
    assert.equal(shouldRunAutoCheck({ ...prefs, frequency: 'startup' }, 11, true, trigger), false);
  }
});

test('only the explicitly skipped version is suppressed', () => {
  assert.equal(shouldPromptUpdate('1.2.0', '1.2.0'), false);
  assert.equal(shouldPromptUpdate('1.2.1', '1.2.0'), true);
  assert.equal(shouldPromptUpdate('1.2.0', null), true);
});

test('mirror prefixes normalize safely and always retain the configured official endpoint', () => {
  const official = require('../src-tauri/tauri.conf.json').plugins.updater.endpoints[0];
  assert.deepEqual(buildEndpointUrls(''), [official]);
  assert.deepEqual(buildEndpointUrls(' https://gh-proxy.com/// '), ['https://gh-proxy.com/' + official, official]);
  assert.equal(normalizeMirrorPrefix('http://localhost:8000/proxy'), 'http://localhost:8000/proxy/');
  for (const value of ['ftp://mirror', 'javascript:alert(1)', 'https://', 'https://a b/', 'https://x?q', 'https://x/#', 'https://a:b@x']) {
    assert.equal(normalizeMirrorPrefix(value), '');
    assert.deepEqual(buildEndpointUrls(value), [official]);
  }
});

test('preferences tolerate corrupt storage and round-trip in the dedicated key', () => {
  const map = new Map([['xrd-update-prefs', '{']]);
  const p = load('updatePolicy.ts', {}, {}, { getItem: k => map.get(k), setItem: (k,v) => map.set(k,v) });
  assert.deepEqual(p.readUpdatePrefs(), defaults);
  const prefs = { ...defaults, skippedVersion: '1.2.3', frequency: 'manual', lastCheckedAt: 30 };
  p.saveUpdatePrefs(prefs);
  assert.deepEqual(JSON.parse(map.get('xrd-update-prefs')), prefs);
  assert.deepEqual(p.readUpdatePrefs(), prefs);
});

test('download units use byte counts and binary thresholds', () => {
  assert.deepEqual([NaN, -1, 0, 1023, 1024, 1.5 * 1024 ** 2, 1024 ** 3].map(formatBytes),
    ['0 B', '0 B', '0 B', '1023 B', '1.0 KB', '1.5 MB', '1.0 GB']);
});

function harness({ saved = true, failDownload = false, failInstall = false, mirror = false } = {}) {
  const events = [];
  const sync = { syncing: false };
  class FakeUpdate {
    version = '1.2.3';
    async download(cb) {
      events.push('download');
      cb({ event: 'Started', data: { contentLength: 10 } });
      cb({ event: 'Progress', data: { chunkLength: 10 } });
      cb({ event: 'Finished' });
      if (failDownload) throw new Error('signature');
      events.push('verified');
    }
    async install() { events.push('install'); if (failInstall) throw new Error('installer'); }
    async close() { events.push('close'); }
  }
  const imports = {
    '../../../package.json': { version: '1.2.2' },
    './updatePolicy': { ...policy, readUpdatePrefs: () => ({ ...defaults, mirrorPrefix: mirror ? 'https://example.org/' : '' }) },
    '../../i18n': { t: { update: { saveFailed: 'unsaved', syncing: 'syncing' } } },
    '../../stores': {
      useSyncStore: { getState: () => sync },
      useAnalysisStore: { getState: () => ({ flushEdits: async () => { events.push('flush'); return saved; } }) },
      useUiStore: { getState: () => ({ showToast: (_, msg) => events.push(msg) }) },
    },
    '@tauri-apps/api/core': { invoke: async command => { events.push(command); return {}; } },
    '@tauri-apps/api/app': {}, '@tauri-apps/plugin-opener': {},
    '@tauri-apps/plugin-process': { relaunch: async () => { events.push('relaunch'); } },
    '@tauri-apps/plugin-updater': { Update: FakeUpdate, check: async () => { events.push('check'); return new FakeUpdate(); } },
  };
  const store = load('updateStore.ts', imports, { __TAURI_INTERNALS__: {} }).useUpdateStore;
  return { state: store.getState, events, sync };
}

test('skipped versions stay silent until a manual check and replaced resources close', async () => {
  const { state, events } = harness();
  await state().checkForUpdates();
  state().skipCurrentAvailable();
  await state().checkForUpdates({ silent: true });
  assert.equal(state().dialogOpen, false);
  await state().checkForUpdates();
  assert.equal(state().dialogOpen, true);
  assert.ok(state().prefs.lastCheckedAt > 0);
  assert.deepEqual(events, ['check', 'check', 'close', 'check', 'close']);
});

test('sync and failed signature or failed save prevent engine shutdown', async () => {
  for (const [options, expected] of [[{ failDownload: true }, ['download']], [{ saved: false }, ['download', 'verified', 'flush']]]) {
    const { state, events, sync } = harness(options);
    await state().checkForUpdates();
    sync.syncing = true;
    await state().downloadAndInstall();
    sync.syncing = false;
    await state().downloadAndInstall();
    assert.equal(state().status, 'error');
    assert.deepEqual(events, ['check', 'syncing', ...expected]);
  }
});

test('install follows verification and save, failed installation re-enables the engine', async () => {
  for (const failInstall of [false, true]) {
    const { state, events } = harness({ failInstall });
    await state().checkForUpdates();
    await state().downloadAndInstall();
    assert.deepEqual(events, ['check', 'download', 'verified', 'flush', 'shutdown_engine', 'install', failInstall ? 'resume_engine' : 'relaunch']);
  }
});

test('mirror download failure retries GitHub without stopping the engine', async () => {
  const { state, events } = harness({ mirror: true, failDownload: true });
  await state().checkForUpdates();
  await state().downloadAndInstall();
  assert.deepEqual(events, ['check_update_mirror', 'download', 'check', 'close', 'download']);
});

test('release helpers validate SemVer and generate the Windows manifest', { skip: process.platform !== 'win32' }, () => {
  const code = `
    $ErrorActionPreference='Stop'
    $ProgressPreference='SilentlyContinue'
    . ..\\scripts\\release-helpers.ps1
    foreach ($invalid in '1.2', '01.2.3', '2.0.0-beta', '1.2.3', '1.2.2') {
      try { Get-ReleaseVersion '1.2.3' $invalid | Out-Null } catch { continue }
      throw "Accepted $invalid"
    }
    foreach ($bump in 'patch', 'minor', 'major', '3.4.5') { Get-ReleaseVersion '1.2.3' $bump }
    New-UpdateManifest '1.2.4' "line 1\`nline 2" ' signed ' ([datetime]'2026-01-01T00:00:00Z')
  `;
  const output = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { cwd: join(__dirname, '..'), encoding: 'utf8' });
  const lines = output.split(/\r?\n/);
  assert.deepEqual(lines.splice(0, 4), ['1.2.4', '1.3.0', '2.0.0', '3.4.5']);
  assert.deepEqual(JSON.parse(lines.join('\n')), {
    version: '1.2.4', notes: 'line 1\nline 2', pub_date: '2026-01-01T00:00:00Z',
    platforms: { 'windows-x86_64': { signature: 'signed', url: 'https://github.com/MedChai/XRD-Studio/releases/download/v1.2.4/XRD-Studio_1.2.4_x64-setup.exe' } },
  });
});
