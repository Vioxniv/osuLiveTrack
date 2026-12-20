import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { ConfigStore } from '../dist/core/config-store.js';
import { HistoryStore } from '../dist/core/history-store.js';
import { buildCapabilitiesMatrix, StateStore } from '../dist/core/state-store.js';
import { DemoProvider } from '../dist/providers/demo-provider.js';
import { startHttpServer } from '../dist/server/http-server.js';

const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'tests', '__screenshots__');
const DOC_ASSETS_DIR = path.resolve(process.cwd(), 'docs', 'assets');

const SCENARIOS = [
  {
    name: 'slot',
    query: 'layout=slot&w=462&h=540&demo=1',
    w: 462,
    h: 540,
    expectTexts: ['THIS STREAM', 'BEST', 'LAST'],
    lastRowVisible: true,
  },
  {
    name: 'slot-compact',
    query: 'layout=slot-compact&w=462&h=256&demo=1',
    w: 462,
    h: 256,
    expectTexts: ['THIS STREAM', 'BEST'],
    lastRowVisible: false,
  },
  {
    name: 'wide',
    query: 'layout=wide&w=640&h=200&demo=1',
    w: 640,
    h: 200,
    expectTexts: ['THIS STREAM', 'BEST'],
    lastRowVisible: false,
  },
  { name: 'compact', query: 'layout=compact&w=360&h=120&demo=1', w: 360, h: 120 },
  { name: 'minimal', query: 'layout=minimal&w=360&h=56&demo=1', w: 360, h: 56 },
  {
    name: 'slot-offline',
    query: 'layout=slot&w=462&h=540&demo=1&state=offline',
    w: 462,
    h: 540,
    expectText: 'RECONNECTING',
    expectDim: true,
  },
  {
    name: 'slot-stale',
    query: 'layout=slot&w=462&h=540&demo=1&state=stale',
    w: 462,
    h: 540,
    expectText: 'STALE',
    expectDim: true,
  },
];

