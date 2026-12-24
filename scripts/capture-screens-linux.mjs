#!/usr/bin/env node
/**
 * Capture screenshots of every page from the real packaged 安修卫士 Linux app.
 *
 * The capture uses a real local video file (a looping WebM built from the
 * project's PPE fixture) plus a seeded restricted zone, so the running
 * Electron app performs real ONNX inference and real rule events. Nothing is
 * mocked: screenshots, alert counts and event snapshots all come from the
 * packaged executable via the same preload API the app uses in production.
 *
 * Derived from the Windows capture-screens-v11 script; selectors are aligned
 * with the v1.2 Ubuntu port (including the extended-rules section).
 *
 * Usage (run on Ubuntu under Xvfb):
 *   xvfb-run -a -s "-screen 0 1440x900x24" \
 *     node scripts/capture-screens-linux.mjs --exe /opt/安修卫士/auto-repair-guard
 *   CAPTURE_EXE=/usr/bin/auto-repair-guard xvfb-run -a -s "-screen 0 1440x900x24" \
 *     node scripts/capture-screens-linux.mjs
 *
 * Default executable lookup when --exe / CAPTURE_EXE is omitted:
 *   /opt/安修卫士/auto-repair-guard, /usr/bin/auto-repair-guard,
 *   release/linux-unpacked/auto-repair-guard
 * This script does not depend on any electron-builder artifact file name.
 *
 * Env:
 *   CAPTURE_EXE           packaged Linux executable (overrides discovery)
 *   CAPTURE_VIDEO         local video for the file source
 *   CAPTURE_LABEL         report/data label (default packaged)
 *   CAPTURE_OUT           output directory (default test-results/app-screenshots-linux)
 *   CAPTURE_ELECTRON_ARGS extra Electron/Chromium switches, whitespace separated
 *   AR_DATA_DIR           set internally to an isolated data directory
 *   XDG_CONFIG_HOME/...   set internally to an isolated profile directory
 *
 * Default launch args: --no-sandbox --ozone-platform=x11 --disable-gpu
 * --disable-dev-shm-usage (Ubuntu 24.04 AppArmor often needs --no-sandbox;
 * the X11/XWayland default matches electron-builder's linux.executableArgs).
 * If the executable ends in .AppImage, APPIMAGE_EXTRACT_AND_RUN=1 is set
 * automatically so FUSE is not required.
 */
import { _electron as electron } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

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

const DEFAULT_ELECTRON_ARGS = [
  '--no-sandbox',
  '--ozone-platform=x11',
  '--disable-gpu',
  '--disable-dev-shm-usage',
];

