#!/usr/bin/env node
/**
 * Linux (Xvfb) smoke test for the real packaged 安修卫士 app.
 *
 * Launches a packaged Linux executable through Playwright's Electron launcher
 * and verifies:
 *   - the app starts and stays alive (no startup crash);
 *   - a BrowserWindow appears, the renderer mounts and the real preload API is
 *     exposed (no mock/demo badge);
 *   - navigation across at least two pages (事件中心 / 规则与区域 / 系统设置 / 总览);
 *   - the real ONNX detection chain works end to end:
 *       renderer → preload IPC → main → worker_threads → onnxruntime → IPC
 *     using tests/fixtures/sample-ppe.jpg (asserts persons >= 2);
 *   - no uncaught page errors;
 *   - a screenshot + JSON/text report are written even on failure.
 *
 * It does NOT depend on any particular electron-builder output file name.
 * Point it at the installed executable or any packaged binary:
 *
 *   SMOKE_EXECUTABLE=/opt/安修卫士/auto-repair-guard \
 *     xvfb-run -a -s "-screen 0 1440x900x24" node scripts/smoke-linux.mjs
 *   node scripts/smoke-linux.mjs --exe /usr/bin/auto-repair-guard
 *   node scripts/smoke-linux.mjs --exe release/results-unpacked/auto-repair-guard
 *   node scripts/smoke-linux.mjs --exe "$PWD/AutoRepairGuard-1.2.1-x86_64.AppImage"
 *   node scripts/smoke-linux.mjs --check          # prerequisites only, no launch
 *   node scripts/smoke-linux.mjs --dev            # dev runtime via node_modules/electron
 *
 * Default executable lookup (when --exe/SMOKE_EXECUTABLE is not set):
 *   /opt/安修卫士/auto-repair-guard, /usr/bin/auto-repair-guard,
 *   release/linux-unpacked/auto-repair-guard
 * Symlinks (e.g. /usr/bin/auto-repair-guard) are resolved before launch so
 * Electron finds resources/ next to the real binary.
 *
 * Environment / profile isolation:
 *   AR_DATA_DIR=<repo>/test-results/linux-smoke-data/<label>
 *   XDG_CONFIG_HOME / XDG_CACHE_HOME / XDG_DATA_HOME / XDG_STATE_HOME point
 *   into <repo>/test-results/linux-smoke-profile/<label>/
 * so a smoke run never reads or writes the developer's real app data, PIN,
 * config, autostart entries or Chromium profile. Both directories are wiped
 * at the start of each run.
 *
 * Xvfb / Chromium notes:
 *   - Run under `xvfb-run -a -s "-screen 0 1440x900x24"`; a missing DISPLAY
 *     fails fast with a hint.
 *   - Defaults append `--no-sandbox --ozone-platform=x11 --disable-gpu
 *     --disable-dev-shm-usage` (Ubuntu 24.04 AppArmor often needs the first;
 *     the app's desktop entry uses X11/XWayland by default). Override with
 *     SMOKE_ELECTRON_ARGS (whitespace separated).
 *   - AppImage: when the executable ends in .AppImage, APPIMAGE_EXTRACT_AND_RUN=1
 *     is set automatically (unless already set) so no FUSE is required.
 *     Set SMOKE_APPIMAGE_FUSE=1 to launch the AppImage the normal double-click
 *     way through FUSE (requires /dev/fuse + libfuse2); APPIMAGE_EXTRACT_AND_RUN
 *     is then left unset.
 *
 * Env:
 *   SMOKE_EXECUTABLE   packaged executable (overrides default lookup)
 *   SMOKE_LABEL        report label (default dev | packaged)
 *   SMOKE_REPORT_DIR   report output dir (default test-results/linux-smoke)
 *   SMOKE_ELECTRON_ARGS extra Electron/Chromium switches (whitespace separated)
 *   SMOKE_APPIMAGE_FUSE=1 launch AppImage via FUSE instead of extract-and-run
 *   SMOKE_REPORT_KEEP_DATA=1 keep the isolated data/profile directories
 *
 * Exit code 0 = all checks passed, 1 = failed.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

function argValue(name, fallback) {
  const inline = argv.find((item) => item.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = argv.indexOf(name);
  if (index >= 0) {
    const next = argv[index + 1];
    if (next && !next.startsWith('--')) return next;
  }
  return fallback;
}

const flags = new Set(argv.filter((item) => item.startsWith('--')));
const checkOnly = flags.has('--check');
const devMode = flags.has('--dev');
const help = flags.has('--help') || flags.has('-h');
const knownValueFlags = new Set(['--exe', '--label']);
const unknownFlags = [...flags].filter(
  (item) => !['--check', '--dev', '--help', '--no-sandbox'].includes(item) && !knownValueFlags.has(item),
);
if (help) {
  console.log(
    'Usage: node scripts/smoke-linux.mjs [--exe <packaged executable>] [--label <name>] [--dev] [--check] [--no-sandbox]\n' +
      'Env: SMOKE_EXECUTABLE, SMOKE_LABEL, SMOKE_REPORT_DIR, SMOKE_ELECTRON_ARGS\n' +
      'Run under xvfb-run on a headless host.',
  );
  process.exit(0);
}
if (unknownFlags.length > 0) {
  console.error(`Unknown option(s): ${unknownFlags.join(', ')}\nUsage: node scripts/smoke-linux.mjs [--exe <path>] [--label <name>] [--dev] [--check]`);
  process.exit(2);
}

const label = (process.env.SMOKE_LABEL || (devMode ? 'dev' : 'packaged')).replace(/[^a-zA-Z0-9_-]/g, '-');
const reportDir = path.resolve(root, process.env.SMOKE_REPORT_DIR || 'test-results/linux-smoke');
const reportTextPath = path.join(reportDir, `report-${label}.txt`);
const reportJsonPath = path.join(reportDir, `report-${label}.json`);
const screenshotPath = path.join(reportDir, `smoke-${label}.png`);
const dataDir = path.join(root, 'test-results', 'linux-smoke-data', label);
const profileDir = path.join(root, 'test-results', 'linux-smoke-profile', label);
const xdgConfigHome = path.join(profileDir, 'config');
const xdgCacheHome = path.join(profileDir, 'cache');
const xdgDataHome = path.join(profileDir, 'data');
const xdgStateHome = path.join(profileDir, 'state');

const CORE_UI_WORDS = ['安修卫士', '总览', '实时画面', '事件中心', '规则与区域', '报表', '系统设置', '安全帽', '告警', '监测'];
const FIXTURE_PATH = path.join(root, 'tests', 'fixtures', 'sample-ppe.jpg');
const MIN_DETECTED_PERSONS = 2;
const DEFAULT_ARGS = ['--no-sandbox', '--ozone-platform=x11', '--disable-gpu', '--disable-dev-shm-usage'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function tail(text, max = 4000) {
  if (!text) return '';
  return text.length > max ? `…${text.slice(-max)}` : text;
}
function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function resolveUserPath(value) {
  return path.isAbsolute(value) ? value : path.resolve(root, value);
}
function extraElectronArgs() {
  const raw = process.env.SMOKE_ELECTRON_ARGS;
  let args;
  if (raw !== undefined) args = raw.split(/\s+/).filter(Boolean);
  else args = [...DEFAULT_ARGS];
  // --no-sandbox is accepted as an explicit flag too; avoid duplicates.
  if (flags.has('--no-sandbox') && !args.includes('--no-sandbox')) args.unshift('--no-sandbox');
  return args;
}

/**
 * Resolve the executable without depending on electron-builder artifact names.
 * Returns { requested, executablePath, isAppImage, symlinkResolved } or throws.
 */
