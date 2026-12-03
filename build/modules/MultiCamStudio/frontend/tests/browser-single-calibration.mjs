// Run in the browser-test image, with DIST pointing to a production GUI build.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

let state = { running: false, topic: null, captureStartsAt: null, sessionDirectory: null,
  stages: { capture: 'pending', calibrate: 'pending', validate: 'pending' }, result: null, heatmaps: null, logs: [] };
let multi = { ...state, stages: { ...state.stages } };
let rejectRun = false;
let allOnline = false;
const commands = [];
const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
const result = { CAMERAS: [{ SerialNumber: '101', ID: 0, Intrinsic: [100, 0, 80, 0, 100, 60, 0, 0, 1], distortion_model: 'equidistant', Distortion: [0, 0, 0, 0] }] };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  if (path === '/api/cameras') return json(res, { cameras: ['101', '202'].map((id, index) => ({
    id, name: id, topic: `/camera_${id}/image_raw`, online: index === 0 || allOnline, ready: true, width: 640, height: 480,
    input_fps: index === 0 ? 20 : 0, stream_fps: 0, publisher_count: index === 0 ? 1 : 0, error: '', image_error: '',
  })) });
  if (path === '/local-api/camera-stream/status') return json(res, { streaming: true, busy: false, serviceAvailable: true, service: '/camera/start_stop', logs: [] });
  if (path === '/local-api/recorder/status') return json(res, { recording: false, logs: [] });
  if (path === '/local-api/recorder/config') return json(res, {
    cameras: [{ serial: '101', topic: '/camera_101/image_raw', online: true }, { serial: '202', topic: '/camera_202/image_raw', online: false }],
    topics: ['/camera_101/image_raw', '/camera_202/image_raw', '/external/rgb', '/imu'].map((name) => ({
      name, types: [name === '/imu' ? 'sensor_msgs/msg/Imu' : 'sensor_msgs/msg/Image'], camera: name.startsWith('/camera'), available: true,
    })), topicsError: '',
  });
  if (path === '/local-api/calibration/status') return json(res, { ...multi, serverTime: Date.now() });
  if (path === '/local-api/calibration/latest-json') return json(res, {}, 404);
  if (['/local-api/calibration/live','/local-api/single-camera-calibration/live','/local-api/hand-eye-calibration/live','/local-api/stereo-camera-calibration/live'].includes(path)) {
    const single = path !== '/local-api/calibration/live';
    const current = single ? state : multi;
    return json(res, { session: current.sessionDirectory, cameras: (single ? url.searchParams.getAll('topic').map((_,index)=>String(101+index)) : ['101','102','103','104','105','106'])
      .map((serial,index) => ({ serial, topic: single ? url.searchParams.getAll('topic')[index] : '/camera_' + serial + '/image_raw', online: true,
        imageUrl: '/live-image.png', coverage: {width:640,height:480,frames:2,detectedFrames:2,grid_coverage_pct:20,border_coverage_pct:10,gridCounts:[[1,0],[0,2]]} })) });
  }
  if (path === '/live-image.png') { res.writeHead(200, {'Content-Type':'image/png'}); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/wAAAABJRU5ErkJggg==', 'base64')); }
  if (path === '/local-api/single-camera-calibration/status') return json(res, { ...state, serverTime: Date.now(),
    logs: state.logs.filter((line) => line.id > Number(url.searchParams.get('after') ?? 0)) });
  if (path === '/local-api/single-camera-calibration/latest-json') return json(res, result, state.result?.success ? 200 : 404);
  if (path === '/local-api/single-camera-calibration/run') {
    let body = ''; for await (const chunk of req) body += chunk;
    const values = JSON.parse(body); commands.push(values);
    if (rejectRun) return json(res, { error: 'Fixture: image capture failed' }, 400);
    state = { ...state, running: true, topic: values.topic, distortionModel: values.distortionModel, result: null,
      captureStartsAt: values.delaySeconds ? Date.now() + values.delaySeconds * 1000 : null,
      sessionDirectory: '/data/single-camera-calibration/session' };
    return json(res, { running: true }, 202);
  }
  if (path === '/local-api/single-camera-calibration/cancel') {
    state = { ...state, running: false, captureStartsAt: null, result: { success: false, error: 'Calibration cancelled', resultAvailable: false },
      logs: [{ id: 1, stream: 'stderr', message: 'Calibration cancelled' }] };
    return json(res, { running: false });
  }
  if (path.startsWith('/local-api/single-camera-calibration/heatmaps/')) {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#962a45"/></svg>');
  }
  if (path.endsWith('/guide')) { res.writeHead(204); return res.end(); }
  try {
    const file = path === '/' ? 'index.html' : path.slice(1);
    const data = await readFile(join(process.env.DIST, file));
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' })[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'chrome', args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ viewport: { width: 1536, height: 1100 }, permissions: ['clipboard-read', 'clipboard-write'] });
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base + '/?tab=single-camera-calibration');
  await page.getByRole('heading', { name: 'Single Camera Calibration', exact: true }).waitFor();
  const topic = page.getByLabel('Camera image topic', { exact: true });
  const model = page.getByLabel('Distortion model', { exact: true });
  const delay = page.getByLabel('Capture delay (seconds)', { exact: true });
  const run = page.getByRole('button', { name: 'Record and Calibrate', exact: true });
  await page.waitForFunction(() => document.querySelectorAll('select[aria-label="Camera image topic"] option').length === 4);
  assert.equal(await topic.locator('option').filter({ hasText: '/imu' }).count(), 0);
  await page.waitForFunction(() => !document.querySelector('.calibration-start-button').disabled);
  assert.equal(await run.isEnabled(), true, 'Other configured cameras may be offline');
  await topic.selectOption('/camera_202/image_raw');
  assert.equal(await run.isDisabled(), true);
  await topic.selectOption('/external/rgb');
  await delay.fill('-1');
  assert.equal(await run.isDisabled(), true);
  assert.equal(await model.locator('option').count(), 3);
  await model.selectOption('equidistant');
  await delay.fill('60');
  await run.click();
  await page.getByRole('timer').waitFor();
  assert.deepEqual(commands[0], { topic: '/external/rgb', delaySeconds: 60, distortionModel: 'equidistant' });
  assert.equal(await topic.isDisabled(), true);
  assert.equal(await delay.isDisabled(), true);
  assert.equal(await model.isDisabled(), true);
  await page.getByRole('button', { name: 'Cancel calibration', exact: true }).click();
  await run.waitFor();
  await page.locator('.log-panel').getByText('Calibration cancelled', { exact: true }).waitFor();
  await delay.fill('0');
  await run.click();
  state = { ...state, captureStartsAt: null, stages: { ...state.stages, capture: 'running' }, captureProgress: { frames: 2, target_frames: 30 } };
  await page.getByText('Captured 2 / 30 images.', { exact: true }).waitFor();
  const progress = page.getByRole('progressbar', {name:'Recording progress'});
  await progress.waitFor();
  assert.equal(await progress.getAttribute('value'), '2');
  assert.equal(await page.getByRole('timer').count(), 0);
  await page.getByRole('checkbox', {name:'Heatmap overlay'}).check();
  await page.locator('.live-coverage-overlay').waitFor();
  await page.getByRole('button', {name:'Heatmaps',exact:true}).click();
  await page.locator('.live-coverage-overlay').first().waitFor();
  assert.equal(await page.locator('.calibration-live-image img').count(),0);
  await page.getByRole('button', {name:'Live views',exact:true}).click();
  await page.getByRole('button', {name:'Enlarge all camera views'}).click();
  await page.getByRole('dialog', {name:'All camera views'}).waitFor();
  assert.equal(await page.locator('[role=dialog] .calibration-live-tile').count(), 1);
  const enlargedProgress = page.getByRole('dialog',{name:'All camera views'}).getByRole('progressbar',{name:'Recording progress'});
  assert.equal(await enlargedProgress.getAttribute('value'),'2');
  state = {...state,captureProgress:{frames:3,target_frames:30}};
  await page.waitForFunction(()=>document.querySelector('[role=dialog] progress')?.value===3);
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.getByRole('button', {name:'Guide',exact:true}).click();
  assert.match(await page.locator('.monitor-guide').getAttribute('src'), /single-camera-calibration\/guide/);
  assert.equal(await page.getByRole('heading', {name:'Calibration guide',exact:true}).count(), 0);
  await page.getByRole('button', {name:'Live views',exact:true}).click();
  state = { ...state, running: false, stages: { capture: 'success', calibrate: 'success', validate: 'pending' },
    heatmaps: { session: 'session', cameras: [{ serial: '101', url: '/local-api/single-camera-calibration/heatmaps/101',
      totalFrames: 30, detectedFrames: 28, corners: 100, coveragePercent: 45, borderCoveragePercent: 12 }] },
    result: { success: true, error: '', resultAvailable: true, report: { distortion_model: 'equidistant', rms_reprojection_error_px: 0.3,
      mean_reprojection_error_px: 0.25, max_reprojection_error_px: 0.5, points: 100,
      total_frames: 3, used_frames: 2, skipped_frames: 1, image_errors: [
        {frame:1,file:'cam101-0001.png',points:50,status:'evaluated',rms_reprojection_error_px:0.3,mean_reprojection_error_px:0.25,max_reprojection_error_px:0.5},
        {frame:2,file:'cam101-0002.png',points:50,status:'evaluated',rms_reprojection_error_px:0.3,mean_reprojection_error_px:0.25,max_reprojection_error_px:0.5},
        {frame:3,file:'cam101-0003.png',points:0,status:'skipped',reason:'Insufficient non-collinear ChArUco corners'},
      ] } },
    logs: [...state.logs, { id: 2, stream: 'stdout', message: 'Intrinsic calibration complete' }] };
  result.reprojection_error = state.result.report;
  await page.getByText('Single-camera calibration complete.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Enlarge corner coverage for camera 101', exact: true }).click();
  await page.getByRole('button', { name: 'Close corner coverage for camera 101', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button', { name: 'Close corner coverage for camera 101', exact: true }).count(), 0);
  await page.getByRole('button', { name: 'Copy calibration', exact: true }).click();
  await page.getByRole('button', { name: 'Copied', exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await page.evaluate(() => navigator.clipboard.readText())), result);
  await page.reload();
  await page.getByText('Single-camera calibration complete.', { exact: true }).waitFor();
  assert.equal(await delay.inputValue(), '0');
  assert.equal(await model.inputValue(), 'equidistant');
  await page.getByText('Per-image errors (3 images)', { exact: true }).click();
  const errorsTable = page.getByRole('region', { name: 'Per-image reprojection errors' });
  assert.equal(await errorsTable.getByRole('row').count(), 4);
  assert.match(await errorsTable.getByRole('row').last().innerText(), /Skipped: Insufficient/);
  assert.match(await page.locator('.reprojection-report').innerText(), /Evaluated 2 \/ 3 recorded images/);
  assert.match(await page.locator('.reprojection-report').innerText(), /RMS: 0.300 px/);
  assert.equal(await topic.inputValue(), '/external/rgb');
  await page.screenshot({ path: '/artifacts/single-calibration-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  await page.screenshot({ path: '/artifacts/single-calibration-light.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '/artifacts/single-calibration-mobile.png', fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'No horizontal overflow on mobile');
  rejectRun = true;
  await run.click();
  await page.getByRole('alert').getByText('Fixture: image capture failed', { exact: true }).waitFor();
  await page.locator('.log-panel').getByText('Fixture: image capture failed', { exact: true }).waitFor();
  await page.getByRole('button', {name:'Hand-Eye Calibration',exact:true}).click();
  await page.getByRole('heading', {name:'Hand-Eye Calibration',exact:true}).waitFor();
  const handTopic=page.getByLabel('Camera image topic',{exact:true});
  await page.waitForFunction(()=>document.querySelectorAll('select[aria-label="Camera image topic"] option').length===4);
  assert.equal(await handTopic.locator('option').filter({hasText:'/imu'}).count(),0);
  await handTopic.selectOption('/external/rgb');
  await page.waitForFunction(()=>document.querySelector('.calibration-live-tile > strong')?.textContent==='/external/rgb');
  assert.equal(await page.getByRole('button',{name:'Record and Calibrate',exact:true}).count(),0);
  await page.getByRole('button',{name:'Enlarge all camera views'}).click();
  await page.getByRole('dialog',{name:'All camera views'}).waitFor();
  assert.equal(await page.locator('[role=dialog] .calibration-live-tile').count(),1);
  await page.getByRole('dialog').getByLabel('Camera image topic',{exact:true}).selectOption('/camera_101/image_raw');
  await page.waitForFunction(()=>document.querySelector('[role=dialog] .calibration-live-tile > strong')?.textContent==='/camera_101/image_raw');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Stereo Camera Calibration',exact:true}).click();
  await page.getByRole('heading',{name:'Stereo Camera Calibration',exact:true}).waitFor();
  const left=page.getByLabel('Left camera image topic',{exact:true});
  const right=page.getByLabel('Right camera image topic',{exact:true});
  await page.waitForFunction(()=>document.querySelectorAll('.calibration-live-tile').length===2);
  assert.equal(await right.locator('option[value="/camera_101/image_raw"]').evaluate(option=>option.disabled),true);
  await right.selectOption('/external/rgb');
  await page.waitForFunction(()=>document.querySelectorAll('.calibration-live-tile > strong')[1]?.textContent==='/external/rgb');
  const bounds=await page.locator('.calibration-live-tile').evaluateAll(tiles=>tiles.map(tile=>tile.getBoundingClientRect().top));
  assert.equal(bounds[0],bounds[1]);
  await page.getByRole('button',{name:'Enlarge all camera views'}).click();
  assert.equal(await page.locator('[role=dialog] .calibration-live-tile').count(),2);
  await page.keyboard.press('Escape');
  await page.screenshot({path:'/artifacts/stereo-live-topics-mobile.png',fullPage:true});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Stereo previews fit mobile');
  await page.getByRole('button',{name:'Hand-Eye Calibration',exact:true}).click();
  assert.equal(await page.getByLabel('Camera image topic',{exact:true}).inputValue(),'/camera_101/image_raw');
  await page.getByRole('button',{name:'Stereo Camera Calibration',exact:true}).click();
  assert.equal(await page.getByLabel('Left camera image topic',{exact:true}).inputValue(),'/camera_101/image_raw');
  assert.equal(await page.getByLabel('Right camera image topic',{exact:true}).inputValue(),'/external/rgb');
  await page.getByRole('button', {name:'Robot-Camera Calibration',exact:true}).click();
  await page.getByRole('heading', {name:'Robot-Camera Calibration',exact:true}).waitFor();
  await page.getByRole('status').filter({hasText:'Under construction'}).waitFor();
  await page.setViewportSize({width:1536,height:1100});
  await page.getByRole('button', {name:'Multi Camera Calibration',exact:true}).click();
  await page.waitForFunction(() => document.querySelectorAll('.calibration-live-tile').length === 6);
  const positions = await page.locator('.calibration-live-tile').evaluateAll(tiles=>tiles.map(tile=>({x:tile.offsetLeft,y:tile.offsetTop})));
  assert.equal(positions[0].y,positions[2].y);
  assert.ok(positions[3].y>positions[0].y, 'Live grid has three columns');
  await page.getByRole('checkbox', {name:'Heatmap overlay'}).check();
  await page.waitForFunction(()=>document.querySelectorAll('.live-coverage-overlay').length===6);
  await page.getByRole('button', {name:'Switch to dark mode',exact:true}).click();
  await page.getByRole('button', {name:'Enlarge all camera views'}).click();
  assert.equal(await page.locator('[role=dialog] .calibration-live-tile').count(),6);
  assert.equal(await page.locator('[role=dialog] .live-coverage-overlay').count(),6);
  await page.screenshot({path:'/artifacts/multi-calibration-live-expanded.png',fullPage:true});
  await page.getByRole('button', {name:'Close all camera views'}).click();
  assert.ok(await page.getByRole('button', {name:'Enlarge all camera views'}).evaluate(button=>document.activeElement===button));
  multi = {...multi, running:true, stages:{...multi.stages,capture:'running'},captureProgress:{frames:4,target_frames:30}};
  await page.getByRole('progressbar', {name:'Recording progress'}).waitFor();
  assert.equal(await page.getByRole('progressbar', {name:'Recording progress'}).getAttribute('value'),'4');
  await page.getByRole('button',{name:'Enlarge all camera views'}).click();
  const enlargedHeader=page.getByRole('dialog').locator('header');
  await enlargedHeader.getByRole('progressbar',{name:'Recording progress'}).waitFor();
  assert.equal(await enlargedHeader.getByRole('progressbar',{name:'Recording progress'}).getAttribute('value'),'4');
  const titleBox=await enlargedHeader.locator('strong').boundingBox();
  const progressBox=await enlargedHeader.locator('.calibration-capture-progress').boundingBox();
  assert.ok(progressBox.x>=titleBox.x+titleBox.width,'Recording progress appears to the right of the title');
  await page.screenshot({path:'/artifacts/multi-calibration-expanded-progress.png',fullPage:true});
  await page.getByRole('button',{name:'Close all camera views'}).click();
  await page.screenshot({path:'/artifacts/multi-calibration-live.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'No horizontal overflow during recording');
  await page.screenshot({path:'/artifacts/multi-calibration-live-mobile.png',fullPage:true});
  allOnline = true;
  multi = {...multi, running:false, validationAvailable:true, validationUsesCandidate:true,
    result:{success:false,error:'No synchronized ROS image set received',resultAvailable:false}};
  await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(button=>button.textContent.includes('Quick validation'))?.disabled);
  assert.equal(await page.getByRole('button',{name:'Quick validation',exact:true}).isEnabled(),true);
  assert.equal(await page.getByRole('button',{name:'Copy calibration',exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'3D view',exact:true}).isDisabled(),true);
  await page.getByText('Retry the last solved calibration using a new synchronized image set.',{exact:true}).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: image topic filtering, offline selection, countdown, cancellation, progress, heatmap, copying, remembered settings, error console, desktop/mobile layouts');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
