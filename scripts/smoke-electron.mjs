#!/usr/bin/env node
/**
 * Windows Electron smoke test for 安修卫士 (AutoRepairGuard).
 *
 * Launches the built app with Playwright's `_electron` and verifies that:
 *   - the process starts and stays alive (no startup crash);
 *   - a BrowserWindow appears and its renderer mounts (non-empty body text);
 *   - the window title contains "安修", or core Chinese UI text is visible;
 *   - no uncaught renderer exception occurs.
 *
 * Modes:
 *   node scripts/smoke-electron.mjs            # dev runtime: `electron .` (needs `npm run build`)
 *   node scripts/smoke-electron.mjs --packaged # packaged runtime: release/win-unpacked/*.exe
 *   node scripts/smoke-electron.mjs --check    # only verify prerequisites (no launch, no download)
 *   node scripts/smoke-electron.mjs --user-data-dir=<dir>  # caller-provided Chromium profile
 *
 * Chromium profile isolation:
 *   AR_DATA_DIR only redirects the app's config/events; Chromium's own profile
 *   (Session Storage, Preferences, DIPS, ...) otherwise lands in the real
 *   %APPDATA%/AutoRepairGuard. Dev smoke therefore always passes
 *   `--user-data-dir=test-results/electron-smoke-profile/<label>` (recreated
 *   before each run and kept afterwards for diagnosis, inside gitignored
 *   test-results/). If the caller already supplied `--user-data-dir` on the
 *   command line or in SMOKE_ELECTRON_ARGS, that value is respected and no
 *   default is appended. Packaged smoke keeps its previous launch arguments;
 *   pass `--user-data-dir` explicitly (CLI or SMOKE_ELECTRON_ARGS) to isolate
 *   its Chromium profile too.
 *
 * Env:
 *   SMOKE_REPORT_DIR    output directory (default test-results/electron-smoke)
 *   SMOKE_LABEL         report label (default dev | packaged)
 *   SMOKE_EXECUTABLE    explicit packaged .exe path (implies packaged mode)
 *   SMOKE_ELECTRON_ARGS extra Electron/Chromium switches, whitespace separated
 *                       (may include --user-data-dir=<dir>)
 *
 * Why this is non-blocking in CI: GitHub-hosted Windows runners can launch
 * GUI apps, but Electron/Chromium GUI startup is not guaranteed by GitHub.
 * The workflow marks this step continue-on-error; see docs/BUILD.md.
 *
 * Exit code 0 = pass, 1 = failed. A report and (when possible) a screenshot
 * are written even on failure so the Actions artifact shows what happened.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const cliUserDataDirArgs = collectCliUserDataDirArgs(argv);
const flags = new Set(
  argv.filter(
    (item) => item.startsWith('--') && item !== '--user-data-dir' && !item.startsWith('--user-data-dir='),
  ),
);
const checkOnly = flags.has('--check');
const packaged = flags.has('--packaged') || Boolean(process.env.SMOKE_EXECUTABLE);
const unknownFlags = [...flags].filter((item) => !['--check', '--packaged', '--help'].includes(item));
if (unknownFlags.length > 0) {
  console.error(
    `Unknown option(s): ${unknownFlags.join(', ')}\nUsage: node scripts/smoke-electron.mjs [--check] [--packaged] [--user-data-dir=<dir>]`,
  );
  process.exit(2);
}

const envElectronArgs = extraElectronArgs();
const envProfileArg = inspectUserDataDirArgs(envElectronArgs);
if (envProfileArg.provided && !envProfileArg.value) {
  console.error('SMOKE_ELECTRON_ARGS contains --user-data-dir without a directory value.');
  process.exit(2);
}

const label = (process.env.SMOKE_LABEL || (packaged ? 'packaged' : 'dev')).replace(/[^a-zA-Z0-9_-]/g, '-');
const reportDir = path.resolve(root, process.env.SMOKE_REPORT_DIR || 'test-results/electron-smoke');
const reportTextPath = path.join(reportDir, `report-${label}.txt`);
const reportJsonPath = path.join(reportDir, `report-${label}.json`);
const screenshotPath = path.join(reportDir, `smoke-${label}.png`);
// Keep app data outside the report directory so the uploaded artifact only
// carries reports/screenshots, not config/events/snapshots created by the run.
const dataDir = path.join(root, 'test-results', 'electron-smoke-data', label);
// Chromium's profile is separate from AR_DATA_DIR. Dev smoke defaults to this
// throwaway profile (recreated per run, retained for diagnosis) so Session
// Storage/Preferences/DIPS never land in the real %APPDATA%/AutoRepairGuard.
const defaultUserDataDir = path.join(root, 'test-results', 'electron-smoke-profile', label);

const CORE_UI_WORDS = [
  '安修卫士',
  '总览',
  '实时画面',
  '事件中心',
  '规则与区域',
  '系统设置',
  '安全帽',
  '反光背心',
  '疑似跌倒',
  '禁区',
  '告警',
  '演示',
  '开始监测',
  '模型',
];

const BUILD_FILES = [
  ['dist/index.html', 'renderer bundle'],
  ['dist-electron/main.cjs', 'Electron main bundle'],
  ['dist-electron/preload.cjs', 'preload bundle'],
  ['dist-electron/vision-worker.cjs', 'vision worker bundle'],
  ['package.json', 'package manifest'],
];

// Used by the real detection-chain assertion: full renderer → preload IPC →
// main → vision worker → ONNX → IPC → renderer round trip.
const FIXTURE_PATH = path.join(root, 'tests', 'fixtures', 'sample-ppe.jpg');
const MIN_DETECTED_PERSONS = 2;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function sizeMb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function tail(text, max = 4000) {
  if (!text) return '';
  return text.length > max ? `…${text.slice(-max)}` : text;
}
function buildOutputProblems() {
  const problems = [];
  for (const [file, labelText] of BUILD_FILES) {
    if (!existsSync(path.join(root, file))) problems.push(`${labelText} missing: ${file}`);
  }
  return problems;
}

/**
 * Locate the packaged application .exe. Electron helper binaries
 * (chrome_crashpad_handler, elevate, uninstaller, ...) are skipped.
 */
