// No live endpoints: every request is intercepted, including restored-image requests.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({channel: 'msedge', headless: true});
  try {
    const context = await browser.newContext({viewport: {width: 1700, height: 1000}});
    const requests = [], errors = [];
    const scan = {id: 'scan-1', filename: 'pinned.txt', width: 10, height: 10,
      geometry: {x_center_um: 1, y_center_um: 2, x_range_um: 10, y_range_um: 5, angle_deg: 156},
      channels: [{label: 'Topography FWD', scale: 1, offset: 0}]};
    const settings = {points: 240, channels: ['GenLockin R'], a: 1000, b: 1200, velocity: 100, accel: 10};
    const definition = {format: 'delaylim-plan', version: 1, scan, settings,
      shapes: [{type: 'line', a: {u: .2, v: .3}, b: {u: .8, v: .7}, count: 3}], repeat: {mode: 'point', count: 2}};
    const result = {channels: settings.channels, settings, actual_points: 1, requested_points: 240,
      saved: {filename: 'point001_repeat001.txt'}, rows: [{delay_ps: 0, position_um: 1000,
        values: {'GenLockin R': 1}, valid: {'GenLockin R': true}}]};
    let offline = false, kind = 'plan', serverId = 'server-1';
    let delayPreSubmitStatus = false, releaseStaleStatus = null, staleResponses = 0;
    let plan = {id: 'plan-1', request_id: 'request-1', running: true, phase: 'acquiring',
      index: 2, total: 6, completed: 1, progress_percent: 16, remaining_s: 30,
      results: [{index: 1, point_index: 1, repeat_index: 1, acquisition: result}]};
    let single = {id: 'single-1', request_id: 'single-request', running: true, settings,
      channels: settings.channels, created_at: '2026-12-11T02:00:00', result: null};
    await context.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url());
      if (u.pathname === '/health') return route.fulfill({json: {ok: true}});
      if (u.pathname === '/state') return route.fulfill({json: {ok: true, state: {connected: true, port: 'MOCK',
        data: {pos: 1000, status: 133, ini_pos: 1000, fin_pos: 1200, vel: 100, acc: 10},
        status_bits: {servo_on: true, stopped: true, moving: false}, connection: {device_online: true}}}});
      if (u.pathname.startsWith('/spectrum/')) {
        requests.push({method: req.method(), path: u.pathname});
        if (offline) return route.abort();
        let data = {ok: true};
        const active = kind === 'plan' ? plan.running : kind === 'single' ? single.running : false;
        if (u.pathname === '/spectrum/status') data = {...data, spectrum: {connected: true}, acquisition: {
          server_id: serverId, recovery_job: kind ? {kind, id: kind === 'plan' ? plan.id : single.id} : null,
          acquiring: kind ? active : false, phase: active ? 'sweeping' : 'done', sample_count: 20, requested_points: 240,
          single_job: kind === 'single' ? {...single, result: undefined} : null,
          plan: kind === 'plan' ? {...plan, results: plan.results.filter(r => r.index > Number(u.searchParams.get('plan_after') || 0))} : {running: false}}};
        else if (u.pathname === '/spectrum/recovery') data = {...data, context: kind === 'plan'
          ? {scan, definition, channels: settings.channels, image_channel: 0, pixels_base64: Buffer.alloc(400).toString('base64')}
          : single};
        else if (u.pathname === '/spectrum/safety') data.safety = {allowed: !active, scanning: false, reason: 'Idle', xy_unconfirmed: false};
        else if (u.pathname === '/spectrum/save_context') {
          data.save_context = {next_filename: 'mock_spectrum0001.txt'};
          if (!kind) delayPreSubmitStatus = true;
        }
        else if (u.pathname === '/spectrum/validate_channels') data.validation = {valid: true,
          results: settings.channels.map(channel => ({channel, ok: true, value: 1}))};
        else if (u.pathname === '/spectrum/acquire') {
          kind = 'single'; single = {...single, id: 'lost-response', request_id: req.postDataJSON().request_id, running: true, result: null};
          await route.abort(); // Server accepted work, but caller lost its response.
          setTimeout(() => releaseStaleStatus?.(), 100);
          return;
        }
        else if (u.pathname === '/spectrum/stop_acquire') {
          if (kind === 'plan') plan = {...plan, running: false, phase: 'stopped'};
          else single = {...single, running: false, result: {...result, stopped: true}};
        } else throw new Error(`Unexpected hardware/API call: ${req.method()} ${u.pathname}`);
        if (u.pathname === '/spectrum/status' && delayPreSubmitStatus && !kind) {
          delayPreSubmitStatus = false; staleResponses++;
          await new Promise(resolve => {releaseStaleStatus = resolve;});
        }
        return route.fulfill({contentType: 'application/json', body: JSON.stringify(data)});
      }
      const name = path.basename(u.pathname);
      if (!['index.html', 'style.css', 'script.js', 'spectrum_addon.js', 'plan_geometry.js', 'spatial_plan.js', 'line_image_preview.js'].includes(name)) return route.abort();
      let body = fs.readFileSync(path.join(root, name));
      return route.fulfill({contentType: name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'application/javascript', body});
    });
    async function open() {
      const p = await context.newPage();
      p.on('pageerror', e => errors.push(e.message));
      await p.goto('http://reconnect.test/index.html');
      return p;
    }
    async function assertPlan(p) {
      await p.waitForFunction(() => document.getElementById('planSummary').textContent.includes('3 positions'));
      await p.waitForFunction(() => document.getElementById('spectrumCurveList').textContent.includes('Point 001'));
      assert.equal(await p.locator('#spectrumAcquireButton').isDisabled(), true);
      assert.equal(await p.locator('#spectrumStopButton').isDisabled(), false);
      assert.equal(await p.locator('#spectrumConnectButton').isDisabled(), true);
      assert.equal(await p.locator('#connectButton').isDisabled(), true);
      assert.equal(await p.locator('#disconnectButton').isDisabled(), true);
      assert.equal(await p.locator('#goToAButton').isDisabled(), true);
      assert.equal(await p.locator('#planTools').evaluate(el => el.disabled), true);
      assert.equal(await p.locator('#lineImageChannel').isDisabled(), true);
      assert.equal(await p.locator('#planRepeatCount').inputValue(), '2');
      assert.equal(await p.locator('#lineScanFile').innerText(), 'pinned.txt');
      assert.match(await p.locator('#lineImageStatus').innerText(), /Restored/);
    }
    let p = await open(); await assertPlan(p);
    await p.reload(); await assertPlan(p);
    await p.close(); p = await open(); await assertPlan(p);
    const second = await open(); await assertPlan(second); await second.close();
    assert.equal(requests.filter(r => r.method === 'POST').length, 0);
    offline = true;
    await p.waitForFunction(() => document.getElementById('spectrumRunMeta').textContent.includes('Connection interrupted'));
    assert.equal(await p.locator('#spectrumAcquireButton').isDisabled(), true);
    offline = false;
    plan = {...plan, index: 3, completed: 2, results: [...plan.results, {index: 2, point_index: 1, repeat_index: 2, acquisition: result}]};
    await p.waitForFunction(() => document.getElementById('spectrumRunMeta').textContent.includes('2/6 saved'));
    assert.match(await p.locator('#spectrumCurveList').innerText(), /R2/);
    assert.equal(requests.filter(r => r.method === 'POST').length, 0);
    plan = {...plan, running: false, phase: 'done', completed: 6};
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent === 'Plan done');
    await p.waitForFunction(() => document.getElementById('spectrumStopButton').disabled);
    await p.reload();
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent === 'Plan done');
    assert.match(await p.locator('#spectrumCurveList').innerText(), /R2/);
    // A running single spectrum also survives reload and gets its final raw result.
    kind = 'single'; await p.reload();
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent.includes('reconnected'));
    assert.equal(await p.locator('#spectrumStopButton').isDisabled(), false);
    single = {...single, running: false, result};
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent === 'Saved');
    assert.match(await p.locator('#spectrumCurveList').innerText(), /Recovered spectrum/);
    // Stop is the only user-issued POST during restored work.
    single = {...single, id: 'single-2', running: true, result: null}; await p.reload();
    await p.waitForFunction(() => !document.getElementById('spectrumStopButton').disabled);
    await p.locator('#spectrumStopButton').click();
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent === 'Stopped');
    assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.path), ['/spectrum/stop_acquire']);
    // Missing server on initial load retries safely, with no hardware reconnection.
    offline = true; await p.reload();
    await p.waitForFunction(() => document.getElementById('spectrumSafetyStatus').textContent.includes('Blocked'));
    single = {...single, id: 'single-3', running: true, result: null}; offline = false;
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent.includes('reconnected'));
    serverId = 'server-2'; kind = null;
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent === 'Measurement changed');
    assert.equal(await p.locator('#spectrumAcquireButton').isDisabled(), true);
    await p.locator('#spectrumCheckSafety').click();
    await p.waitForFunction(() => !document.getElementById('spectrumAcquireButton').disabled);
    await p.locator('#spectrumAcquireButton').click();
    try {
      await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent.includes('reconnected'), null, {timeout: 8000});
    } catch (error) {
      console.error(await p.locator('#spectrumRunTitle').innerText(), await p.locator('#spectrumRunMeta').innerText(), requests.slice(-12), errors);
      throw error;
    }
    assert.equal(requests.filter(r => r.path === '/spectrum/stop_acquire').length, 1);
    assert.equal(requests.filter(r => r.path === '/spectrum/acquire').length, 1);
    assert.equal(staleResponses, 1);
    single = {...single, running: false, result};
    await p.waitForFunction(() => document.getElementById('spectrumRunTitle').textContent === 'Saved');
    assert.deepEqual(errors, []);
    assert.ok(!requests.some(r => ['/spectrum/connect', '/spectrum/line_scan', '/spectrum/xy_verify', '/spectrum/plan_acquire'].includes(r.path)));
    await context.close();
    console.log('PASS: reload, closed/new tabs, Plan/image/repeats/results, single results, offline retries, explicit Stop, server replacement. No hardware accessed.');
  } finally { await browser.close(); }
})().catch(e => {console.error(e); process.exitCode = 1;});
