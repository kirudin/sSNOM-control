// Isolated browser interaction test. All requests are intercepted; no instrument access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const errors = [], requests = [];
    const dialogs = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    page.on('pageerror', e => errors.push(e.message));
    let scanId = 'fixture-1', geometry = true, failImage = false, xRange = 8;
    const scan = () => ({ id: scanId, filename: 'test.txt', width: 200, height: 100,
      geometry: geometry ? {x_center_um: 10, y_center_um: 20, x_range_um: xRange, y_range_um: 4, angle_deg: 156} : null,
      channels: [{label: 'Topography FWD', scale: .1, offset: 0}, {label: 'Phase FWD', scale: 1, offset: 0}] });
    const raster = Buffer.alloc(200 * 100 * 4);
    for (let i = 0; i < 20000; i++) raster.writeInt32LE(i % 200 + Math.round(20 * Math.sin(i / 900)), i * 4);
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/spectrum/line_scan') {
        requests.push(route.request().method());
        const isImage = url.searchParams.has('channel');
        await route.fulfill({status: isImage && failImage ? 400 : 200, contentType: 'application/json',
          body: JSON.stringify(isImage && failImage ? {ok:false,error:'Fixture read error'} :
            isImage ? {ok:true,pixels_base64:raster.toString('base64')} : {ok:true,scan:scan()})});
        return;
      }
      const filename = path.basename(url.pathname);
      if (!['index.html','style.css','plan_geometry.js','spatial_plan.js','line_image_preview.js'].includes(filename)) {
        await route.abort(); return;
      }
      let body = fs.readFileSync(path.join(root, filename));
      if (filename === 'index.html') body = body.toString().replace(/<script src="\.\/(script|spectrum_addon)\.js[^>]*><\/script>/g, '');
      await route.fulfill({ contentType: filename.endsWith('.html') ? 'text/html' : filename.endsWith('.css') ? 'text/css' : 'application/javascript', body });
    });
    await page.goto('http://plan.test/index.html');
    await page.evaluate(() => {
      const panel = document.getElementById('lineSpectrumPanel');
      panel.hidden = false;
      document.body.append(panel);
      Array.from(document.body.children).forEach(e => { if (e !== panel) e.style.display = 'none'; });
      panel.style.padding = '12px';
      document.getElementById('lineSpectrumTab').dispatchEvent(new Event('line-spectrum-opened'));
    });
    await page.waitForFunction(() => !document.getElementById('planTools').disabled);
    // Repeated polling with the same XY must not redraw the entire plan canvas.
    const drawCounts = await page.evaluate(async () => {
      const original = CanvasRenderingContext2D.prototype.clearRect;
      let draws = 0;
      CanvasRenderingContext2D.prototype.clearRect = function(...args) {
        if (this.canvas.id === 'planOverlay') draws++;
        return original.apply(this,args);
      };
      const settle = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const emit = (x, message='Measuring') => document.dispatchEvent(new CustomEvent('plan-acquisition-progress',
        {detail:{position:{x_um:x,y_um:0},completed:0,total:1,message}}));
      try {
        emit(0); await settle();
        const first=draws;
        for(let i=0;i<10;i++){emit(0);await settle();}
        const repeated=draws-first;
        emit(0,'Updated status'); await settle();
        const textOnly=draws-first;
        emit(.1); await settle();
        return {repeated,textOnly,moved:draws-first};
      } finally {CanvasRenderingContext2D.prototype.clearRect=original;}
    });
    assert.deepEqual(drawCounts,{repeated:0,textOnly:0,moved:1});
    const summary = () => page.locator('#planSummary').innerText();
    async function move(u, v) {
      const box = await page.locator('#planOverlay').boundingBox();
      await page.mouse.move(box.x + u * box.width, box.y + v * box.height, {steps: 5});
    }
    async function click(u,v) { await move(u,v); await page.mouse.down(); await page.mouse.up(); }
    async function drag(a,b) { await move(...a); await page.mouse.down(); await move(...b); await page.mouse.up(); }
    const shape=()=>page.evaluate(()=>window.DELAYLIM_GET_PLAN()?.shapes[0]);
    const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
    await page.locator('[data-plan-tool="line"]').click();
    await page.keyboard.down('Shift');
    await drag([.2,.2],[.7,.35]);
    await page.keyboard.up('Shift');
    let s=await shape(); near(s.a.v,s.b.v);
    // Modifier changes during a held drag take effect even without a pointer move.
    await move(s.b.u,s.b.v); await page.mouse.down(); await move(.25,.8);
    await page.keyboard.down('Shift');
    s=await shape(); near(s.a.u,s.b.u);
    await page.keyboard.up('Shift');
    s=await shape(); assert.ok(Math.abs(s.a.u-s.b.u)>.01);
    await page.keyboard.down('Shift'); await page.mouse.up(); await page.keyboard.up('Shift');
    s=await shape(); near(s.a.u,s.b.u);
    await page.locator('#planClear').click();
    await page.locator('[data-plan-tool="grid"]').click();
    await page.keyboard.down('Shift'); await drag([.25,.25],[.5,.5]); await page.keyboard.up('Shift');
    const square=async()=>{const q=await shape();near(Math.abs(q.b.u-q.a.u)*8,Math.abs(q.b.v-q.a.v)*4);return q;};
    s=await square();
    await page.keyboard.down('Shift');
    await drag([s.b.u,s.a.v],[.7,.1]);
    await page.keyboard.up('Shift');
    await square();
    await page.locator('#planUndo').click();
    assert.deepEqual(await shape(),s);
    await page.locator('#planClear').click();
    await page.locator('[data-plan-tool="point"]').click();
    await click(.2,.2);
    assert.match(await summary(), /^1 positions/);
    const before = await page.locator('.plan-position').innerText();
    await drag([.2,.2],[.3,.3]);
    assert.notEqual(await page.locator('.plan-position').innerText(), before);
    await page.locator('#planOverlay').press('Control+z');
    assert.equal(await page.locator('.plan-position').innerText(), before);
    await page.locator('[data-plan-tool="line"]').click();
    await drag([.1,.6],[.8,.6]);
    assert.match(await summary(), /^13 positions/);
    assert.match(await page.locator('#planDimensions').innerText(), /Length 5\.600.*\nSpacing 0\.509/);
    await page.locator('#planCount').fill('8'); await page.locator('#planCount').press('Tab');
    assert.match(await summary(), /^9 positions/);
    assert.match(await page.locator('#planDimensions').innerText(), /Spacing 0\.800/);
    const lineBefore = await page.locator('.plan-position').nth(8).innerText();
    await drag([.8,.6],[.8,.8]);
    assert.notEqual(await page.locator('.plan-position').nth(8).innerText(), lineBefore);
    await page.locator('[data-plan-tool="grid"]').click();
    await drag([.5,.1],[.8,.4]);
    assert.match(await summary(), /^34 positions/);
    await page.locator('#planNx').fill('3'); await page.locator('#planNx').press('Tab');
    await page.locator('#planNy').fill('2'); await page.locator('#planNy').press('Tab');
    assert.match(await summary(), /^15 positions/);
    const gridBefore = await page.locator('.plan-position').nth(9).innerText();
    await drag([.5,.1],[.45,.08]);
    assert.notEqual(await page.locator('.plan-position').nth(9).innerText(), gridBefore);
    await move(.6,.25); await page.mouse.down(); await move(.65,.3);
    await page.locator('#planOverlay').press('Escape'); await page.mouse.up();
    const stable = await page.locator('#planPositions').innerText();
    await page.locator('#planDelete').click();
    assert.match(await summary(), /^9 positions/);
    await page.locator('#planUndo').click();
    assert.equal(await page.locator('#planPositions').innerText(), stable);
    await page.selectOption('#lineImageChannel', '1');
    await page.waitForFunction(() => !document.getElementById('planTools').disabled);
    assert.equal(await page.locator('#planPositions').innerText(), stable);
    await page.evaluate(() => document.getElementById('lineSpectrumTab').dispatchEvent(new Event('line-spectrum-opened')));
    assert.equal(await page.locator('#planPositions').innerText(), stable);
    // Non-square physical image and overlay must stay registered at different viewport sizes.
    for (const width of [1400, 1000]) {
      await page.setViewportSize({width, height:1000});
      await page.waitForTimeout(80);
      const a = await page.locator('#lineImageCanvas').boundingBox(), b = await page.locator('#planOverlay').boundingBox();
      for (const key of ['x','y','width','height']) assert.ok(Math.abs(a[key] - b[key]) < 1);
      assert.ok(Math.abs(a.width / a.height - 2) < .01);
    }
    await page.setViewportSize({width:1400,height:1000});
    if (process.env.PLAN_SCREENSHOT) {
      await page.locator('#lineSpectrumPanel').screenshot({path:process.env.PLAN_SCREENSHOT});
      await page.evaluate(() => document.body.classList.add('dark-theme'));
      assert.equal(await page.locator('[data-plan-tool="grid"]').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(66, 111, 189)');
      await page.locator('#lineSpectrumPanel').screenshot({path:process.env.PLAN_SCREENSHOT.replace('.png','-dark.png')});
    }
    // Clear is immediate and reversible, without a modal confirmation.
    await page.locator('#planClear').click();
    assert.match(await summary(), /^0 positions/);
    assert.match(await page.locator('#planSafety').innerText(), /Undo restores/);
    await page.locator('#planUndo').click();
    assert.equal(await page.locator('#planPositions').innerText(), stable);
    // Refresh is immediate; preserve a plan only when physical coordinates match.
    await page.locator('#lineRefreshScan').click();
    await page.waitForFunction(() => !document.getElementById('lineRefreshScan').disabled);
    assert.equal(await page.locator('#planPositions').innerText(), stable);
    scanId = 'fixture-2';
    await page.locator('#lineRefreshScan').click();
    await page.waitForFunction(() => !document.getElementById('lineRefreshScan').disabled);
    assert.equal(await page.locator('#planPositions').innerText(), stable);
    assert.match(await page.locator('#planSafety').innerText(), /Plan retained/);
    xRange = 9; scanId = 'fixture-changed';
    await page.locator('#lineRefreshScan').click();
    await page.waitForFunction(() => !document.getElementById('lineRefreshScan').disabled);
    assert.match(await summary(), /^0 positions/);
    assert.match(await page.locator('#planSafety').innerText(), /Scan coordinates changed/);
    // Failed channel and missing geometry must not leave the editor enabled.
    failImage = true; await page.selectOption('#lineImageChannel', '0');
    await page.waitForFunction(() => document.getElementById('lineImageStatus').textContent.includes('Unable'));
    assert.equal(await page.locator('[data-plan-tool="point"]').isDisabled(), true);
    failImage = false; geometry = false; scanId = 'fixture-3';
    await page.locator('#lineRefreshScan').click();
    await page.waitForFunction(() => !document.getElementById('lineRefreshScan').disabled);
    assert.equal(await page.locator('[data-plan-tool="point"]').isDisabled(), true);
    assert.deepEqual(errors, []); assert.deepEqual(dialogs, []); assert.ok(requests.every(method => method === 'GET'));
    console.log('PASS: point/line/grid creation, dragging, handles, counts, undo, Escape, channel/tab retention, resize, refresh, failure guards; no hardware requests.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
