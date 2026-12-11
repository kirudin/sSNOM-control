// Fully mocked integration of shared sidebars, central tabs, safety and acquisition sets.
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
(async () => {
  const browser = await chromium.launch({channel:'msedge',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1700,height:1000}});
    let scanning = true, acquireCount = 0, xyMoves = 0;
    let xyUnconfirmed = true, verifyFails = false, verifyCalls = 0, backendBusy = false;
    const openedFolders = [];
    let planStatus = null, planStopped = false, planCalls = 0, rejectPlan = false;
    let supportsRepeat = true;
    const errors = [], requests = [];
    const dialogs = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    page.on('pageerror', e => errors.push(e.message));
    const channels = ['GenLockin R','LIA3 R','GenLockin Theta'];
    const scan = {id:'fixture',filename:'test.txt',width:100,height:100,geometry:{x_center_um:0,y_center_um:0,x_range_um:10,y_range_um:10,angle_deg:156},channels:[{label:'Topography FWD',scale:1,offset:0}]};
    await page.route('**/*', async route => {
      const req=route.request(), u=new URL(req.url());
      if(u.pathname.startsWith('/spectrum/')) {
        requests.push(u.pathname);
        let data={ok:true};
        if(u.pathname==='/spectrum/connect') data.spectrum={connected:true};
        else if(u.pathname==='/spectrum/open_data_folder') {
          openedFolders.push(req.postDataJSON().scope);
          data.folder={path:'C:/mock/data'};
        }
        else if(u.pathname==='/spectrum/safety') data.safety={allowed:scanning===false&&!xyUnconfirmed&&!backendBusy,scanning,xy_unconfirmed:xyUnconfirmed,xy_running:backendBusy,acquiring:false,stop_unconfirmed:false,reason:scanning?'VistaScan is scanning.':xyUnconfirmed?'XY completion is unconfirmed.':'VistaScan is idle.'};
        else if(u.pathname==='/spectrum/save_context') data.save_context={next_filename:'sample_delaylim_spectrum0001.txt'};
        else if(u.pathname==='/spectrum/status') {data.spectrum={connected:true}; data.acquisition={acquiring:false,phase:'done',plan:planStatus,plan_capabilities:supportsRepeat?{repeat:true}:undefined,sampling_estimate:{channels,cycle_s:.1,sample_count:100}};}
        else if(u.pathname==='/spectrum/stop_acquire') {planStopped=true; data.spectrum={stop_requested:true};}
        else if(u.pathname==='/spectrum/plan_acquire') {
          if (rejectPlan) return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({ok:false,error:'Unknown route'})});
          const body=req.postDataJSON();
          assert.equal(body.confirm,true); assert.equal(body.scan_id,scan.id); assert.equal(scanning,false);
          assert.deepEqual(body.repeat,{mode:'plan',count:2});
          planCalls++; planStopped=false;
          planStatus={id:`test-plan-${planCalls}`,request_id:body.request_id,running:true,phase:'moving',index:1,total:body.point_count*body.repeat.count,completed:0,message:'Moving',results:[],remaining_s:12,progress_percent:0};
          await new Promise(resolve=>setTimeout(resolve,700));
          const acquisition={channels,settings:body.settings,saved:{filename:`test_spectrum${planCalls}.txt`},rows:[{delay_ps:0,values:Object.fromEntries(channels.map(c=>[c,1])),valid:Object.fromEntries(channels.map(c=>[c,true]))}]};
          planStatus={...planStatus,running:false,phase:planStopped?'stopped':'done',completed:planStopped?0:2,message:planStopped?'Stopped':'All planned spectra saved.',
            elapsed_s:12,remaining_s:planStopped?null:0,progress_percent:planStopped?0:100,
            results:planStopped?[]:[{index:1,point_index:1,repeat_index:1,acquisition},{index:2,point_index:1,repeat_index:2,acquisition}]};
          data.plan=planStatus;
        }
        else if(u.pathname==='/spectrum/validate_channels') data.validation={valid:true,results:channels.map(channel=>({channel,ok:true,value:1}))};
        else if(u.pathname==='/spectrum/line_scan') {
          if(u.searchParams.has('channel')) data.pixels_base64=Buffer.alloc(100*100*4).toString('base64'); else data.scan=scan;
        } else if(u.pathname==='/spectrum/plan_preflight') data.preflight={point_count:1,can_execute:false,reasons:['Single selected-point commissioning.']};
        else if(u.pathname==='/spectrum/xy_position') data.xy={scan_id:scan.id,position:{x_um:0,y_um:0}};
        else if(u.pathname==='/spectrum/xy_prepare') {
          const body=req.postDataJSON(); assert.equal(body.position_index,0); assert.equal(body.scan_id,scan.id);
          if (scanning) return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({ok:false,error:'VistaScan is scanning.'})});
          data.xy={token:'test-token',target:{x_um:0,y_um:0},current:{x_um:0,y_um:0},distance_um:0};
        } else if(u.pathname==='/spectrum/xy_move') {
          assert.deepEqual(req.postDataJSON(),{token:'test-token',confirm:true}); xyMoves++;
          data.xy={position:{x_um:0,y_um:0},phase:'done',message:'XY target readback confirmed.'};
        } else if(u.pathname==='/spectrum/xy_verify') {
          assert.deepEqual(req.postDataJSON(),{confirm:true});
          assert.equal(scanning,false); assert.equal(backendBusy,false);
          verifyCalls++;
          if(verifyFails) return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({ok:false,error:'Scanner position is still changing.'})});
          xyUnconfirmed=false;
          data.xy={position:{x_um:0,y_um:0},phase:'verified',message:'Stable XY verified.'};
        }
        else if(u.pathname==='/spectrum/acquire') {
          assert.equal(scanning,false); acquireCount++;
          const payload=req.postDataJSON();
          data.acquisition={channels,settings:payload.settings,requested_points:10,sample_count:10,saved:{filename:`sample_delaylim_spectrum000${acquireCount}.txt`},rows:Array.from({length:10},(_,i)=>({delay_ps:i,position_um:1000+i,values:{'GenLockin R':i,'LIA3 R':i,'GenLockin Theta':i*10},valid:Object.fromEntries(channels.map(c=>[c,true]))}))};
        } else throw new Error(`Unexpected API ${u.pathname}`);
        return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
      }
      const name=path.basename(u.pathname);
      if(!['index.html','style.css','spectrum_addon.js','plan_geometry.js','spatial_plan.js','line_image_preview.js'].includes(name)) return route.abort();
      let body=fs.readFileSync(path.join(root,name));
      if(name==='index.html') body=body.toString().replace(/<script src="\.\/script\.js"><\/script>/,'');
      return route.fulfill({contentType:name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'application/javascript',body});
    });
    await page.goto('http://workspace.test/index.html');
    await page.evaluate(() => {
      const addon=document.getElementById('spectrumAddon'); document.body.append(addon);
      [...document.body.children].forEach(el=>{if(el!==addon)el.style.display='none';});
      addon.style.minHeight='0';
    });
    await page.locator('#spectrumChannelInput').fill(channels.join('\n'));
    await page.locator('#spectrumPointsInput').fill('10');
    await page.waitForFunction(()=>!document.getElementById('spectrumCheckSafety').disabled);
    await page.locator('#spectrumConnectButton').click();
    await page.waitForFunction(()=>document.getElementById('spectrumSafetyStatus').textContent.includes('Blocked'));
    await page.waitForFunction(()=>document.getElementById('spectrumCheckSafety').dataset.state==='blocked');
    await page.waitForFunction(()=>document.getElementById('spectrumAcquireButton').title.includes('VistaScan is scanning'));
    await page.waitForFunction(()=>document.getElementById('spectrumMaxPoints').textContent.includes('100.0 ms/sample'));
    const maxEstimate=()=>page.locator('#spectrumMaxPoints').innerText();
    const initialMax=Number((await maxEstimate()).match(/~(\d+)/)[1]);
    const velocity=page.locator('#velocityInput');
    const previousVelocity=await velocity.inputValue();
    await velocity.evaluate((el,value)=>{el.value=value;el.dispatchEvent(new Event('input'));},String(Number(previousVelocity)*2));
    await page.waitForFunction(n=>Number(document.getElementById('spectrumMaxPoints').textContent.match(/~(\d+)/)[1])<n,initialMax);
    assert.equal(await page.locator('#spectrumPointsInput').inputValue(),'10');
    await velocity.evaluate((el,value)=>{el.value=value;el.dispatchEvent(new Event('input'));},previousVelocity);
    await page.locator('#spectrumPointsInput').fill('240');
    await page.waitForFunction(()=>document.getElementById('spectrumMaxPoints').dataset.over==='true');
    assert.equal(await page.locator('#spectrumPointsInput').inputValue(),'240');
    await page.locator('#spectrumChannelInput').fill('Different channel');
    await page.waitForFunction(()=>document.getElementById('spectrumMaxPoints').textContent.includes('measure these channels first'));
    await page.locator('#spectrumChannelInput').fill(channels.join('\n'));
    await page.locator('#spectrumPointsInput').fill('10');
    assert.equal(await page.locator('#spectrumAcquireButton').isDisabled(),true);
    assert.match(await page.locator('#spectrumAcquireButton').getAttribute('title'), /VistaScan is scanning/);
    assert.equal(await page.locator('#spectrumCheckSafety').getAttribute('data-state'),'blocked');
    assert.match(await page.locator('#spectrumMapReadyLed').getAttribute('class'),/offline/);
    assert.equal(acquireCount,0);
    assert.equal(await page.locator('.spectrum-side #spectrumOpenFolder').count(),0);
    assert.equal(await page.locator('#spectrumAddon > .section-title #spectrumOpenFolder').count(),1);
    const folderBounds=await page.locator('#spectrumOpenFolder').boundingBox();
    const tabsBounds=await page.locator('.spectrum-tabs').boundingBox();
    assert.ok(folderBounds.x+folderBounds.width<tabsBounds.x);
    assert.ok(Math.abs(folderBounds.y+folderBounds.height/2-tabsBounds.y-tabsBounds.height/2)<2);
    const sideBefore=await page.locator('.spectrum-side').boundingBox();
    await page.locator('#spectrumOpenFolder').click();
    await page.waitForFunction(()=>document.getElementById('spectrumFolderStatus').textContent==='Data folder opened.');
    assert.deepEqual(openedFolders,['current']);
    const compareBefore=await page.locator('.spectrum-compare').boundingBox();
    await page.locator('#lineSpectrumTab').click();
    await page.waitForFunction(()=>!document.getElementById('planTools').disabled);
    assert.equal(await page.locator('#pointSpectrumPanel').isVisible(),false);
    assert.equal(await page.locator('.spectrum-side').isVisible(),true);
    assert.equal(await page.locator('.spectrum-compare').isVisible(),true);
    const sideAfter=await page.locator('.spectrum-side').boundingBox();
    const compareAfter=await page.locator('.spectrum-compare').boundingBox();
    for(const k of ['x','y','width']) { assert.equal(sideBefore[k],sideAfter[k]); assert.equal(compareBefore[k],compareAfter[k]); }
    const overlay=await page.locator('#planOverlay').boundingBox();
    await page.mouse.click(overlay.x+overlay.width/2,overlay.y+overlay.height/2);
    assert.equal(await page.locator('#planCheck, #planReadPosition, #planVerifyXY, #planMove').count(),0);
    assert.equal(await page.locator('#spectrumAcquireButton').isDisabled(),true);
    assert.equal(acquireCount,0);
    assert.equal(xyMoves,0);
    assert.ok(!requests.some(p=>['/spectrum/plan_preflight','/spectrum/xy_prepare','/spectrum/xy_move','/spectrum/xy_position','/spectrum/xy_verify'].includes(p)));
    const planBeforeTip = await page.evaluate(()=>window.DELAYLIM_GET_PLAN());
    const refreshBox=await page.locator('#lineRefreshScan').boundingBox();
    const tipBox=await page.locator('#planShowTip').boundingBox();
    assert.equal(refreshBox.y,tipBox.y);
    await page.locator('#planShowTip').click();
    await page.waitForFunction(()=>document.getElementById('planXYStatus').textContent.includes('Tip X 0.000'));
    assert.deepEqual(await page.evaluate(()=>window.DELAYLIM_GET_PLAN()),planBeforeTip);
    assert.equal(requests.filter(p=>p==='/spectrum/xy_position').length,1);
    assert.equal(xyMoves,0); assert.equal(verifyCalls,0); assert.equal(xyUnconfirmed,true);
    // Switching the view must not discard its plan.
    await page.locator('#pointSpectrumTab').click();
    // Automatic startup/connect checks never clear a motion latch.
    assert.equal(verifyCalls,0);
    for (const status of [true,null,false]) {
      scanning=status; backendBusy=status===false;
      await page.locator('#spectrumCheckSafety').click();
      await page.waitForFunction(()=>!document.getElementById('spectrumCheckSafety').disabled);
      assert.equal(verifyCalls,0); assert.equal(xyUnconfirmed,true);
      assert.equal(await page.locator('#spectrumAcquireButton').isDisabled(),true);
    }
    backendBusy=false; verifyFails=true;
    await page.locator('#spectrumCheckSafety').click();
    await page.waitForFunction(()=>document.getElementById('spectrumSafetyStatus').textContent.includes('still changing'));
    assert.equal(verifyCalls,1); assert.equal(xyUnconfirmed,true);
    assert.equal(await page.locator('#spectrumAcquireButton').isDisabled(),true);
    verifyFails=false;
    await page.locator('#spectrumCheckSafety').click();
    await page.waitForFunction(()=>!document.getElementById('spectrumAcquireButton').disabled);
    assert.equal(verifyCalls,2); assert.equal(xyUnconfirmed,false);
    assert.equal(acquireCount,0); assert.equal(planCalls,0); assert.equal(xyMoves,0);
    assert.match(await page.locator('#spectrumSafetyStatus').innerText(),/lock released/);
    for(let i=1;i<=2;i++) {
      await page.locator('#spectrumAcquireButton').click();
      await page.waitForFunction(n=>document.querySelectorAll('.spectrum-run-item').length===n,i);
      await page.waitForFunction(()=>!document.getElementById('spectrumAcquireButton').disabled);
    }
    assert.equal(acquireCount,2);
    assert.equal(await page.locator('.spectrum-path').count(),6);
    await page.locator('#spectrumOffsetToggle').check(); await page.waitForTimeout(60);
    const paths=await page.locator('.spectrum-path.amp').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('d')));
    assert.equal(paths[0],paths[1]); assert.equal(paths[2],paths[3]); assert.notEqual(paths[0],paths[2]);
    await page.locator('[data-run-toggle]').first().click();
    assert.equal(await page.locator('.spectrum-path').count(),3);
    await page.locator('[data-run-toggle]').first().click();
    assert.equal(await page.locator('.spectrum-path').count(),6);
    if(process.env.WORKSPACE_SCREENSHOT) await page.locator('#spectrumAddon').screenshot({path:process.env.WORKSPACE_SCREENSHOT});
    await page.locator('#lineSpectrumTab').click();
    assert.match(await page.locator('#planSummary').innerText(),/^1 positions/);
    assert.equal(await page.locator('#spectrumAcquireButton').isEnabled(),true);
    assert.equal(await page.locator('#spectrumCheckSafety').getAttribute('data-state'),'ready');
    assert.match(await page.locator('#spectrumMapReadyLed').getAttribute('class'),/connected/);
    await page.locator('#planRepeatCount').fill('0');
    assert.equal(await page.locator('#spectrumAcquireButton').isDisabled(),true);
    await page.locator('#planRepeatCount').fill('2');
    await page.selectOption('#planRepeatMode','plan');
    assert.match(await page.locator('#planEstimate').innerText(),/2 spectra/);
    await page.locator('#spectrumAcquireButton').click();
    await page.waitForFunction(()=>document.getElementById('spectrumStopButton').disabled===false);
    assert.equal(await page.locator('#planTools').evaluate(el=>el.disabled),true);
    assert.equal(await page.locator('#planShowTip').isDisabled(),true);
    assert.equal(await page.locator('[data-plan-tool="point"]').isDisabled(),true);
    await page.waitForFunction(()=>document.getElementById('spectrumRunTitle').textContent==='Plan done');
    await page.waitForFunction(()=>!document.getElementById('spectrumAcquireButton').disabled);
    assert.equal(planCalls,1); assert.equal(acquireCount,2);
    assert.match(await page.locator('#spectrumCurveList').innerText(),/Point 001/);
    assert.match(await page.locator('#spectrumCurveList').innerText(),/R2/);
    assert.match(await page.locator('#planEstimate').innerText(),/2\/2 saved.*100%/);
    assert.equal(await page.locator('#planProgress').evaluate(el=>el.value/el.max),1);
    await page.locator('#spectrumOpenFolder').click();
    await page.waitForFunction(()=>!document.getElementById('spectrumOpenFolder').disabled);
    assert.deepEqual(openedFolders,['current','current']);
    await page.locator('#spectrumAcquireButton').click();
    await page.waitForFunction(()=>!document.getElementById('spectrumStopButton').disabled);
    await page.locator('#spectrumStopButton').click();
    await page.waitForFunction(()=>document.getElementById('spectrumRunTitle').textContent==='Plan stopped');
    await page.waitForFunction(()=>!document.getElementById('spectrumAcquireButton').disabled);
    assert.equal(planCalls,2); assert.equal(planStopped,true);
    supportsRepeat=false;
    await page.locator('#spectrumAcquireButton').click();
    await page.waitForFunction(()=>document.getElementById('spectrumRunTitle').textContent==='Server update required');
    await page.waitForFunction(()=>!document.getElementById('spectrumAcquireButton').disabled);
    assert.equal(planCalls,2);
    supportsRepeat=true;
    rejectPlan=true;
    const stopsBefore=requests.filter(p=>p==='/spectrum/stop_acquire').length;
    await page.locator('#spectrumAcquireButton').click();
    await page.waitForFunction(()=>document.getElementById('spectrumRunTitle').textContent==='Plan rejected');
    await page.waitForFunction(()=>!document.getElementById('spectrumAcquireButton').disabled);
    assert.match(await page.locator('#spectrumRunMeta').innerText(),/Restart the API/);
    assert.equal(requests.filter(p=>p==='/spectrum/stop_acquire').length,stopsBefore);
    if(process.env.WORKSPACE_SCREENSHOT) await page.locator('#spectrumAddon').screenshot({path:process.env.WORKSPACE_SCREENSHOT.replace('.png','-map.png')});
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('xy-operation-state',{detail:{busy:true}})));
    assert.equal(await page.locator('[data-plan-tool="point"]').isDisabled(),true);
    assert.deepEqual(errors,[]);
    assert.deepEqual(dialogs,[]);
    assert.ok(!requests.some(p=>p==='/move'||p==='/home'||p==='/step'));
    console.log('PASS: central tabs, no standalone XY move controls, scan blocking, plan acquisition/stop/lock, API rejection, per-set plotting. No hardware accessed.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
