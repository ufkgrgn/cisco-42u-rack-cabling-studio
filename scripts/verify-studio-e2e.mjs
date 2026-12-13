import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PREVIEW_PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}/studio.html`;
const BUILD_DIR = path.resolve(ROOT_DIR, process.env.RACK_STUDIO_BUILD_DIR || 'dist');

async function waitForServer(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Vite preview server at ${url}`);
}

async function launchBrowser() {
  const launchAttempts = [
    { headless: true },
    { headless: true, channel: 'msedge' },
    { headless: true, channel: 'chrome' },
  ];

  let lastErr;
  for (const opts of launchAttempts) {
    try {
      return await chromium.launch({ ...opts, args: ['--enable-unsafe-swiftshader'] });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Unable to launch Playwright Chromium browser');
}

function createSampleMobileProjectJson() {
  const now = new Date().toISOString();
  return JSON.stringify({
    schemaVersion: 3,
    id: 'proj-e2e-mobile',
    name: 'E2E Mobile Field Site',
    metadata: {
      createdAt: now,
      updatedAt: now,
      author: 'E2E Verifier',
      generator: 'RackStudio v4',
    },
    activeRackId: 'rack-1',
    racks: [
      {
        id: 'rack-1',
        name: 'MDF Cabinet A1',
        totalU: 42,
        widthMm: 600,
        depthMm: 1000,
        maxLoadKg: 1000,
        positionX: 0,
        devices: [
          {
            instanceId: 'dev-sw-1',
            catalogId: 'cisco-catalyst-9300-48p',
            rackId: 'rack-1',
            startU: 10,
            uHeight: 1,
            face: 'front',
            customLabel: 'Core Switch 01',
            assetTag: 'AST-SW-01',
          },
          {
            instanceId: 'dev-pp-1',
            catalogId: 'patch-cat6a-24-stp',
            rackId: 'rack-1',
            startU: 20,
            uHeight: 1,
            face: 'front',
            customLabel: 'Patch Panel 01',
            assetTag: 'AST-PP-01',
          },
        ],
      },
    ],
    cables: [
      {
        id: 'cbl-e2e-1',
        from: {
          rackId: 'rack-1',
          deviceInstanceId: 'dev-sw-1',
          portId: 'port_1',
          face: 'front',
        },
        to: {
          rackId: 'rack-1',
          deviceInstanceId: 'dev-pp-1',
          portId: 'pt_1',
          face: 'front',
        },
        color: '#2563eb',
        category: 'copper',
        routingStyle: 'structured',
        lengthMeters: 1.5,
      },
    ],
    customCatalog: {},
  });
}

function attachErrorCollectors(page) {
  const consoleErrors = [];
  const pageErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location();
      consoleErrors.push(loc?.url ? `${msg.text()} (${loc.url})` : msg.text());
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      consoleErrors.push(`HTTP ${res.status()} ${res.url()}`);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on('dialog', (dialog) => dialog.accept());

  return { consoleErrors, pageErrors };
}

async function runDesktopE2E(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);

  try {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    await page.waitForSelector('[data-testid="desktop-studio-shell"][data-viewport-tier="desktop"]');
    await page.waitForSelector('[data-testid="studio-viewport"][data-engine-status="ready"]', {
      timeout: 15_000,
    });

    const canvasBox = await page.locator('[data-testid="studio-canvas"]').boundingBox();
    assert.ok(canvasBox && canvasBox.width > 300 && canvasBox.height > 300, 'Desktop canvas has non-zero bounds');

    assert.ok(canvasBox.width >= 1440 * 0.7);
    await page.getByTestId('sidebar-tab-catalog').click();
    const deviceSearch = page.locator('input[placeholder*="Donanım ara"]');
    await deviceSearch.fill('Nexus');
    await page.locator('.switch-preview').first().click();
    await page.locator('dialog[open] canvas').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({state:'hidden'});
    await deviceSearch.fill('');
    // Mount a device from catalog
    const mountBtn = page.locator('[data-device-id] button:has-text("Mount")').first();
    await mountBtn.waitFor({ state: 'visible' });
    await mountBtn.click();

    await page.waitForSelector('footer:has-text("Mounted Devices: 1")');

    // Open Ctrl+K Command Palette and close with Escape
    await page.keyboard.press('Control+k');
    const paletteDialog = page.locator('[role="dialog"][aria-label="Command Palette"]');
    await paletteDialog.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await paletteDialog.waitFor({ state: 'hidden' });

    // Open NetBox YAML modal & import sample Cisco YAML
    await page.getByRole('button', { name: 'NetBox YAML', exact: true }).click();
    const netboxDialog = page.locator('[role="dialog"][aria-label="Import NetBox Device Type"]');
    await netboxDialog.waitFor({ state: 'visible' });
    await netboxDialog.locator('button:has-text("Load Sample")').click();
    await netboxDialog.locator('[data-testid="netbox-preview-model"]').waitFor({ state: 'visible' });
    await netboxDialog.locator('button:has-text("Import Device")').click();
    await netboxDialog.waitFor({ state: 'hidden' });

    // Verify imported NetBox device appears in catalog search
    const catalogSearch = page.locator('input[placeholder*="Ara"]').first();
    if (await catalogSearch.count()) {
      await catalogSearch.fill('Catalyst 9300-24P');
      await page.locator('[data-device-id="cisco-catalyst-9300-24p"]').waitFor({ state: 'visible' });
      await catalogSearch.fill('');
    }

    // Open Cables tab (VirtualizedCableSchedule)
    await page.click('[data-testid="sidebar-tab-schedule"]');
    await page.waitForSelector('[data-testid="virtualized-cable-schedule"]');

    // Open Details tab (ContextualInspector)
    await page.click('[data-testid="sidebar-tab-inspector"]');
    await page.waitForSelector('[data-testid="contextual-inspector"]');
    await page.waitForSelector('[data-testid="device-inspector"]');
    const desktopRail = page.getByTestId('desktop-right-rail');
    const movePanel = page.getByRole('button', { name: 'Move panel', exact: true });
    await movePanel.click();
    await desktopRail.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-right-rail"]')?.getAttribute('data-dock') === 'left');
    await movePanel.click();
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-right-rail"]')?.getAttribute('data-dock') === 'right');

    await page.getByRole('button', {name:'Cabling', exact:true}).click();
    // Run the real camera and wait for rendered tiers, not just button clicks.
    const waitTier = tier => page.locator('.zoom-dock [data-lod="' + tier + '"]').waitFor({timeout:5000});
    const reset = page.getByLabel('Reset Zoom', {exact:true});
    await reset.click();
    await waitTier('detailed');
    await page.getByLabel('Zoom Out').click();
    await waitTier('standard');
    for (let i=0;i<5;i++) await page.getByLabel('Zoom Out').click();
    await waitTier('overview');
    for (let i=0;i<2;i++) await page.getByLabel('Zoom In').click();
    await waitTier('standard');
    await reset.click();
    await waitTier('detailed');
    assert.equal(await reset.innerText(), '100%');
    await page.getByTestId('device-inspector').waitFor({state:'visible'});
    const tool = name => page.getByRole('button',{name,exact:true});
    await tool('Layers').click();
    await page.locator('.workspace-panel').getByLabel('Copper').uncheck();
    await tool('Show all').click();
    assert.ok(await page.locator('.workspace-panel').getByLabel('Copper').isChecked());
    await tool('Layers').click();
    await page.keyboard.down('x');
    await page.locator('[aria-label="Hold for X-Ray"][aria-pressed=true]').waitFor();
    await page.keyboard.up('x');
    await page.locator('[aria-label="Hold for X-Ray"][aria-pressed=false]').waitFor();
    await tool('Saved views').click();
    await page.getByLabel('View name').fill('MDF detail');
    await tool('Save view').click();
    await tool('Zoom Out').click();
    await waitTier('standard');
    await tool('Saved views').click();
    await page.locator('.workspace-panel').getByText('MDF detail',{exact:true}).click();
    await waitTier('detailed');
    assert.equal(await reset.innerText(),'100%');
    for(let i=0;i<4;i++)await tool('Zoom In').click();
    await waitTier('micro');
    await tool('Schematic').click();
    await reset.click();
    await waitTier('detailed');
    await tool('Bundled').click();
    await page.locator('.bundle-menu').waitFor();
    await tool('Realistic').click();
    await page.getByLabel('Cable opacity').fill('35');
    await page.getByRole('button', {name:'Analysis', exact:true}).click();
    await page.getByLabel('Analysis map').waitFor();
    const review = page.locator('.design-review');
    await review.getByText('Design review · All racks').waitFor();
    await review.getByText('Bill of materials', {exact:false}).click();
    const bom = page.waitForEvent('download');
    await review.getByText('Export BOM · CSV').click();
    assert.equal((await bom).suggestedFilename(),'rack-studio-bom.csv');
    await review.getByText('Bill of materials', {exact:false}).click();
    await page.getByLabel('Analysis map').selectOption('vlan');
    await page.getByTestId('engineering-settings').waitFor();
    await page.getByLabel('Analysis map').selectOption('poe');
    const panel=page.getByTestId('engineering-settings');
    await panel.locator('input[name=weight]').fill('6.25');
    await tool('Apply device settings').click();
    await panel.getByText('Saved to project').waitFor();
    await page.keyboard.press('Control+z');
    assert.notEqual(await panel.locator('input[name=weight]').inputValue(),'6.25');
    await page.keyboard.press('Control+y');
    assert.equal(await panel.locator('input[name=weight]').inputValue(),'6.25');
    await page.getByRole('button', {name:'Layout', exact:true}).click();
    await tool('Focus mode').click();
    await page.getByRole('button', { name: 'Focus mode', pressed: true }).click();
    await page.getByRole('button', { name: 'Focus mode', pressed: false }).waitFor();

    // Fit the single rack so its empty middle units are at the center of the canvas.
    await page.getByLabel('Fit to Screen').click();
    const canvas = page.getByTestId('studio-canvas');
    const { width, height } = await canvas.boundingBox();
    const center = { x: width / 2, y: height / 2 };
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await canvas.click({ position: center });
    await page.locator('footer').filter({ hasText: 'Mounted Devices: 2' }).waitFor();
    await page.keyboard.press('Control+z');
    await page.locator('footer').filter({ hasText: 'Mounted Devices: 1' }).waitFor();

    await tool('Measure distance').click();
    await canvas.click({ position: center });
    await canvas.click({ position: { x: center.x, y: center.y + 100 } });
    await page.locator('.cad-ruler').getByText(/\d+(?:\.\d+)?\s*mm/).waitFor();
    await page.getByRole('button', { name: 'Measure distance', pressed: true }).click();
    await page.getByRole('button', { name: 'Measure distance', pressed: false }).waitFor();

    // Toggle 3D Viewport in Desktop and verify lazy 3D UI/controls mount cleanly alongside Inspector
    await page.click('[data-testid="toolbar-mode-3d"]');
    await page.waitForSelector('[data-testid="studio-viewport-3d"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="viewer3d-controls-hud"]');
    await page.waitForSelector('[data-testid="studio-viewport-3d"][data-viewer-status="ready"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="desktop-right-rail"]');
    await page.click('[data-testid="viewer3d-doors-toggle"]');
    await page.click('[data-testid="viewer3d-preset-front"]');

    // Switch back to 2D Viewport cleanly
    const presentation = page.getByLabel('Presentation mode');
    await presentation.click();
    assert.equal(await presentation.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await page.locator('[aria-label="Presentation mode"][aria-pressed="false"]').waitFor();
    await page.click('[data-testid="toolbar-mode-2d"]');
    await page.waitForSelector('[data-testid="studio-viewport"][data-engine-status="ready"]', {
      timeout: 15_000,
    });

    const legacyFixture = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'tests/fixtures/product/project-rich-v1.json')));
    await page.locator('[data-testid="shared-project-import-input"]').setInputFiles({
      name: 'project-rich-v1.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(legacyFixture)),
    });
    await page.locator('footer').filter({ hasText: 'Mounted Devices: 2' }).waitFor();
    await page.getByText('Saved on this device', { exact: true }).waitFor();
    const projects = page.getByRole('tablist', { name: 'Open projects' });
    await projects.getByRole('tab', { selected: false }).click();
    await page.locator('footer').filter({ hasText: 'Mounted Devices: 1' }).waitFor();
    await projects.getByRole('tab', { selected: false }).click();
    await page.locator('footer').filter({ hasText: 'Mounted Devices: 2' }).waitFor();
    await page.getByText('Saved on this device', { exact: true }).waitFor();
    await page.getByTestId('toolbar-mode-topology').click();
    await page.getByLabel('Topology canvas').waitFor();
    await page.getByLabel('Topology type').selectOption('logical');
    await page.getByLabel('Topology type').selectOption('physical');
    await page.getByLabel('Link layer').selectOption('speed');
    await page.locator('.plan-row').first().click();
    await page.locator('.plan-info button').filter({hasText:' · '}).first().click();
    await page.getByLabel('Allowed VLANs').fill('10,20');
    await page.getByText('Apply link settings',{exact:true}).click();
    await page.getByLabel('VLAN filter').selectOption('20');
    await page.getByTestId('toolbar-mode-floor').click();
    await page.locator('.plan-row').first().click();
    const xField=page.getByLabel('X (mm)',{exact:true});
    await xField.fill('1500');
    await page.getByRole('button',{name:'Apply',exact:true}).click();
    await page.getByRole('button',{name:'Rotate',exact:true}).click();
    await page.locator('.plan-info').getByText(/90°/).waitFor();
    await page.getByLabel('Undo',{exact:true}).click();
    await page.locator('.plan-info').getByText(/· 0°/).waitFor();
    assert.equal(await xField.inputValue(),'1500');
    await page.getByText('Open in 2D',{exact:true}).click();
    await page.locator('[data-engine-status="ready"]').waitFor();
    await page.getByText('Saved on this device', { exact: true }).waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('toolbar-mode-floor').click();
    await page.locator('.plan-row').first().click();
    assert.equal(await xField.inputValue(),'1500');
    await page.getByTestId('toolbar-mode-2d').click();
    await page.locator('footer').filter({ hasText: 'Mounted Devices: 2' }).waitFor();
    await page.getByText('Saved on this device', { exact: true }).waitFor();

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.clientWidth,
      `Desktop horizontal overflow: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`
    );

    assert.deepEqual(consoleErrors, [], `Desktop console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Desktop page errors: ${pageErrors.join('; ')}`);

    console.log('[E2E] Desktop (1440x900) PASSED');
  } finally {
    await context.close();
  }
}