async function run() {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-e2e-'));

  fs.writeFileSync(
    path.join(tempDir, 'config.json'),
    JSON.stringify({ server: { host: '127.0.0.1', port: 0 } }),
  );

  const configStore = new ConfigStore({ rootDir: tempDir, env: {} });
  const historyStore = new HistoryStore({ filePath: path.join(tempDir, 'history.json') });
  const stateStore = new StateStore(configStore.getDisplayConfig(), 'osu');
  stateStore.setCapabilities(buildCapabilitiesMatrix({ tosuEnabled: false, tosuConnected: false }));

  const demo = new DemoProvider({ tickMs: 0 });
  await demo.start({ getConfig: () => configStore.getPublicConfig(), stateStore });
  demo.step();
  demo.step();

  const server = await startHttpServer({
    configStore,
    historyStore,
    stateStore,
    webDir: path.resolve(process.cwd(), 'web'),
    keepaliveMs: 120,
  });

  const browser = await chromium.launch();

  try {
    // Verify idle overlay stays live past watchdogMs when ping events arrive
    {
      const context = await browser.newContext({ viewport: { width: 462, height: 540 } });
      const page = await context.newPage();
      await page.goto(
        `http://127.0.0.1:${server.port}/overlay/tracker?layout=slot&w=462&h=540&watchdogMs=300`,
        { waitUntil: 'networkidle' },
      );
      await page.waitForSelector('.olt-panel');
      await page.waitForTimeout(750);
      const conn = await page.getAttribute('#olt-shell', 'data-conn');
      assert.equal(conn, 'demo', 'Idle overlay must remain active when SSE ping events arrive');
      await context.close();
      console.log('Playwright OK: idle-ping-keepalive');
    }

    // Verify minimal layout rank delta color follows sign (red on drop, muted on 0)
    {
      const negStore = new StateStore(configStore.getDisplayConfig(), 'osu');
      negStore.replaceState((prev) => ({
        ...prev,
        mode: 'demo',
        profile: { ...prev.profile, globalRank: 45000 },
        rankHistory: { ...prev.rankHistory, delta: -120, bars: [] },
      }));
      const negServer = await startHttpServer({
        configStore,
        historyStore,
        stateStore: negStore,
        webDir: path.resolve(process.cwd(), 'web'),
      });
      try {
        const context = await browser.newContext({ viewport: { width: 360, height: 56 } });
        const page = await context.newPage();
        await page.goto(
          `http://127.0.0.1:${negServer.port}/overlay/tracker?layout=minimal&w=360&h=56`,
          { waitUntil: 'networkidle' },
        );
        await page.waitForSelector('[data-role="minimal-delta"]');
        const negColor = await page.evaluate(
          () => getComputedStyle(document.querySelector('[data-role="minimal-delta"]')).color,
        );
        assert.equal(negColor, 'rgb(244, 63, 94)');
        await context.close();
        console.log('Playwright OK: minimal-delta-color');
      } finally {
        await negServer.close();
      }
    }

    for (const sc of SCENARIOS) {
      const context = await browser.newContext({
        viewport: { width: sc.w, height: sc.h },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));

      const url = `http://127.0.0.1:${server.port}/overlay/tracker?${sc.query}`;
      await page.goto(url, { waitUntil: 'networkidle' });
      await page.waitForSelector('.olt-panel');
      // Allow transitions to settle cleanly
      await page.waitForTimeout(250);

      const metrics = await page.evaluate(() => {
        const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
        const bodyBg = getComputedStyle(document.body).backgroundColor;
        const root = document.getElementById('olt-root');
        const shell = document.getElementById('olt-shell');
        const rootRect = root.getBoundingClientRect();
        const shellOpacity = shell ? Number(getComputedStyle(shell).opacity) : 1;

        const overflows = [];
        for (const el of [root, ...document.querySelectorAll('.olt-panel')]) {
          if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
            overflows.push({
              tag: el.className || el.id,
              sw: el.scrollWidth,
              cw: el.clientWidth,
              sh: el.scrollHeight,
              ch: el.clientHeight,
            });
          }
        }

        const lastRow = document.querySelector('.olt-last-row');
        let lastRowVisible = false;
        if (lastRow) {
          const style = getComputedStyle(lastRow);
          const rect = lastRow.getBoundingClientRect();
          lastRowVisible =
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            rect.width > 0 &&
            rect.height > 0;
        }

        return {
          htmlBg,
          bodyBg,
          width: Math.round(rootRect.width),
          height: Math.round(rootRect.height),
          shellOpacity,
          overflows,
          textContent: document.body.textContent ?? '',
          lastRowVisible,
        };
      });

      assert.deepEqual(errors, [], `Page errors on ${sc.name}: ${errors.join(', ')}`);
      assert.equal(metrics.htmlBg, 'rgba(0, 0, 0, 0)', `${sc.name}: html must be transparent`);
      assert.equal(metrics.bodyBg, 'rgba(0, 0, 0, 0)', `${sc.name}: body must be transparent`);
      assert.equal(metrics.width, sc.w, `${sc.name}: root width mismatch`);
      assert.equal(metrics.height, sc.h, `${sc.name}: root height mismatch`);
      assert.deepEqual(
        metrics.overflows,
        [],
        `${sc.name}: overflow detected: ${JSON.stringify(metrics.overflows)}`,
      );

      if (sc.expectText) {
        assert.equal(
          metrics.textContent.includes(sc.expectText),
          true,
          `${sc.name}: expected "${sc.expectText}"`,
        );
      }
      if (sc.expectTexts) {
        for (const text of sc.expectTexts) {
          assert.equal(metrics.textContent.includes(text), true, `${sc.name}: expected "${text}"`);
        }
      }
      if (sc.lastRowVisible !== undefined) {
        assert.equal(
          metrics.lastRowVisible,
          sc.lastRowVisible,
          `${sc.name}: last-play row visibility`,
        );
      }
      if (sc.expectDim) {
        assert.ok(metrics.shellOpacity < 0.9, `${sc.name}: expected dimmed opacity`);
      }

      const shotPath = path.join(SCREENSHOTS_DIR, `${sc.name}.png`);
      await page.screenshot({
        path: shotPath,
        omitBackground: true,
      });

      if (sc.name === 'slot' || sc.name === 'slot-compact') {
        fs.mkdirSync(DOC_ASSETS_DIR, { recursive: true });
        fs.copyFileSync(shotPath, path.join(DOC_ASSETS_DIR, `preview-${sc.name}.png`));
      }

      await context.close();
      console.log(`Playwright OK: ${sc.name} (${sc.w}x${sc.h})`);
    }
  } finally {
    await browser.close();
    await server.close();
    await demo.stop();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