/** Extra Electron/Chromium switches; --no-sandbox is always ensured. */
function extraElectronArgs() {
  const raw = process.env.CAPTURE_ELECTRON_ARGS;
  const args = raw !== undefined ? raw.split(/\s+/).filter(Boolean) : [...DEFAULT_ELECTRON_ARGS];
  if (argv.includes('--no-sandbox') && !args.includes('--no-sandbox')) args.unshift('--no-sandbox');
  return args;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function pngSize(file) {
  const buffer = readFileSync(file);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function findPackagedExe() {
  const explicit = argValue('--exe', process.env.CAPTURE_EXE || '');
  const candidates = explicit
    ? [path.isAbsolute(explicit) ? explicit : path.resolve(root, explicit)]
    : [
        '/opt/安修卫士/auto-repair-guard',
        '/usr/bin/auto-repair-guard',
        path.join(root, 'release', 'linux-unpacked', 'auto-repair-guard'),
      ];
  const existing = candidates.find((candidate) => existsSync(candidate));
  if (!existing) {
    throw new Error(
      explicit
        ? `Capture executable not found: ${explicit}`
        : `Packaged Linux executable not found. Pass --exe <path> or set CAPTURE_EXE. Looked for:\n  ${candidates.join('\n  ')}`,
    );
  }
  let stat;
  try {
    stat = statSync(existing);
  } catch (error) {
    throw new Error(`Cannot stat ${existing}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!stat.isFile()) throw new Error(`Capture executable is not a file: ${existing}`);
  if ((stat.mode & 0o111) === 0) throw new Error(`Capture executable is not executable: ${existing}`);
  // /usr/bin/auto-repair-guard is an alternatives symlink into /opt/安修卫士;
  // resolve it so Electron finds resources/ next to the real binary.
  try {
    const real = realpathSync(existing);
    if (real !== existing) return real;
  } catch {
    /* keep original */
  }
  return existing;
}

function seedDataDirectory() {
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  // The two zones are chosen so the real ONNX detections on the sample scene
  // produce two real "闯入禁区" events (left/centre workers) while the right
  // worker stands inside the non-alerting "车下作业区".
  const config = {
    version: 2,
    activeCameraId: 'cam-workshop-1',
    cameras: [
      {
        id: 'cam-workshop-1',
        name: '1 号工位',
        zones: [
          {
            id: 'zone-entry',
            name: '检测线入口',
            kind: 'restricted',
            enabled: true,
            points: [
              { x: 0.1, y: 0.82 },
              { x: 0.66, y: 0.82 },
              { x: 0.68, y: 1.0 },
              { x: 0.06, y: 1.0 },
            ],
          },
          {
            id: 'zone-undercar',
            name: '举升机下方作业区',
            kind: 'undercar',
            enabled: true,
            points: [
              { x: 0.64, y: 0.82 },
              { x: 0.93, y: 0.82 },
              { x: 0.96, y: 1.0 },
              { x: 0.61, y: 1.0 },
            ],
          },
        ],
      },
    ],
    general: {
      analysisFps: 3,
      sensitivity: 'standard',
      audioEnabled: true,
      speechEnabled: true,
      showSkeleton: false,
    },
    activeSource: null,
  };
  writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify(config, null, 2), 'utf8');
}

const label = (argValue('--label', process.env.CAPTURE_LABEL || 'packaged') || 'packaged').replace(
  /[^a-zA-Z0-9_-]/g,
  '-',
);
const outDir = path.resolve(root, argValue('--out', process.env.CAPTURE_OUT || 'test-results/app-screenshots-linux'));
const dataDir = path.join(root, 'test-results', `capture-data-linux-${label}`);
// Isolate Electron/Chromium profile, cache and XDG autostart directory from the
// developer's real environment. (AR_DATA_DIR isolates the app's own data.)
const profileDir = path.join(root, 'test-results', `capture-profile-linux-${label}`);
const xdgConfigHome = path.join(profileDir, 'config');
const xdgCacheHome = path.join(profileDir, 'cache');
const xdgDataHome = path.join(profileDir, 'data');
const xdgStateHome = path.join(profileDir, 'state');
const videoPath = path.resolve(
  root,
  argValue('--video', process.env.CAPTURE_VIDEO || 'tests/fixtures/sample-ppe-loop.webm'),
);

const report = {
  label,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  result: null,
  executable: null,
  requestedExecutable: null,
  platform: `${process.platform}/${process.arch}`,
  display: process.env.DISPLAY || null,
  dataDir,
  profileDir,
  xdgConfigHome,
  launchArgs: [],
  appImageExtractAndRun: false,
  video: videoPath,
  videoBytes: null,
  viewport: null,
  title: null,
  checks: [],
  notes: [],
  screenshots: [],
  events: [],
  consoleErrors: [],
  consoleWarnings: [],
  pageErrors: [],
  mainConsoleErrors: [],
  mainStderr: '',
  error: null,
};

let electronApp = null;
let page = null;
let cdpSession = null;

function log(message) {
  console.log(`[capture] ${message}`);
}

function check(name, ok, detail = '') {
  report.checks.push({ name, ok: Boolean(ok), detail });
  log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function shot(name, options = {}) {
  const file = path.join(outDir, name);
  await page.waitForTimeout(options.settle ?? 250);
  await page.screenshot({ path: file, fullPage: options.fullPage === true, timeout: 30_000 });
  const size = pngSize(file);
  const bytes = statSync(file).size;
  report.screenshots.push({ name, width: size.width, height: size.height, bytes, fullPage: Boolean(options.fullPage) });
  log(`screenshot ${name} (${size.width}x${size.height}, ${Math.round(bytes / 1024)} KB)`);
}

async function poll(fn, timeoutMs, intervalMs, what) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${what} (${timeoutMs} ms)${lastError ? `: ${lastError.message}` : ''}`,
  );
}

async function listEventsForReport() {
  const events = await page.evaluate(() =>
    window.autoRepairAPI.listEvents().then((list) =>
      list.map((event) => {
        const copy = { ...event };
        delete copy.snapshotDataUrl;
        return copy;
      }),
    ),
  );
  return Array.isArray(events) ? events : [];
}

async function openPage(labelText, testId) {
  log(`open page ${labelText}`);
  await page.locator('.nav-tab').filter({ hasText: labelText }).click();
  await page.getByTestId(testId).waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(450);
}

async function fitViewport() {
  const before = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
  }));
  let resized = false;
  try {
    await electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) return;
      if (window.isMaximized()) window.unmaximize();
      window.show();
      window.setContentSize(1440, 900, true);
      window.center();
      window.focus();
    });
    resized = true;
  } catch (error) {
    report.notes.push(`Window resize failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  await page.waitForTimeout(900);
  let after = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
  }));
  let mode = 'window';

  if (after.width < 1350 || after.height < 800) {
    try {
      const context = page.context();
      if (typeof context.newCDPSession === 'function') {
        cdpSession = await context.newCDPSession(page);
        await cdpSession.send('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await page.waitForTimeout(900);
        const emulated = await page.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio,
        }));
        if (emulated.width >= 1400) {
          after = emulated;
          mode = 'cdp-emulated';
        } else {
          report.notes.push(`CDP viewport override produced ${emulated.width}x${emulated.height}`);
        }
      } else {
        report.notes.push('Playwright context has no newCDPSession; keeping physical window size');
      }
    } catch (error) {
      report.notes.push(`CDP viewport fallback failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await page.waitForTimeout(500);
  return { before, after, mode, resized };
}

function reportText() {
  const lines = [
    '# Real Linux app screenshot capture',
    '',
    `- Result: ${report.result}`,
    `- Label: ${report.label}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    `- Executable: ${report.executable}`,
    `- Requested executable: ${report.requestedExecutable}`,
    `- Platform: ${report.platform}; display: ${report.display ?? '(unset)'}`,
    `- Launch args: ${JSON.stringify(report.launchArgs)}`,
    `- AppImage extract-and-run: ${report.appImageExtractAndRun ? 'yes (APPIMAGE_EXTRACT_AND_RUN=1)' : 'no'}`,
    `- AR_DATA_DIR: ${report.dataDir}`,
    `- XDG_CONFIG_HOME: ${report.xdgConfigHome}`,
    `- Video: ${report.video} (${report.videoBytes} bytes)`,
    `- Window title: ${JSON.stringify(report.title)}`,
    `- Viewport: ${JSON.stringify(report.viewport)}`,
    `- Events observed: ${report.events.length}`,
    '',
    '## Screenshots',
    ...(report.screenshots.length
      ? report.screenshots.map(
          (item) =>
            `- ${item.name} — ${item.width}x${item.height}${item.fullPage ? ' (full page)' : ''}, ${Math.round(item.bytes / 1024)} KB`,
        )
      : ['- (none)']),
    '',
    '## Checks',
    ...(report.checks.length
      ? report.checks.map((item) => `- [${item.ok ? 'x' : ' '}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`)
      : ['- (none)']),
    '',
    '## Events (from the running app)',
    ...(report.events.length
      ? report.events.map(
          (event) =>
            `- [${event.reviewStatus}] ${event.type} / ${event.title} / ${event.message} / track ${event.trackId} / ${new Date(event.triggeredAt).toISOString()} / snapshot=${event.snapshotFile || 'none'}`,
        )
      : ['- (none)']),
    '',
    '## Notes',
    ...(report.notes.length ? report.notes.map((note) => `- ${note}`) : ['- (none)']),
    '',
    '## Errors',
    `- pageErrors: ${report.pageErrors.length}`,
    `- consoleErrors: ${report.consoleErrors.length}`,
    `- mainConsoleErrors: ${report.mainConsoleErrors.length}`,
    ...(report.error ? ['', '```', report.error, '```'] : []),
    ...(report.pageTextAtFailure ? ['', '### Page text at failure', '```', report.pageTextAtFailure, '```'] : []),
    ...(report.pageErrors.length ? ['', '### Page errors', ...report.pageErrors.slice(0, 10).map((item) => `- ${item}`)] : []),
    ...(report.consoleErrors.length ? ['', '### Console errors', ...report.consoleErrors.slice(0, 10).map((item) => `- ${item}`)] : []),
    ...(report.consoleWarnings.length
      ? ['', '### Console warnings (first 10)', ...report.consoleWarnings.slice(0, 10).map((item) => `- ${item}`)]
      : []),
    ...(report.mainStderr ? ['', '### Main process stderr (tail)', '```', report.mainStderr.slice(-2000), '```'] : []),
    '',
  ];
  return lines.join('\n');
}

async function run() {
  mkdirSync(outDir, { recursive: true });
  rmSync(path.join(outDir, 'capture-report.txt'), { force: true });
  rmSync(path.join(outDir, 'capture-report.json'), { force: true });
  if (!existsSync(videoPath)) throw new Error(`Capture video not found: ${videoPath}`);
  if (!process.env.DISPLAY) {
    throw new Error('DISPLAY is not set. Run under: xvfb-run -a -s "-screen 0 1440x900x24" node scripts/capture-screens-linux.mjs ...');
  }
  report.videoBytes = statSync(videoPath).size;
  // Clean only the isolated profile for this label; never touch ~/.config.
  rmSync(profileDir, { recursive: true, force: true });
  for (const dir of [xdgConfigHome, xdgCacheHome, xdgDataHome, xdgStateHome]) mkdirSync(dir, { recursive: true });
  seedDataDirectory();
  report.requestedExecutable = argValue('--exe', process.env.CAPTURE_EXE || '') || '(default lookup)';
  report.executable = findPackagedExe();
  log(`executable: ${report.executable}`);
  log(`data dir: ${dataDir}`);
  log(`video: ${videoPath}`);

  const launchEnv = {
    ...process.env,
    ELECTRON_ENABLE_LOGGING: '1',
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    AR_DATA_DIR: dataDir,
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_CACHE_HOME: xdgCacheHome,
    XDG_DATA_HOME: xdgDataHome,
    XDG_STATE_HOME: xdgStateHome,
  };
  delete launchEnv.ELECTRON_RUN_AS_NODE;
  delete launchEnv.NODE_OPTIONS;
  delete launchEnv.VITE_DEV_SERVER_URL;
  const isAppImage = /\.AppImage$/i.test(report.executable);
  if (isAppImage && launchEnv.APPIMAGE_EXTRACT_AND_RUN === undefined) {
    launchEnv.APPIMAGE_EXTRACT_AND_RUN = '1';
  }
  report.appImageExtractAndRun = isAppImage && launchEnv.APPIMAGE_EXTRACT_AND_RUN === '1';
  const electronArgs = extraElectronArgs();
  report.launchArgs = electronArgs;

  electronApp = await electron.launch({
    executablePath: report.executable,
    args: electronArgs,
    cwd: path.dirname(report.executable),
    env: launchEnv,
    timeout: 180_000,
  });
  const child = electronApp.process();
  let stderr = '';
  child?.stderr?.on('data', (chunk) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-20_000);
  });
  electronApp.on('console', (message) => {
    try {
      if (message.type() === 'error') report.mainConsoleErrors.push(String(message.text()).slice(0, 1000));
    } catch {
      /* ignore */
    }
  });

  page = await withTimeout(electronApp.firstWindow({ timeout: 90_000 }), 100_000, 'first BrowserWindow');
  page.on('console', (message) => {
    try {
      const type = message.type();
      if (type === 'error') report.consoleErrors.push(String(message.text()).slice(0, 1000));
      else if (type === 'warning') report.consoleWarnings.push(String(message.text()).slice(0, 1000));
    } catch {
      /* ignore */
    }
  });
  page.on('pageerror', (error) => {
    report.pageErrors.push(String(error?.stack || error).slice(0, 2000));
  });

  await page.waitForLoadState('domcontentloaded', { timeout: 45_000 }).catch(() => undefined);
  await page.getByTestId('page-overview').waitFor({ state: 'visible', timeout: 60_000 });
  await page.waitForFunction(() => Boolean(window.autoRepairAPI), null, { timeout: 20_000 });
  await page.waitForFunction(() => !document.body.innerText.includes('正在读取本地事件'), null, {
    timeout: 20_000,
  }).catch(() => undefined);
  await page.waitForTimeout(900);

  report.title = await page.title();
  report.viewport = await fitViewport();
  log(`window title: ${report.title}`);
  log(`viewport: ${JSON.stringify(report.viewport)}`);
  check(
    'packaged app launched in real Electron mode',
    true,
    `title=${JSON.stringify(report.title)}, api=${await page.evaluate(() => typeof window.autoRepairAPI?.listEvents === 'function')}`,
  );
  check('demo badge absent (real mode)', !(await page.locator('.mode-tag').count()));

  await shot('01-overview-idle.png', { settle: 450 });

  // --- Live page: local video + real ONNX + seeded restricted zone ---
  await openPage('实时画面', 'page-live');
  await page.getByTestId('source-tab-file').click();
  await page.locator('.live-source-row').waitFor({ state: 'visible', timeout: 10_000 });
  await page.getByTestId('file-input').setInputFiles(videoPath);
  await page.locator('.file-chip').waitFor({ state: 'visible', timeout: 10_000 });
  log(`file source selected: ${path.basename(videoPath)}`);
  if (!(await page.getByTestId('start-monitor').isEnabled())) {
    throw new Error('Start button is still disabled after selecting the local video');
  }
  await page.getByTestId('start-monitor').click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="start-monitor"]')?.getAttribute('aria-pressed') === 'true',
    null,
    { timeout: 30_000 },
  );
  log('monitoring started; waiting for real detection events…');
  const firstEvents = await poll(
    async () => {
      const events = await listEventsForReport();
      return events.length >= 1 ? events : null;
    },
    60_000,
    500,
    'first real detection event',
  );
  let events = firstEvents;
  try {
    events = await poll(
      async () => {
        const current = await listEventsForReport();
        return current.length >= 2 ? current : null;
      },
      20_000,
      500,
      'second real detection event',
    );
  } catch (error) {
    report.notes.push(`Only ${firstEvents.length} event(s) arrived within the wait: ${error.message}`);
  }
  report.events = events;
  log(`events observed: ${events.map((event) => `${event.type}:${event.title}`).join(', ')}`);
  check('real ONNX rule events generated', events.length >= 1, `${events.length} event(s)`);
  await page.waitForSelector('[data-testid="live-alert"]', { state: 'visible', timeout: 10_000 }).catch((error) => {
    report.notes.push(`Live alert strip not visible: ${error instanceof Error ? error.message : String(error)}`);
  });
  await page.waitForSelector('.live-overlay .person-group', { timeout: 10_000 }).catch((error) => {
    report.notes.push(`Person overlay not visible: ${error instanceof Error ? error.message : String(error)}`);
  });
  await page.waitForTimeout(1100);
  await shot('02-live-running.png', { settle: 350 });

  // --- New in v1.1: zone editor (grid / template / vertex drag controls) ---
  try {
    await page.getByTestId('edit-zones').click();
    await page.locator('[data-testid="zone-edit-bar"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(650);
    await shot('11-zone-editor.png', { settle: 300 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    const editorStillOpen = await page.locator('[data-testid="zone-edit-bar"]').count();
    check('zone editor opens from live page and closes cleanly', editorStillOpen === 0, `bars=${editorStillOpen}`);
  } catch (error) {
    report.notes.push(`Zone editor capture skipped: ${error instanceof Error ? error.message : String(error)}`);
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.waitForTimeout(700);
  }

  // --- "More" popover (camera name / runtime diagnostics in real mode) ---
  await page.locator('.live-more-trigger').click();
  await page.locator('.live-more-panel').waitFor({ state: 'visible', timeout: 6000 });
  await shot('03-live-more.png', { settle: 450 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  if (await page.locator('.live-more').evaluate((element) => element.open).catch(() => false)) {
    await page.locator('.live-more-trigger').click();
    await page.waitForTimeout(300);
  }

  // --- Overview while monitoring (real alert + KPIs) ---
  await openPage('总览', 'page-overview');
  await page.waitForSelector('.overview-kpis', { state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(1900);
  check('overview shows live alert state', (await page.locator('.overview-hero').innerText()).includes('待处理'));
  await shot('04-overview-monitoring.png', { settle: 300 });

  // --- Stop monitoring, then capture the remaining pages ---
  await openPage('实时画面', 'page-live');
  await page.getByTestId('start-monitor').click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="start-monitor"]')?.getAttribute('aria-pressed') === 'false',
    null,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(800);

  await openPage('事件中心', 'page-events');
  await page.locator('.event-row').first().waitFor({ state: 'visible', timeout: 15_000 });
  await page.locator('.event-row-open').first().click();
  await page.locator('.event-row.is-selected').first().waitFor({ state: 'visible', timeout: 6000 });
  await page.waitForTimeout(900);
  await shot('05-events.png', { settle: 300 });

  await openPage('规则与区域', 'page-rules');
  await page.waitForTimeout(500);
  await shot('06-rules.png', { settle: 300 });
  try {
    await page.locator('[data-testid="rule-row-helmet"] .rule-schedule-btn').click();
    await page.locator('[data-testid="schedule-editor"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(450);
    await shot('12-schedule-editor.png', { settle: 250 });
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="schedule-editor"]').waitFor({ state: 'hidden', timeout: 6000 }).catch(() => undefined);
    await page.waitForTimeout(350);
    check('schedule editor opens on rule row', true);
  } catch (error) {
    report.notes.push(`Schedule editor capture skipped: ${error instanceof Error ? error.message : String(error)}`);
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.waitForTimeout(350);
  }
  // v1.2: extended rules live in a separate section below the base rules.
  try {
    await page.locator('section.rules-sheet-extended').scrollIntoViewIfNeeded();
    await page.getByTestId('rule-row-goggles').waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(500);
    await shot('14-rules-extended.png', { settle: 300 });
    check('v1.2 extended rules section visible', true, '护目镜/手套/口罩/人数/车辆/火焰/烟雾');
  } catch (error) {
    report.notes.push(`Extended rules capture skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
  await page.getByRole('tab', { name: /区域/ }).click();
  await page.waitForTimeout(650);
  const zoneText = await page.locator('[data-testid="page-rules"]').innerText();
  check('seeded zones visible on zones tab', zoneText.includes('检测线入口') && zoneText.includes('举升机下方作业区'));
  await shot('07-zones.png', { settle: 300 });

  await openPage('报表', 'page-reports');
  await page.waitForTimeout(1200);
  const reportText = await page.locator('[data-testid="page-reports"]').innerText();
  check('reports page summarizes real events', /事件总数/.test(reportText) && !reportText.includes('还没有可汇总的事件'));
  await shot('10-reports.png', { settle: 300 });

  await openPage('系统设置', 'page-settings');
  await page.waitForTimeout(650);
  await shot('08-settings.png', { settle: 300 });
  try {
    await shot('09-settings-full.png', { fullPage: true, settle: 300 });
  } catch (error) {
    report.notes.push(`Full-page settings screenshot failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // --- New in v1.1: workstation manager (add a second station) ---
  try {
    await openPage('实时画面', 'page-live');
    await page.locator('.live-more-trigger').click();
    await page.locator('.live-more-panel').waitFor({ state: 'visible', timeout: 6000 });
    await page.locator('.camera-switch-row button').click();
    await page.locator('[data-testid="camera-manager"]').waitFor({ state: 'visible', timeout: 8000 });
    await page.locator('[data-testid="camera-manager"] input[aria-label="新工位名称"]').fill('2 号工位');
    await page.locator('.camera-add-row .btn-primary').click();
    await page.locator('.camera-manage-row').nth(1).waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(750);
    const cameras = await page.locator('.camera-switch-row select option').allTextContents();
    check('workstation manager adds a second station', cameras.includes('2 号工位'), cameras.join(' / '));
    await shot('13-camera-manager.png', { settle: 300 });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  } catch (error) {
    report.notes.push(`Workstation manager capture skipped: ${error instanceof Error ? error.message : String(error)}`);
    await page.keyboard.press('Escape').catch(() => undefined);
  }

  const finalEvents = await listEventsForReport();
  report.events = finalEvents;
  check('event store persisted after capture', finalEvents.length >= 1, `${finalEvents.length} event(s)`);
  const capturedNames = new Set(report.screenshots.map((item) => item.name));
  for (const required of [
    '02-live-running.png',
    '05-events.png',
    '06-rules.png',
    '07-zones.png',
    '08-settings.png',
    '10-reports.png',
    '13-camera-manager.png',
    '14-rules-extended.png',
  ]) {
    check(`required Linux screenshot ${required}`, capturedNames.has(required));
  }
  check('screenshots captured', report.screenshots.length >= 9, `${report.screenshots.length} files`);
  check('no uncaught page errors', report.pageErrors.length === 0, `${report.pageErrors.length}`);
  report.mainStderr = stderr;
}

const exitCode = await (async () => {
  try {
    await run();
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error);
    report.error = message;
    console.error(`[capture] FAILED: ${message}`);
    if (page && !page.isClosed()) {
      try {
        await page.screenshot({ path: path.join(outDir, '99-failure.png'), timeout: 15_000 });
        log('wrote 99-failure.png');
      } catch {
        /* ignore */
      }
      try {
        report.pageTextAtFailure = (await page.locator('body').innerText()).slice(0, 3000);
      } catch {
        /* ignore */
      }
    }
    return 1;
  } finally {
    report.finishedAt = new Date().toISOString();
    report.result = report.error ? 'FAIL' : 'PASS';
    try {
      if (electronApp) await withTimeout(electronApp.close(), 20_000, 'closing Electron');
    } catch {
      /* ignore */
    }
    try {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, 'capture-report.txt'), reportText(), 'utf8');
      writeFileSync(path.join(outDir, 'capture-report.json'), JSON.stringify(report, null, 2), 'utf8');
      log(`report: ${path.join(outDir, 'capture-report.txt')}`);
      log(`result: ${report.result}`);
    } catch (error) {
      console.error(`[capture] could not write report: ${error instanceof Error ? error.stack : String(error)}`);
    }
  }
})();

process.exit(exitCode);