async function runTabletE2E(browser) {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  const page = await context.newPage();
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);

  try {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    await page.waitForSelector('[data-testid="desktop-studio-shell"][data-viewport-tier="tablet"]');
    await page.waitForSelector('[data-testid="studio-viewport"][data-engine-status="ready"]', {
      timeout: 15_000,
    });

    // Open left Catalog drawer, then close via close button
    await page.click('[data-testid="tablet-toggle-left-drawer"]');
    await page.waitForSelector('[data-testid="tablet-left-drawer"]');
    await page.waitForSelector('[data-testid="tablet-drawer-backdrop"]');
    await page.click('button[aria-label="Close left drawer"]');
    await page.locator('[data-testid="tablet-left-drawer"]').waitFor({ state: 'hidden' });

    // Open right Inspector drawer, then close via backdrop
    await page.click('[data-testid="tablet-toggle-right-drawer"]');
    await page.waitForSelector('[data-testid="tablet-right-drawer"]');
    await page.waitForSelector('[data-testid="contextual-inspector"]');
    await page.click('[data-testid="tablet-drawer-backdrop"]');
    await page.locator('[data-testid="tablet-right-drawer"]').waitFor({ state: 'hidden' });

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.clientWidth,
      `Tablet horizontal overflow: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`
    );

    assert.deepEqual(consoleErrors, [], `Tablet console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Tablet page errors: ${pageErrors.join('; ')}`);

    console.log('[E2E] Tablet (820x1180) PASSED');
  } finally {
    await context.close();
  }
}