function findPackagedExe() {
  if (process.env.SMOKE_EXECUTABLE) {
    const explicit = path.resolve(process.env.SMOKE_EXECUTABLE);
    return existsSync(explicit) ? explicit : null;
  }
  const dirs = [path.join(root, 'release', 'win-unpacked'), path.join(root, 'dist', 'win-unpacked')];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let entries = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    const candidates = entries.filter(
      (name) => name.toLowerCase().endsWith('.exe') && !/^(uninstall|unins|elevate|chrome_crashpad_handler|squirrel)/i.test(name),
    );
    const preferred =
      candidates.find((name) => /安修|AutoRepairGuard|auto-repair-guard/i.test(name)) || candidates[0];
    if (preferred) return path.join(dir, preferred);
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* --check: prerequisites only (safe to run on any OS; no download)     */
/* ------------------------------------------------------------------ */
function runCheck() {
  let failed = false;
  console.log('== smoke-electron --check ==');
  console.log(`cwd: ${root}`);
  console.log(`node: ${process.version}  platform: ${process.platform}/${process.arch}  mode: ${packaged ? 'packaged' : 'dev'}`);

  const buildProblems = buildOutputProblems();
  if (buildProblems.length > 0) {
    failed = true;
    for (const problem of buildProblems) console.error(`[fail] ${problem}`);
    console.error('Run `npm run build` first.');
  } else {
    console.log('[ok]   dist/ and dist-electron/ build outputs exist');
  }

  try {
    const playwright = require('playwright-core');
    if (typeof playwright._electron?.launch !== 'function') throw new Error('playwright-core does not export _electron.launch');
    console.log('[ok]   playwright-core _electron is loadable');
  } catch (error) {
    failed = true;
    console.error(`[fail] playwright-core unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (packaged) {
    const exe = findPackagedExe();
    if (!exe) {
      failed = true;
      console.error('[fail] packaged app executable not found under release/win-unpacked (or SMOKE_EXECUTABLE).');
      console.error('       Build it with `npm run build` + `npx electron-builder --win nsis portable --x64 --publish never`, or run in dev mode.');
    } else {
      console.log(`[ok]   packaged executable: ${exe} (${sizeMb(statSync(exe).size)})`);
    }
  } else {
    const electronPkg = path.join(root, 'node_modules', 'electron', 'package.json');
    if (!existsSync(electronPkg)) {
      failed = true;
      console.error('[fail] electron package missing; run `npm ci`.');
    } else {
      const version = JSON.parse(readFileSync(electronPkg, 'utf8')).version;
      const binary = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
      console.log(`[ok]   electron ${version} installed`);
      if (existsSync(binary)) console.log(`[ok]   Electron runtime already downloaded: ${binary}`);
      else console.log('[note] Electron runtime not downloaded yet; a real smoke run downloads it lazily (second package in one run).');
    }
  }

  if (!existsSync(path.join(root, 'models'))) {
    console.log('[note] models/ directory not found (UI smoke does not need it; packaged runtime does).');
  }
  if (existsSync(FIXTURE_PATH)) {
    console.log(`[ok]   detection fixture: tests/fixtures/sample-ppe.jpg (${statSync(FIXTURE_PATH).size} bytes)`);
  } else {
    failed = true;
    console.error('[fail] detection fixture missing: tests/fixtures/sample-ppe.jpg (needed by the real detection-chain assertion).');
  }
  console.log(failed ? 'check FAILED' : 'check OK');
  return failed ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* Report helpers                                                      */
/* ------------------------------------------------------------------ */
function writeReports(result) {
  try {
    mkdirSync(reportDir, { recursive: true });
    writeFileSync(reportJsonPath, JSON.stringify(result, null, 2), 'utf8');
    const lines = [
      `# Electron smoke report — ${result.label}`,
      '',
      `- Time (UTC): ${result.timestamp}`,
      `- Mode: ${result.mode}${result.executable ? ` (${result.executable})` : ''}`,
      `- Host: ${process.platform}/${process.arch}, Node ${process.version}`,
      `- Result: ${result.ok ? 'PASS' : 'FAIL'}`,
      result.error ? `- Error: ${result.error}` : '',
      result.electronPath ? `- Electron runtime: ${result.electronPath}` : '',
      `- Window title: ${JSON.stringify(result.title ?? null)}`,
      `- URL: ${result.url ?? '(unknown)'}`,
      `- Root children: ${result.rootChildren ?? '(unknown)'}`,
      `- Body text length: ${result.bodyLength ?? 0}`,
      `- Screenshot: ${result.screenshot ? path.relative(root, result.screenshot) : '(not captured)'}`,
      '',
      '## Checks',
      ...(result.checks || []).map((item) => `- [${item.ok ? 'x' : ' '}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`),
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
            ...result.consoleErrors.map((item) => `- [error] ${item}`),
            ...result.consoleWarnings.map((item) => `- [warning] ${item}`),
          ].join('\n')
        : '(none)',
      '',
      '## Main-process stderr (tail)',
      '```',
      tail(result.stderrTail || '', 3000) || '(empty)',
      '```',
      '',
    ];
    writeFileSync(reportTextPath, lines.filter((line) => line !== undefined).join('\n'), 'utf8');

    if (process.env.GITHUB_STEP_SUMMARY) {
      const summary = [
        `### Electron smoke (${result.label}): ${result.ok ? 'PASS' : 'FAIL'}${result.error ? ` — ${result.error}` : ''}`,
        '',
        `- Window title: ${JSON.stringify(result.title ?? null)}`,
        ...(result.detection?.detect
          ? [
              `- Detection chain: ok=${result.detection.detect.ok}, persons=${result.detection.detect.personsCount}, totalMs=${result.detection.detect.timings?.totalMs ?? '?'}, listEvents callable=${result.detection.events?.callable ?? '?'}`,
            ]
          : []),
        `- Report: \`${path.relative(root, reportTextPath)}\`${result.screenshot ? `, screenshot: \`${path.relative(root, result.screenshot)}\`` : ''}`,
        ...(result.ok ? [] : ['', '该步骤在 workflow 中为 `continue-on-error: true`，不会阻断 exe 产物。']),
        '',
      ].join('\n');
      try {
        writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary, { encoding: 'utf8', flag: 'a' });
      } catch {
        /* step summary is best-effort */
      }
    }
  } catch (error) {
    console.error(`[warn] could not write smoke report: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/* ------------------------------------------------------------------ */
/* Real smoke run                                                      */
/* ------------------------------------------------------------------ */
async function runSmoke() {
  mkdirSync(reportDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const result = {
    label,
    mode: packaged ? 'packaged' : 'dev',
    executable: null,
    timestamp: new Date().toISOString(),
    ok: false,
    error: null,
    electronPath: null,
    title: null,
    url: null,
    bodyLength: 0,
    bodyStart: '',
    rootChildren: null,
    checks: [],
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
    screenshot: null,
    detection: null,
    ipcRoundTripMs: null,
    stderrTail: '',
  };

  const checks = [];
  const pushCheck = (name, okValue, detail = '') => {
    checks.push({ name, ok: Boolean(okValue), detail });
    console.log(`[${okValue ? 'ok' : 'fail'}] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  const buildProblems = buildOutputProblems();
  pushCheck('build outputs present', buildProblems.length === 0, buildProblems.join('; ') || 'dist/ + dist-electron/');
  if (buildProblems.length > 0) {
    result.error = 'build outputs missing; run `npm run build` before the smoke test';
    result.checks = checks;
    writeReports(result);
    return 1;
  }

  let playwright;
  try {
    playwright = require('playwright-core');
    if (typeof playwright._electron?.launch !== 'function') throw new Error('_electron.launch is not exported');
  } catch (error) {
    result.error = `playwright-core cannot be loaded: ${error instanceof Error ? error.message : String(error)}`;
    result.checks = checks;
    writeReports(result);
    return 1;
  }

  // Extra switches: SMOKE_ELECTRON_ARGS first, then caller-provided CLI
  // --user-data-dir. Dev smoke isolates Chromium's profile unless the caller
  // already supplied one; packaged smoke keeps its previous argument behavior.
  const callerLaunchArgs = [...envElectronArgs, ...cliUserDataDirArgs];
  const callerProfile = inspectUserDataDirArgs(callerLaunchArgs);
  const devIsolatedProfileDir = !packaged && !callerProfile.provided ? defaultUserDataDir : null;
  if (devIsolatedProfileDir) {
    try {
      // A fresh profile keeps runs deterministic; it is retained afterwards
      // for diagnosis and lives inside gitignored test-results/.
      rmSync(devIsolatedProfileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      mkdirSync(devIsolatedProfileDir, { recursive: true });
    } catch (error) {
      result.error = `cannot prepare isolated Chromium profile (${devIsolatedProfileDir}): ${
        error instanceof Error ? error.message : String(error)
      }`;
      result.checks = checks;
      writeReports(result);
      return 1;
    }
  }

  let executablePath;
  let launchArgs;
  let launchCwd;
  if (packaged) {
    executablePath = findPackagedExe();
    if (!executablePath) {
      result.error =
        'packaged executable not found under release/win-unpacked (or SMOKE_EXECUTABLE). Build with electron-builder first, or run without --packaged.';
      result.checks = checks;
      writeReports(result);
      return 1;
    }
    result.executable = executablePath;
    pushCheck('packaged executable found', true, executablePath);
    launchArgs = [...callerLaunchArgs];
    launchCwd = path.dirname(executablePath);
  } else {
    try {
      // Resolving electron/index.js downloads the Electron runtime on first
      // use (Electron 45 no longer uses a postinstall script). Do it here so
      // download errors are reported by this script instead of Playwright.
      executablePath = require('electron');
      result.electronPath = executablePath;
      pushCheck('Electron runtime available', existsSync(executablePath), executablePath);
    } catch (error) {
      result.error = `Electron runtime is not available: ${error instanceof Error ? error.message : String(error)}`;
      result.checks = checks;
      writeReports(result);
      return 1;
    }
    // '--check' path is handled earlier; extra switches go before the app path.
    launchArgs = [
      ...callerLaunchArgs,
      ...(devIsolatedProfileDir ? [`--user-data-dir=${devIsolatedProfileDir}`] : []),
      '.',
    ];
    launchCwd = root;
  }

  const launchEnv = {
    ...process.env,
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    // Keep smoke runs from touching the real user config/events directory.
    AR_DATA_DIR: dataDir,
  };
  delete launchEnv.ELECTRON_RUN_AS_NODE;
  delete launchEnv.NODE_OPTIONS;
  delete launchEnv.VITE_DEV_SERVER_URL;

  let electronApp = null;
  let page = null;
  let stdout = '';
  let stderr = '';
  let processExited = false;
  let exitCode = null;
  let pageCrashed = false;

  const watch = setTimeout(() => {
    console.error('SMOKE WATCHDOG: overall timeout reached, aborting.');
    try {
      electronApp?.process()?.kill();
    } catch {
      /* ignore */
    }
    process.exit(1);
  }, 480_000);
  watch.unref?.();

  try {
    console.log(`Launching ${packaged ? 'packaged app' : 'Electron dev app'}...`);
    const launchOptions = {
      args: launchArgs,
      cwd: launchCwd,
      env: launchEnv,
      timeout: 180_000,
    };
    if (packaged) {
      launchOptions.executablePath = executablePath;
      console.log(`  executable: ${executablePath}`);
      if (callerProfile.provided) {
        console.log(`  Chromium profile: ${callerProfile.value ?? '(caller-provided)'} (caller-provided)`);
      }
    } else {
      console.log(`  executable: ${executablePath}`);
      console.log(`  app path:   ${root}`);
      if (devIsolatedProfileDir) {
        console.log(`  Chromium profile: ${devIsolatedProfileDir} (isolated default; retained for diagnosis)`);
      } else if (callerProfile.provided) {
        console.log(`  Chromium profile: ${callerProfile.value ?? '(caller-provided)'} (caller-provided)`);
      }
    }
    electronApp = await playwright._electron.launch(launchOptions);
    pushCheck('Electron launched', true);

    const child = electronApp.process();
    if (child) {
      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('exit', (code, signal) => {
        processExited = true;
        exitCode = code;
        if (signal) console.error(`[smoke] app exited with signal ${signal}`);
      });
    }
    electronApp.on('console', (message) => {
      try {
        if (message.type() === 'error') result.consoleErrors.push(`[main] ${message.text()}`.slice(0, 2000));
      } catch {
        /* ignore */
      }
    });

    page = await withTimeout(electronApp.firstWindow({ timeout: 90_000 }), 100_000, 'waiting for the first BrowserWindow');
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

    await withTimeout(page.waitForLoadState('domcontentloaded', { timeout: 45_000 }), 50_000, 'waiting for DOMContentLoaded').catch(
      (error) => {
        console.log(`[note] DOMContentLoaded wait: ${error instanceof Error ? error.message : String(error)}`);
      },
    );

    // Wait for the renderer to mount something. Title alone is not enough: a
    // blank window with the right title must still fail.
    const deadline = Date.now() + 45_000;
    let state = { title: '', url: page.url(), text: '', rootChildren: null };
    while (Date.now() < deadline) {
      if (pageCrashed) break;
      if (processExited) break;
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
        /* renderer may still be starting; retry until the deadline */
      }
      if (state.text.length > 0) break;
      await sleep(500);
    }

    result.title = state.title;
    result.url = state.url;
    result.bodyLength = state.text.length;
    result.bodyStart = state.text.slice(0, 1200);
    result.rootChildren = state.rootChildren;

    pushCheck('renderer produced body text', state.text.length > 0, `${state.text.length} chars`);
    const titleHasName = /安修/.test(state.title);
    const bodyHasName = /安修卫士/.test(state.text) || /安修/.test(state.text);
    const bodyHasCoreWord = CORE_UI_WORDS.some((word) => state.text.includes(word));
    // Per the acceptance wording this is an OR: the window title may be
    // generic as long as the core UI text is visible, and vice versa. The
    // preload + real IPC detection checks below verify the app is actually
    // functional either way.
    pushCheck(
      'UI identity (title contains 安修 or core UI text visible)',
      titleHasName || bodyHasName || bodyHasCoreWord,
      `title=${JSON.stringify(state.title)}; ${
        bodyHasCoreWord
          ? 'matched a core UI label in body text'
          : bodyHasName
            ? 'matched 安修 in body text'
            : titleHasName
              ? 'title contains 安修'
              : 'no 安修 in title/body and no core UI label found'
      }`,
    );

    if (!pageCrashed) {
      // Screenshots are evidence for the report, not a pass/fail assertion:
      // a headless/GPU-limited runner may not be able to capture one even when
      // the app itself is healthy.
      result.screenshot = screenshotPath;
      try {
        await withTimeout(page.screenshot({ path: screenshotPath, timeout: 30_000 }), 35_000, 'capturing screenshot');
        console.log(`[note] screenshot captured: ${path.relative(root, screenshotPath)}`);
      } catch (error) {
        console.log(`[note] screenshot not captured: ${error instanceof Error ? error.message : String(error)}`);
        result.screenshot = null;
      }
    }

    // Real end-to-end detection: renderer → preload IPC → main → worker_threads
    // → onnxruntime → IPC → renderer. This is the strongest evidence that the
    // packaged app's model/worker loading actually works on Windows.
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
                    out.detect = {
                      ok: false,
                      error: String(error?.stack || error),
                      personsCount: -1,
                      timings: null,
                    };
                  }
                  try {
                    const events = await api.listEvents();
                    out.events = {
                      callable: true,
                      isArray: Array.isArray(events),
                      count: Array.isArray(events) ? events.length : -1,
                    };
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
          pushCheck('preload API window.autoRepairAPI available', Boolean(detection?.hasApi), detection?.fatal || '');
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
          pushCheck(
            'detect timings.totalMs > 0',
            Number(detect?.timings?.totalMs) > 0,
            JSON.stringify(detect?.timings ?? null),
          );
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
      processExited ? `exited with code ${exitCode}` : 'running',
    );

    result.stderrTail = tail(stderr, 6000);
    result.checks = checks;
    result.consoleErrors = result.consoleErrors.slice(0, 30);
    result.consoleWarnings = result.consoleWarnings.slice(0, 30);

    const failedChecks = checks.filter((item) => !item.ok);
    if (failedChecks.length > 0) {
      result.error = failedChecks.map((item) => `${item.name}${item.detail ? ` (${item.detail})` : ''}`).join('; ');
    } else {
      result.ok = true;
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    result.error = `${result.error}\n--- stderr tail ---\n${tail(stderr, 3000)}`;
    console.error(`[fail] ${result.error}`);
    return 1;
  } finally {
    clearTimeout(watch);
    result.stderrTail = tail(stderr, 6000);
    result.checks = checks;
    if (!result.title && page && !page.isClosed()) {
      try {
        result.title = await withTimeout(page.title(), 5000, 'reading title');
      } catch {
        /* ignore */
      }
    }
    result.consoleErrors = result.consoleErrors.slice(0, 30);
    result.consoleWarnings = result.consoleWarnings.slice(0, 30);
    // On failure, try one last screenshot so the report shows what the window
    // looked like. Then write the report before tearing the app down; killed
    // leftover processes would otherwise keep the runner's step alive.
    try {
      if (page && !page.isClosed() && !result.screenshot && !result.ok) {
        result.screenshot = screenshotPath;
        await withTimeout(page.screenshot({ path: screenshotPath, timeout: 15_000 }), 20_000, 'failure screenshot').catch(() => {
          result.screenshot = null;
        });
      }
    } catch {
      /* ignore */
    }
    writeReports(result);
    try {
      if (electronApp) {
        await Promise.race([electronApp.close().catch(() => {}), sleep(15_000)]);
        const child = electronApp.process();
        if (child && child.exitCode === null) {
          child.kill();
          await Promise.race([sleep(3_000)]);
        }
      }
    } catch {
      /* ignore */
    }
    if (result.error) {
      console.log(`Smoke result: FAIL\n${result.error}`);
    } else {
      console.log(`Smoke result: PASS (title=${JSON.stringify(result.title)})`);
    }
    console.log(`Report: ${path.relative(root, reportTextPath)}${result.screenshot ? `  Screenshot: ${path.relative(root, result.screenshot)}` : ''}`);
  }
}

function extraElectronArgs() {
  const raw = (process.env.SMOKE_ELECTRON_ARGS || '').trim();
  if (!raw) return [];
  return raw.split(/\s+/).filter(Boolean);
}

/**
 * Parse `--user-data-dir` from the smoke CLI. Accepts both
 * `--user-data-dir=<dir>` and `--user-data-dir <dir>`, and normalizes the
 * two-token form so Electron receives a single switch before the app path.
 */
function collectCliUserDataDirArgs(rawArgs) {
  const collected = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const item = rawArgs[i];
    if (item === '--user-data-dir') {
      const value = rawArgs[i + 1];
      if (!value || value.startsWith('--')) {
        console.error('Option --user-data-dir requires a directory path.');
        process.exit(2);
      }
      collected.push(`--user-data-dir=${value}`);
      i += 1;
    } else if (item.startsWith('--user-data-dir=')) {
      if (item.length <= '--user-data-dir='.length) {
        console.error('Option --user-data-dir requires a directory path.');
        process.exit(2);
      }
      collected.push(item);
    }
  }
  return collected;
}

/**
 * Detect a caller-provided `--user-data-dir` in the Electron arguments and
 * return its effective (last) value. `provided` stays true even when the
 * value is missing so the default isolation never overrides caller intent.
 */
function inspectUserDataDirArgs(args) {
  let provided = false;
  let value = null;
  for (let i = 0; i < args.length; i += 1) {
    const item = args[i];
    if (item === '--user-data-dir') {
      provided = true;
      const next = args[i + 1];
      value = next && !next.startsWith('--') ? next : null;
      i += 1;
    } else if (item.startsWith('--user-data-dir=')) {
      provided = true;
      value = item.slice('--user-data-dir='.length) || null;
    }
  }
  return { provided, value };
}

/* ------------------------------------------------------------------ */
/* Entry                                                               */
/* ------------------------------------------------------------------ */
const helpRequested = argv.includes('--help') || argv.includes('-h');
if (helpRequested) {
  console.log('Usage: node scripts/smoke-electron.mjs [--check] [--packaged] [--user-data-dir=<dir>]');
  console.log(
    'Dev smoke isolates its Chromium profile under test-results/electron-smoke-profile/<label> unless --user-data-dir (or SMOKE_ELECTRON_ARGS) is provided.',
  );
  process.exit(0);
}

if (checkOnly) {
  process.exit(runCheck());
}

runSmoke()
  .then((code) => {
    process.exit(code);
  })
  .catch((error) => {
    console.error(`Unexpected smoke error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    process.exit(1);
  });