function resolveLaunchTarget() {
  if (devMode) {
    let electronPath;
    try {
      electronPath = require('electron');
    } catch (error) {
      throw new Error(`Electron dev runtime unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {
      requested: electronPath,
      executablePath: electronPath,
      isAppImage: false,
      symlinkResolved: false,
      cwd: root,
      args: [...extraElectronArgs(), '.'],
    };
  }

  const explicit = argValue('--exe', process.env.SMOKE_EXECUTABLE || '');
  const candidates = explicit
    ? [resolveUserPath(explicit)]
    : [
        '/opt/安修卫士/auto-repair-guard',
        '/usr/bin/auto-repair-guard',
        path.join(root, 'release', 'linux-unpacked', 'auto-repair-guard'),
      ];
  const existing = candidates.find((candidate) => existsSync(candidate));
  if (!existing) {
    if (explicit) throw new Error(`SMOKE_EXECUTABLE/--exe not found: ${explicit}`);
    throw new Error(
      `Packaged Linux executable not found. Pass --exe <path> or set SMOKE_EXECUTABLE. Looked for:\n  ${candidates.join('\n  ')}`,
    );
  }
  let stat;
  try {
    stat = statSync(existing);
  } catch (error) {
    throw new Error(`Cannot stat executable ${existing}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${existing}`);
  if ((stat.mode & 0o111) === 0) throw new Error(`Not executable: ${existing}`);
  let executablePath = existing;
  let symlinkResolved = false;
  try {
    const real = realpathSync(existing);
    if (real !== existing) {
      executablePath = real;
      symlinkResolved = true;
    }
  } catch {
    /* keep original if realpath fails */
  }
  const isAppImage = /\.AppImage$/i.test(executablePath);
  return {
    requested: existing,
    executablePath,
    isAppImage,
    symlinkResolved,
    cwd: path.dirname(executablePath),
    args: [...extraElectronArgs()],
  };
}

function prepareIsolation() {
  if (process.env.SMOKE_REPORT_KEEP_DATA !== '1') {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(profileDir, { recursive: true, force: true });
  }
  mkdirSync(dataDir, { recursive: true });
  for (const dir of [xdgConfigHome, xdgCacheHome, xdgDataHome, xdgStateHome]) mkdirSync(dir, { recursive: true });
}

function buildLaunchEnv(target) {
  const env = {
    ...process.env,
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    AR_DATA_DIR: dataDir,
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_CACHE_HOME: xdgCacheHome,
    XDG_DATA_HOME: xdgDataHome,
    XDG_STATE_HOME: xdgStateHome,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.VITE_DEV_SERVER_URL;
  const plainAppImage = process.env.SMOKE_APPIMAGE_FUSE === '1';
  if (target?.isAppImage && env.APPIMAGE_EXTRACT_AND_RUN === undefined && !plainAppImage) {
    env.APPIMAGE_EXTRACT_AND_RUN = '1';
  }
  return env;
}

function reportText(result) {
  const lines = [
    `# Linux Electron smoke report — ${result.label}`,
    '',
    `- Time (UTC): ${result.timestamp}`,
    `- Mode: ${result.mode}${result.executable ? ` (${result.executable})` : ''}`,
    `- Requested executable: ${result.requestedExecutable || '(default)'}`,
    result.symlinkResolved ? '- Symlink resolved to the real binary before launch' : '',
    `- Host: ${process.platform}/${process.arch}, Node ${process.version}`,
    `- Display: ${result.display ?? '(unset)'}`,
    `- Launch args: ${JSON.stringify(result.args || [])}`,
    `- AppImage extract-and-run: ${result.appImageExtractAndRun ? 'yes (APPIMAGE_EXTRACT_AND_RUN=1)' : 'no'}`,
    `- AR_DATA_DIR: ${result.dataDir}`,
    `- XDG_CONFIG_HOME: ${result.xdgConfigHome}`,
    `- Result: ${result.ok ? 'PASS' : 'FAIL'}`,
    result.error ? `- Error: ${result.error}` : '',
    `- Window title: ${JSON.stringify(result.title ?? null)}`,
    `- URL: ${result.url ?? '(unknown)'}`,
    `- Body text length: ${result.bodyLength ?? 0}`,
    `- Screenshot: ${result.screenshot ? path.relative(root, result.screenshot) : '(not captured)'}`,
    '',
    '## Checks',
    ...(result.checks || []).map((item) => `- [${item.ok ? 'x' : ' '}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`),
    '',
    '## Navigation',
    ...(result.navigation?.length
      ? result.navigation.map((item) => `- [${item.ok ? 'x' : ' '}] ${item.label} → ${item.testId}${item.error ? ` — ${item.error}` : ''}`)
      : ['- (not run)']),
    '',
    '## Body text (start)',
    '```',
    result.bodyStart || '(empty)',
    '```',
    '',
    '## Detection chain (renderer → preload → IPC → worker → ONNX)',
    result.detection
      ? [
          `- Fixture: tests/fixtures/sample-ppe.jpg (assert persons >= ${MIN_DETECTED_PERSONS})`,
          `- IPC round trip (Node wall clock): ${result.ipcRoundTripMs ?? '?'} ms`,
          '```json',
          JSON.stringify(result.detection, null, 2),
          '```',
        ].join('\n')
      : '(not run)',
    '',
    '## Uncaught renderer errors',
    result.pageErrors?.length ? result.pageErrors.map((item) => `- ${item}`).join('\n') : '(none)',
    '',
    '## Console error/warning messages',
    result.consoleErrors?.length || result.consoleWarnings?.length
      ? [
          ...(result.consoleErrors || []).map((item) => `- [error] ${item}`),
          ...(result.consoleWarnings || []).map((item) => `- [warning] ${item}`),
        ].join('\n')
      : '(none)',
    '',
    '## Main-process stderr (tail)',
    '```',
    tail(result.stderrTail || '', 3000) || '(empty)',
    '```',
    '',
    ...(result.mainStderrTail ? ['## App stderr (tail)', '```', result.mainStderrTail, '```', ''] : []),
    '',
  ];
  return lines.filter((line, index, arr) => !(line === '' && arr[index - 1] === '')).join('\n');
}

function writeReports(result) {
  try {
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(reportJsonPath, JSON.stringify(result, null, 2), 'utf8');
    writeFileSync(reportTextPath, reportText(result), 'utf8');
    console.log(`[smoke] report: ${path.relative(root, reportTextPath)}`);
  } catch (error) {
    console.error(`[smoke] could not write report: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function runCheck() {
  let failed = false;
  console.log('== smoke-linux --check ==');
  console.log(`node: ${process.version}  platform: ${process.platform}/${process.arch}  mode: ${devMode ? 'dev' : 'packaged'}`);
  console.log(`display: ${process.env.DISPLAY || '(unset)'}`);
  if (!process.env.DISPLAY) {
    failed = true;
    console.error('[fail] DISPLAY is not set. Run under: xvfb-run -a -s "-screen 0 1440x900x24" node scripts/smoke-linux.mjs ...');
  } else {
    console.log('[ok]   DISPLAY is set (Xvfb/X11 expected)');
  }
  try {
    const playwright = require('playwright-core');
    if (typeof playwright._electron?.launch !== 'function') throw new Error('playwright-core does not export _electron.launch');
    console.log('[ok]   playwright-core _electron is loadable');
  } catch (error) {
    failed = true;
    console.error(`[fail] playwright-core unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!existsSync(FIXTURE_PATH)) {
    failed = true;
    console.error('[fail] detection fixture missing: tests/fixtures/sample-ppe.jpg');
  } else {
    console.log(`[ok]   detection fixture: tests/fixtures/sample-ppe.jpg (${statSync(FIXTURE_PATH).size} bytes)`);
  }
  try {
    const target = resolveLaunchTarget();
    const stat = statSync(target.executablePath);
    console.log(`[ok]   executable: ${target.requested}${target.symlinkResolved ? ` → ${target.executablePath}` : ''} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);
    console.log(`[ok]   launch args: ${JSON.stringify(target.args)}${target.isAppImage ? ` (AppImage; ${process.env.SMOKE_APPIMAGE_FUSE === '1' && process.env.APPIMAGE_EXTRACT_AND_RUN === undefined ? 'FUSE/plain' : 'extract-and-run'})` : ''}`);
  } catch (error) {
    failed = true;
    console.error(`[fail] ${error instanceof Error ? error.message : String(error)}`);
  }
  console.log(failed ? 'check FAILED' : 'check OK');
  return failed ? 1 : 0;
}

function resolvePlaywright() {
  const playwright = require('playwright-core');
  if (typeof playwright._electron?.launch !== 'function') throw new Error('_electron.launch is not exported by playwright-core');
  return playwright;
}

async function main() {
  if (checkOnly) return runCheck();

  const result = {
    label,
    mode: devMode ? 'dev' : 'packaged',
    timestamp: new Date().toISOString(),
    executable: null,
    requestedExecutable: null,
    symlinkResolved: false,
    display: process.env.DISPLAY || null,
    args: [],
    appImageExtractAndRun: false,
    dataDir,
    xdgConfigHome,
    title: null,
    url: null,
    bodyLength: 0,
    bodyStart: '',
    navigation: [],
    detection: null,
    ipcRoundTripMs: null,
    screenshot: null,
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
    mainConsoleErrors: [],
    stderrTail: '',
    mainStderrTail: '',
    checks: [],
    ok: false,
    error: null,
  };

  let electronApp = null;
  let page = null;
  let exitCode = 1;
  let mainStderr = '';
  let mainStdout = '';
  let processExited = false;
  let exitCodeValue = null;
  let pageCrashed = false;

  function pushCheck(name, passed, detail = '') {
    result.checks.push({ name, ok: Boolean(passed), detail });
    console.log(`${passed ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  }

  const watch = setTimeout(() => {
    console.error('SMOKE WATCHDOG: overall timeout reached, aborting.');
    try {
      electronApp?.process()?.kill();
    } catch {
      /* ignore */
    }
    process.exit(1);
  }, 420_000);
  watch.unref?.();

  try {
    if (process.platform !== 'linux') throw new Error(`smoke-linux only runs on Linux (got ${process.platform}).`);
    if (!process.env.DISPLAY) {
      throw new Error('DISPLAY is not set. Run under: xvfb-run -a -s "-screen 0 1440x900x24" node scripts/smoke-linux.mjs ...');
    }
    const playwright = resolvePlaywright();
    const target = resolveLaunchTarget();
    result.executable = target.executablePath;
    result.requestedExecutable = target.requested;
    result.symlinkResolved = target.symlinkResolved;
    result.args = target.args;
    pushCheck('packaged executable found', true, target.requested);
    prepareIsolation();
    const launchEnv = buildLaunchEnv(target);
    result.appImageExtractAndRun = launchEnv.APPIMAGE_EXTRACT_AND_RUN === '1' && target.isAppImage;
    if (target.isAppImage) result.args = [...target.args];
    console.log(`[smoke] launching: ${target.executablePath}`);
    console.log(`[smoke] args: ${JSON.stringify(target.args)}`);
    console.log(`[smoke] isolated data: ${dataDir}`);
    console.log(`[smoke] isolated profile: ${profileDir}`);

    electronApp = await playwright._electron.launch({
      executablePath: target.executablePath,
      args: target.args,
      cwd: target.cwd,
      env: launchEnv,
      timeout: 180_000,
    });
    pushCheck('Electron launched', true);

    const child = electronApp.process();
    if (child) {
      child.stdout?.on('data', (chunk) => {
        mainStdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk) => {
        mainStderr += chunk.toString();
      });
      child.on('exit', (code, signal) => {
        processExited = true;
        exitCodeValue = code;
        if (signal) console.error(`[smoke] app exited with signal ${signal}`);
      });
    }
    electronApp.on('console', (message) => {
      try {
        if (message.type() === 'error') result.mainConsoleErrors.push(String(message.text()).slice(0, 2000));
      } catch {
        /* ignore */
      }
    });

    page = await withTimeout(electronApp.firstWindow({ timeout: 120_000 }), 130_000, 'first BrowserWindow');
    pushCheck('BrowserWindow created', true);
    result.url = page.url();
    page.on('console', (message) => {
      try {
        const type = message.type();
        if (type === 'error') result.consoleErrors.push(message.text().slice(0, 2000));
        else if (type === 'warning') result.consoleWarnings.push(message.text().slice(0, 2000));
      } catch {
        /* ignore */
      }
    });
    page.on('pageerror', (error) => {
      result.pageErrors.push(String(error?.stack || error).slice(0, 4000));
    });
    page.on('crash', () => {
      pageCrashed = true;
    });

    await withTimeout(page.waitForLoadState('domcontentloaded', { timeout: 60_000 }), 65_000, 'DOMContentLoaded').catch((error) => {
      console.log(`[note] DOMContentLoaded wait: ${error instanceof Error ? error.message : String(error)}`);
    });
    await page.getByTestId('page-overview').waitFor({ state: 'visible', timeout: 60_000 }).catch(() => undefined);
    await page.waitForFunction(() => Boolean(window.autoRepairAPI), null, { timeout: 30_000 }).catch(() => undefined);

    // Wait for meaningful renderer content instead of trusting the window title.
    const deadline = Date.now() + 45_000;
    let state = { title: '', url: page.url(), text: '', rootChildren: null };
    while (Date.now() < deadline) {
      if (pageCrashed || processExited) break;
      try {
        state = await withTimeout(
          page.evaluate(() => ({
            title: document.title || '',
            url: location.href,
            text: (document.body?.innerText || '').replace(/\r/g, '').trim(),
            rootChildren: document.querySelector('#root')?.childElementCount ?? null,
          })),
          10_000,
          'reading page state',
        );
      } catch {
        /* renderer may still be starting */
      }
      if (state.text.length > 0) break;
      await sleep(500);
    }
    result.title = state.title;
    result.url = state.url;
    result.bodyLength = state.text.length;
    result.bodyStart = state.text.slice(0, 1200);

    pushCheck('renderer produced body text', state.text.length > 0, `${state.text.length} chars`);
    const titleHasName = /安修/.test(state.title);
    const bodyHasName = /安修卫士/.test(state.text);
    const bodyHasCoreWord = CORE_UI_WORDS.some((word) => state.text.includes(word));
    pushCheck(
      'UI identity (title contains 安修 or core UI text visible)',
      titleHasName || bodyHasName || bodyHasCoreWord,
      `title=${JSON.stringify(state.title)}`,
    );

    const apiInfo = await page
      .evaluate(async () => {
        try {
          const api = window.autoRepairAPI;
          if (!api) return { hasApi: false };
          const info = typeof api.getAppInfo === 'function' ? await api.getAppInfo() : null;
          return {
            hasApi: true,
            detect: typeof api.detect === 'function',
            listEvents: typeof api.listEvents === 'function',
            info: info
              ? {
                  version: info.version ?? null,
                  isPackaged: info.isPackaged ?? null,
                  platform: info.platform ?? null,
                  models: Array.isArray(info.models) ? info.models.length : null,
                }
              : null,
          };
        } catch (error) {
          return { hasApi: true, error: String(error?.message || error) };
        }
      })
      .catch((error) => ({ hasApi: false, error: String(error?.message || error) }));
    pushCheck('preload API window.autoRepairAPI available', Boolean(apiInfo.hasApi) && Boolean(apiInfo.detect), apiInfo.error || '');
    if (apiInfo.info) {
      if (apiInfo.info.isPackaged === true || devMode) {
        pushCheck('app reports packaged runtime', apiInfo.info.isPackaged === true || devMode, `isPackaged=${apiInfo.info.isPackaged}, version=${apiInfo.info.version}`);
      } else {
        pushCheck('app reports packaged runtime', false, `isPackaged=${JSON.stringify(apiInfo.info.isPackaged)}`);
      }
      if (apiInfo.info.platform) {
        pushCheck('app reports linux platform', apiInfo.info.platform === 'linux', `platform=${apiInfo.info.platform}`);
      }
    }
    const demoBadgeCount = await page.locator('.mode-tag').count().catch(() => 0);
    pushCheck('demo/mock badge absent (real Electron mode)', demoBadgeCount === 0, `mode-tag count=${demoBadgeCount}`);

    // Navigate across pages using the production top navigation. The pages are
    // mounted (some hidden), so visibility is asserted after each click.
    async function navigate(labelText, testId) {
      const item = { label: labelText, testId, ok: false, error: null };
      try {
        await page.locator('.nav-tab').filter({ hasText: labelText }).first().click({ timeout: 10_000 });
        await page.getByTestId(testId).waitFor({ state: 'visible', timeout: 15_000 });
        await page.waitForTimeout(350);
        item.ok = true;
        console.log(`[nav] ${labelText} → ${testId}`);
      } catch (error) {
        item.error = error instanceof Error ? error.message : String(error);
        console.log(`[nav] FAILED ${labelText}: ${item.error}`);
      }
      result.navigation.push(item);
      return item;
    }
    await navigate('事件中心', 'page-events');
    await navigate('规则与区域', 'page-rules');
    await navigate('系统设置', 'page-settings');
    await navigate('总览', 'page-overview');
    const navOk = result.navigation.filter((item) => item.ok).length;
    pushCheck('navigation across pages (>= 2)', navOk >= 2, `${navOk}/${result.navigation.length} navigations ok`);

    // Screenshot of the real packaged UI (evidence, not a pass/fail assertion).
    result.screenshot = screenshotPath;
    try {
      await page.waitForTimeout(700);
      await withTimeout(page.screenshot({ path: screenshotPath, timeout: 30_000 }), 35_000, 'capturing screenshot');
      console.log(`[smoke] screenshot: ${path.relative(root, screenshotPath)}`);
    } catch (error) {
      result.screenshot = null;
      console.log(`[note] screenshot not captured: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Real end-to-end detection: renderer → preload IPC → main → worker_threads
    // → onnxruntime → IPC. Same call the renderer uses for every frame.
    if (pageCrashed || processExited) {
      pushCheck('detection chain (IPC → worker → ONNX)', false, 'skipped: renderer/app is not running');
    } else if (!existsSync(FIXTURE_PATH)) {
      pushCheck('detection chain (IPC → worker → ONNX)', false, 'tests/fixtures/sample-ppe.jpg is missing');
    } else {
      let fixtureDataUrl = '';
      try {
        fixtureDataUrl = `data:image/jpeg;base64,${readFileSync(FIXTURE_PATH).toString('base64')}`;
      } catch (error) {
        pushCheck('detection chain fixture readable', false, error instanceof Error ? error.message : String(error));
      }
      if (fixtureDataUrl) {
        const frameId = `smoke-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const roundTripStarted = Date.now();
        try {
          const detection = await withTimeout(
            page.evaluate(
              async ({ jpegDataUrl, frameId: requestFrameId }) => {
                const api = typeof window !== 'undefined' ? window.autoRepairAPI : undefined;
                if (!api) return { hasApi: false, fatal: 'window.autoRepairAPI is not exposed (preload failed?)' };
                const out = { hasApi: true };
                try {
                  const config = await api.getConfig();
                  const cameraId = config?.activeCameraId || config?.cameras?.[0]?.id || 'cam-smoke';
                  out.cameraId = cameraId;
                  try {
                    const result = await api.detect({
                      cameraId,
                      frameId: requestFrameId,
                      timestamp: Date.now(),
                      jpegDataUrl,
                      source: 'file',
                    });
                    out.detect = {
                      ok: Boolean(result?.ok),
                      error: result?.error ?? null,
                      frameId: result?.frameId ?? null,
                      personsCount: Array.isArray(result?.persons) ? result.persons.length : -1,
                      eventsCount: Array.isArray(result?.events) ? result.events.length : -1,
                      width: result?.width ?? null,
                      height: result?.height ?? null,
                      timings: result?.timings ?? null,
                    };
                  } catch (error) {
                    out.detect = { ok: false, error: String(error?.stack || error), personsCount: -1, timings: null };
                  }
                  try {
                    const events = await api.listEvents();
                    out.events = { callable: true, isArray: Array.isArray(events), count: Array.isArray(events) ? events.length : -1 };
                  } catch (error) {
                    out.events = { callable: false, error: String(error?.message || error) };
                  }
                } catch (error) {
                  out.fatal = String(error?.stack || error);
                }
                return out;
              },
              { jpegDataUrl: fixtureDataUrl, frameId },
            ),
            180_000,
            'detection IPC round trip',
          );
          result.ipcRoundTripMs = Date.now() - roundTripStarted;
          result.detection = detection;
          const detect = detection?.detect;
          pushCheck('preload API window.autoRepairAPI available (detect)', Boolean(detection?.hasApi), detection?.fatal || '');
          pushCheck(
            'detect IPC returned ok:true',
            Boolean(detect?.ok),
            detect ? (detect.error ? `error: ${detect.error}` : `frameId=${detect.frameId ?? '?'}`) : detection?.fatal || 'no result',
          );
          pushCheck(
            `detect found >= ${MIN_DETECTED_PERSONS} persons`,
            Number(detect?.personsCount) >= MIN_DETECTED_PERSONS,
            `persons=${detect?.personsCount ?? '?'}, width=${detect?.width ?? '?'}, height=${detect?.height ?? '?'}`,
          );
          pushCheck('detect timings.totalMs > 0', Number(detect?.timings?.totalMs) > 0, JSON.stringify(detect?.timings ?? null));
          pushCheck(
            'listEvents callable',
            Boolean(detection?.events?.callable && detection?.events?.isArray),
            detection?.events?.error || `events=${detection?.events?.count ?? '?'}`,
          );
        } catch (error) {
          result.detection = { error: error instanceof Error ? error.message : String(error) };
          result.ipcRoundTripMs = Date.now() - roundTripStarted;
          pushCheck('detection chain (IPC → worker → ONNX)', false, result.detection.error);
        }
      }
    }

    pushCheck('renderer did not crash', !pageCrashed);
    pushCheck('no uncaught renderer exception', result.pageErrors.length === 0, `${result.pageErrors.length} page error(s)`);
    pushCheck(
      'app process still running',
      !processExited && (electronApp.process()?.exitCode ?? null) === null,
      processExited ? `exited with code ${exitCodeValue}` : 'running',
    );

    result.consoleErrors = result.consoleErrors.slice(0, 30);
    result.consoleWarnings = result.consoleWarnings.slice(0, 30);
    result.mainConsoleErrors = result.mainConsoleErrors.slice(0, 30);
    result.stderrTail = tail(mainStdout && mainStderr ? `${mainStdout}\n${mainStderr}` : mainStderr, 6000);
    result.mainStderrTail = tail(mainStderr, 4000);
    const failedChecks = result.checks.filter((item) => !item.ok);
    if (failedChecks.length > 0) {
      result.error = failedChecks.map((item) => `${item.name}${item.detail ? ` (${item.detail})` : ''}`).join('; ');
      exitCode = 1;
    } else {
      result.ok = true;
      exitCode = 0;
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    console.error(`[smoke] FAILED: ${result.error}`);
    if (page && !page.isClosed()) {
      try {
        result.screenshot = screenshotPath;
        await page.screenshot({ path: screenshotPath, timeout: 15_000 }).catch(() => {
          result.screenshot = null;
        });
        result.bodyStart = (await page.locator('body').innerText().catch(() => '')).slice(0, 3000);
      } catch {
        /* ignore */
      }
    }
    exitCode = 1;
  } finally {
    clearTimeout(watch);
    result.stderrTail = tail(mainStderr || mainStdout, 6000);
    result.mainStderrTail = tail(mainStderr, 4000);
    try {
      if (electronApp) await withTimeout(electronApp.close(), 20_000, 'closing Electron');
    } catch {
      try {
        electronApp?.process()?.kill();
      } catch {
        /* ignore */
      }
    }
    writeReports(result);
    if (exitCode === 0 && result.checks.some((item) => !item.ok)) exitCode = 1;
    if (exitCode === 0 && !result.ok) exitCode = 1;
  }
  return exitCode;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`[smoke] unexpected failure: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    process.exit(1);
  });