async function runMobileE2E(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);

  try {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });

    // FieldMobileShell must render automatically without desktop shell/sidebar
    await page.waitForSelector('[role="tab"]:has-text("Kabinler")');
    assert.equal(await page.locator('[data-testid="desktop-studio-shell"]').count(), 0);
    assert.equal(await page.locator('[data-testid="studio-sidebar"]').count(), 0);

    // Import sample V3 topology via shared hidden input so mobile has devices & cables to trace/observe
    const input = page.locator('[data-testid="shared-project-import-input"]');
    await input.setInputFiles({
      name: 'mobile-e2e.json',
      mimeType: 'application/json',
      buffer: Buffer.from(createSampleMobileProjectJson(), 'utf-8'),
    });
    await page.waitForSelector('header:has-text("E2E Mobile Field Site")');

    // Switch through all 4 tabs and verify active state
    await page.click('#mobile-tab-trace');
    await page.waitForSelector('#mobile-tab-trace[aria-selected="true"]');
    await page.waitForSelector('#mobile-tabpanel-trace');

    await page.click('#mobile-tab-patch');
    await page.waitForSelector('#mobile-tab-patch[aria-selected="true"]');
    await page.waitForSelector('#mobile-tabpanel-patch');

    // Log a field observation
    await page.fill('#obs-note-input', 'E2E verified port label');
    await page.click('button:has-text("Gözlemi Kaydet")');
    await page.waitForSelector('text=Son Gözlemler (1)');

    await page.click('#mobile-tab-qr');
    await page.waitForSelector('#mobile-tab-qr[aria-selected="true"]');
    await page.waitForSelector('#mobile-tabpanel-qr');

    await page.click('#mobile-tab-racks');
    await page.waitForSelector('#mobile-tab-racks[aria-selected="true"]');
    await page.waitForSelector('#mobile-tabpanel-racks');

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      overflow.scrollWidth <= overflow.innerWidth,
      `Mobile horizontal overflow: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`
    );

    assert.deepEqual(consoleErrors, [], `Mobile console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Mobile page errors: ${pageErrors.join('; ')}`);

    console.log('[E2E] Mobile (390x844) PASSED');
  } finally {
    await context.close();
  }
}

async function main() {
  const distStudioHtml = path.join(BUILD_DIR, 'studio.html');
  assert.ok(fs.existsSync(distStudioHtml), 'dist/studio.html must exist before running E2E verification (run vite build first)');

  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const previewProc = spawn(
    process.execPath,
    [viteBin, 'preview', '--outDir', BUILD_DIR, '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'],
    { cwd: ROOT_DIR, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let serverLogs = '';
  previewProc.stdout.on('data', (d) => { serverLogs += d.toString(); });
  previewProc.stderr.on('data', (d) => { serverLogs += d.toString(); });

  let browser;
  try {
    await waitForServer(BASE_URL, 15_000);
    browser = await launchBrowser();

    await runDesktopE2E(browser);
    await runTabletE2E(browser);
    await runMobileE2E(browser);

    console.log('[E2E] All 3 viewports passed 100%!');
  } catch (err) {
    console.error('[E2E] Verification failed:', err);
    if (serverLogs) console.error('[E2E] Vite preview output:\n' + serverLogs);
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (!previewProc.killed) {
      previewProc.kill();
    }
  }
}

await main();
