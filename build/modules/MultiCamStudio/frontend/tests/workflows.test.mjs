import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startMccs } from '../server/server.mjs';
import { createWorkflows } from '../server/workflows.mjs';
import { createServer as createHttpServer } from 'node:http';
import { timestampName } from '../server/timestamps.mjs';
import { createCalibrationTf } from '../server/calibration-tf.mjs';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

test('TF publisher reports startup errors, serializes restarts and stays stopped after close', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'mccs-tf-process-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, 'publisher.mjs');
  const publisher = createCalibrationTf({ publishCalibrationTf: true, python: process.execPath,
    calibrationTfScript: script, config: join(root, 'settings.json') }, () => {});
  context.after(() => publisher.close());
  await writeFile(script, `console.log(JSON.stringify({event:'error',error:'Invalid rigid camera pose'}));process.exit(1);`);
  await publisher.update('bad.json');
  assert.equal(publisher.status.running, false);
  assert.match(publisher.status.error, /Invalid rigid camera pose/);
  await writeFile(script, `console.log(JSON.stringify({event:'ready',transforms:1,parent:'camera_101_optical_frame'}));
    process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`);
  await Promise.all([publisher.update('one.json'), publisher.update('two.json')]);
  assert.equal(publisher.status.running, true);
  assert.equal(publisher.status.calibration, 'two.json');
  const pid = publisher.status.pid;
  await publisher.close();
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await publisher.update('three.json');
  assert.equal(publisher.status.running, false);
  assert.equal(publisher.status.pid, null);
});

// Exercise the production HTTP workflow with process-boundary fixtures. Real
// image matching, bag storage and calibration mathematics have separate ROS tests.
test('recording lifecycle and calibration publication, failure, exclusivity, cancellation', { timeout: 30000 }, async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'mccs-workflows-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, 'data'); await mkdir(data);
  const configPath = join(root, 'settings.json');
  const config = { serial_numbers: ['101', '202'], main_cam_serial: '101', savedir: join(data, 'calibration'),
    calibration_capture_frames: 3, calibration_capture_interval_ms: 500,
    pattern_size_first: 11, pattern_size_second: 7, charuco_params_dict: 0,
    charuco_params_marker_border_pixel: 1, charuco_params_border_size: 1,
    charuco_params_square_size: 80, charuco_params_marker_to_square_ratio: 0.75 };
  await writeFile(configPath, JSON.stringify(config));
  await writeFile(join(root, 'index.html'), 'MCCS ROS2');
  const mock = async (name, code) => {
    const path = join(root, name + '.mjs');
    await writeFile(path, `#!${process.execPath}\n` + code, { mode: 0o755 });
    return path;
  };
  const calibrationTfScript = await mock('tf-publisher', `
    console.log(JSON.stringify({event:'ready',transforms:1,parent:'camera_101_optical_frame'}));
    process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`);
  const calibrationCameraInfoScript = await mock('camera-info-publisher', `
    console.log(JSON.stringify({event:'ready',cameras:2,topics:['/mccs/calibration/info/camera_101','/mccs/calibration/info/camera_202']}));
    process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},1000);`);
  const preview = await mock('preview', `import {createServer} from 'node:http';
    let online=2;
    const server=createServer((request,response)=>{
      if(request.url==='/api/fixture/offline')online=0;
      if(request.url==='/api/fixture/partial')online=1;
      if(request.url==='/api/fixture/online')online=2;
      response.setHeader('Content-Type','application/json');
      response.end(JSON.stringify(request.url==='/api/cameras'?{cameras:['101','202'].map((id,index)=>({id,online:index<online,publisher_count:1,width:160,height:120,input_fps:index<online?60:0}))}:{status:'ok'}));
    });
    server.listen(Number(process.env.STREAMER_PORT),'127.0.0.1');
    process.on('SIGTERM',()=>{server.closeAllConnections();server.close(()=>process.exit(0))});`);
  const recorder = await mock('bag-recorder', `import {mkdirSync,writeFileSync} from 'node:fs';
    const directory=process.argv[process.argv.indexOf('--output')+1];
    const topics=process.argv.slice(process.argv.indexOf('--topics')+1);
    mkdirSync(directory);writeFileSync(directory+'/data.mcap','bag data');
    console.log(JSON.stringify({event:'ready',capture_format:'rosbag2',topics,output_directory:directory}));
    process.on('SIGTERM',()=>{writeFileSync(directory+'/metadata.yaml','rosbag2_bagfile_information: {}');
      writeFileSync(directory+'/session.json',JSON.stringify({status:'complete',topics}));process.exit(0)});setInterval(()=>{},1000);`);
  const capture = await mock('capture', `import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
    const frame=process.argv[2]==='--frame',offset=frame?1:0;
    const config=JSON.parse(readFileSync(process.argv[2+offset]));
    const directory=process.argv[3+offset];
    writeFileSync(directory+'.started-at',String(Date.now()));
    if(config.__wait){process.on('SIGTERM',()=>process.exit(1));setInterval(()=>{},1000)}else{
    mkdirSync(directory);if(!frame)mkdirSync(directory+'/images');
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/wAAAABJRU5ErkJggg==','base64');
    for(const sn of config.serial_numbers)for(let i=1;i<=(frame?1:3);i++){
      if(config.__missingPng&&sn==='202'&&i===2)continue;
      const file=frame?'/cam'+sn+'.png':'/images/cam'+sn+'-'+String(i).padStart(4,'0')+'.png';
      writeFileSync(directory+file,config.__invalidPng?'not a PNG':png);
    }
    writeFileSync(directory+'/session.json',JSON.stringify({status:'complete',capture_format:'png',calibration_capture:!frame,frames:frame?1:3,width:160,height:120}));}`);
  const calibrator = await mock('calibrator', `import {writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
    if(!process.argv[2].endsWith('/images')||readdirSync(process.argv[2]).filter(name=>name.endsWith('.png')).length!==6)process.exit(2);
    if(!existsSync(process.argv[2]+'/../../heatmaps/summary.json'))process.exit(3);
    const config=JSON.parse(readFileSync(process.argv[3]));
    writeFileSync(config.savedir+'/Calibration160x120.json',JSON.stringify({main_cam_serial:config.main_cam_serial,CAMERAS:config.serial_numbers.map(sn=>({SerialNumber:sn,Intrinsic:[100,0,80,0,100,60,0,0,1],Distortion:[0,0,0,0,0],Extrinsic:config.__invalidSolve?[]:[1,0,0,config.__shift??0,0,1,0,0,0,0,1,0,0,0,0,1]}))}));`);
  const validator = await mock('validator', `import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
    const config=JSON.parse(readFileSync(process.argv[2]));mkdirSync(process.argv[3]);
    if(config.__duplicates){
      writeFileSync(process.argv[3]+'/duplicate_markers.jpg','duplicate marker preview');
      writeFileSync(process.argv[3]+'/duplicate_markers.json',JSON.stringify({cameras:[{serial:'101',marker_ids:[17]}]}));
      console.log(JSON.stringify({event:'error',error:'Calibration validation failed: Duplicate ArUco marker IDs detected (camera 101: IDs 17). Cover extra markers; see the validation preview.'}));
      process.exit(1);
    }
    writeFileSync(process.argv[3]+'/back_projeced3d.jpg','preview');
    const views=config.serial_numbers.map((serial,index)=>({serial,file:'view-'+index+'-hd.jpg',thumbnail_file:'view-'+index+'-thumbnail.jpg'}));
    for(const view of views){
      writeFileSync(process.argv[3]+'/'+view.file,'HD camera '+view.serial);
      writeFileSync(process.argv[3]+'/'+view.thumbnail_file,'thumbnail camera '+view.serial);
    }
    writeFileSync(process.argv[3]+'/validation.json',JSON.stringify({passed:!config.__reject,points:10,
      preview_views:views,mean_reprojection_error_px:config.__reject?20:0.2}));
    process.exit(config.__reject?1:0);`);
  const heatmapScript = await mock('heatmaps', `import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
    const session=process.argv[2],config=JSON.parse(readFileSync(session+'/settings.json'));
    mkdirSync(session+'/heatmaps');
    const cameras=config.serial_numbers.map(serial=>({serial,total_frames:3,detected_frames:2,
      corner_observations:20,grid_coverage_pct:40,border_coverage_pct:10}));
    for(const camera of cameras){camera.file='cam'+camera.serial+'.svg';
      writeFileSync(session+'/heatmaps/'+camera.file,'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#18201b"/></svg>')}
    writeFileSync(session+'/heatmaps/summary.json',JSON.stringify({cameras}));`);
  const socket = createServer(); await new Promise((done) => socket.listen(0, done));
  const streamerPort = socket.address().port; await new Promise((done) => socket.close(done));
  let clock = 0;
  let frozenClock = null;
  const app = await startMccs({ port: 0, streamerPort, executable: preview, config: configPath, dist: root,
    cameraServiceAvailability: async () => false,
    dataRoot: data, bagRecorder: recorder, captureExecutable: capture, calibratorExecutable: calibrator,
    now: () => frozenClock ?? new Date(1795794000000 + clock++ * 1000),
    topicDiscovery: async () => [{ name: '/imu', types: ['sensor_msgs/msg/Imu'] }],
    python: process.execPath, validator, heatmapScript, publishCalibrationTf: true, calibrationTfScript,
    publishCalibrationCameraInfo: true, calibrationCameraInfoScript });
  context.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const get = async (path) => (await fetch(base + path)).json();
  const post = async (path, values = {}) => fetch(base + path, { method: 'POST', body: JSON.stringify(values) });
  const finished = async () => {
    const deadline = Date.now() + 10000;
    while (true) {
      const state = await get('/local-api/calibration/status');
      if (!state.running) return state;
      assert.ok(Date.now() < deadline); await pause(50);
    }
  };
  // Publisher presence alone is insufficient: these actions require incoming images.
  const previewDeadline = Date.now() + 5000;
  while (!(await get('/healthz')).streaming) {
    assert.ok(Date.now() < previewDeadline, 'Preview fixture became ready');
    await pause(20);
  }
  await get('/api/fixture/offline');
  for (const action of ['run', 'validate']) {
    const response = await post(`/local-api/calibration/${action}`, { delaySeconds: 0 });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /offline ROS 2 topics/);
  }
  for (const action of ['start', 'stop']) {
    const response = await post(`/local-api/camera-stream/${action}`);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /service.*unavailable/);
  }
  const offlineFrame = await post('/local-api/recorder/frame');
  assert.equal(offlineFrame.status, 400);
  assert.match((await offlineFrame.json()).error, /Cannot record frame.*offline ROS 2 topics/);
  assert.equal((await get('/local-api/recorder/status')).frameCapturing, false);
  assert.equal((await get('/local-api/calibration/status')).running, false);
  await get('/api/fixture/partial');
  const partial = await post('/local-api/calibration/run', { delaySeconds: 0 });
  assert.equal(partial.status, 400);
  assert.match((await partial.json()).error, /camera_202/);
  const partialFrame = await post('/local-api/recorder/frame');
  assert.equal(partialFrame.status, 400);
  assert.match((await partialFrame.json()).error, /camera_202/);
  await get('/api/fixture/online');
  assert.equal((await post('/local-api/recorder/start', { name: '..' })).status, 400);
  const sources = await get('/local-api/recorder/config');
  assert.equal(sources.topics.filter(topic => topic.camera).length, 2);
  assert.ok(sources.topics.some(topic => topic.name === '/imu'));
  assert.equal((await post('/local-api/recorder/start', { topics: [] })).status, 400);
  const recording = await post('/local-api/recorder/start', { topics: ['/imu'] });
  assert.equal(recording.status, 200);
  assert.equal((await recording.json()).ready, true);
  assert.equal((await post('/local-api/recorder/start', { name: 'other' })).status, 400);
  assert.equal((await post('/local-api/calibration/run', { delaySeconds: 0 })).status, 400);
  const bagState = await get('/local-api/recorder/status');
  assert.deepEqual(bagState.session.topics, ['/imu']);
  assert.match(bagState.session.name, /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/);
  const frameResponse = await post('/local-api/recorder/frame');
  assert.equal(frameResponse.status, 200);
  const frame = await frameResponse.json();
  assert.match(frame.name, /^frame_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/);
  assert.ok((await readdir(frame.outputDirectory)).includes('cam101.png'));
  assert.ok((await get('/local-api/recorder/status')).recording);
  await post('/local-api/recorder/stop');
  assert.equal((await get('/local-api/recorder/status')).recording, false);
  assert.equal(JSON.parse(await readFile(join(bagState.session.outputDirectory, 'session.json'))).status, 'complete');
  frozenClock = new Date('2026-11-28T12:00:00Z');
  for (const prefix of ['', 'frame_']) {
    const existing = join(data, 'recordings', prefix + timestampName(frozenClock));
    await mkdir(existing);
    await writeFile(join(existing, 'keep.txt'), 'existing capture');
    const collision = await post('/local-api/recorder/' + (prefix ? 'frame' : 'start'));
    assert.equal(collision.status, 400);
    assert.match((await collision.json()).error, /next second/);
    assert.equal(await readFile(join(existing, 'keep.txt'), 'utf8'), 'existing capture');
  }
  frozenClock = null;
  assert.equal((await post('/local-api/recorder/start', { name: 'not-a-timestamp' })).status, 400);
  assert.equal((await post('/local-api/recorder/start', { name: 'bad', saveDirectory: root })).status, 400);
  for (const delaySeconds of [-1, 301, 0.5, '1']) {
    assert.equal((await post('/local-api/calibration/run', { delaySeconds })).status, 400);
  }
  for (const [key, values] of [['calibration_capture_frames', [2, 1.5, '3', 1000]],
    ['calibration_capture_interval_ms', [0, null, '500', 60001]]]) {
    for (const value of values) {
      await writeFile(configPath, JSON.stringify({ ...config, [key]: value }));
      const rejected = await post('/local-api/calibration/run', { delaySeconds: 0 });
      assert.equal(rejected.status, 400);
      assert.ok((await rejected.json()).error.includes(key));
      assert.equal((await get('/local-api/calibration/status')).running, false);
    }
  }
  await writeFile(configPath, JSON.stringify(config));
  let transformPid = null;
  let cameraInfoPid = null;
  for (let index = 0; index < 2; index++) {
    const requestedAt = Date.now();
    assert.equal((await post('/local-api/calibration/run', { delaySeconds: index === 0 ? 1 : 0 })).status, 202);
    if (index === 0) {
      const waiting = await get('/local-api/calibration/status');
      assert.equal(waiting.stages.capture, 'pending');
      assert.ok(waiting.captureStartsAt > waiting.serverTime);
      await pause(200);
      const prepared = await get('/local-api/calibration/status');
      if (prepared.sessionDirectory)
        assert.ok(!(await readdir(prepared.sessionDirectory)).includes('capture.started-at'), 'Capture must wait for the delay');
    }
    const state = await finished();
    if (index === 0) assert.ok(Number(await readFile(join(state.sessionDirectory, 'capture.started-at'), 'utf8')) >= requestedAt + 1000);
    assert.equal(state.captureStartsAt, null);
    assert.equal(state.result.success, true, JSON.stringify(state));
    assert.equal(state.transforms.enabled, true);
    assert.equal(state.transforms.running, true);
    assert.notEqual(state.transforms.pid, transformPid, 'A full calibration relaunches the TF node');
    transformPid = state.transforms.pid;
    assert.equal(state.cameraInfo.enabled, true);
    assert.equal(state.cameraInfo.running, true);
    assert.notEqual(state.cameraInfo.pid, cameraInfoPid, 'A full calibration relaunches the camera-info node');
    cameraInfoPid = state.cameraInfo.pid;
    assert.equal(state.result.resultAvailable, true);
    assert.deepEqual(state.result.report.preview_views.map((view) => view.serial), config.serial_numbers);
    for (const serial of config.serial_numbers) {
      const hd = await fetch(base + '/local-api/calibration/views/' + serial);
      assert.equal(hd.headers.get('content-type'), 'image/jpeg');
      assert.equal(await hd.text(), 'HD camera ' + serial);
      const thumbnail = await fetch(base + '/local-api/calibration/views/' + serial + '?size=thumbnail');
      assert.equal(await thumbnail.text(), 'thumbnail camera ' + serial);
      assert.equal((await fetch(base + '/local-api/calibration/views/' + serial, { method: 'HEAD' })).status, 200);
    }
    assert.equal((await fetch(base + '/local-api/calibration/views/unknown')).status, 404);
    assert.equal((await fetch(base + '/local-api/calibration/views/101?size=invalid')).status, 404);
    assert.deepEqual(Object.values(state.stages), ['success', 'success', 'success']);
    assert.deepEqual(state.heatmaps.cameras.map((camera) => camera.serial), config.serial_numbers);
    assert.equal(state.heatmaps.session, state.sessionDirectory.split('/').at(-1));
    assert.ok(!(await readdir(state.sessionDirectory)).includes('logs'));
    assert.equal(JSON.parse(await readFile(join(state.sessionDirectory, 'settings.json'))).savedir, state.sessionDirectory);
    const snapshot = JSON.parse(await readFile(join(state.sessionDirectory, 'settings.json')));
    assert.equal(snapshot.calibration_capture_frames, config.calibration_capture_frames);
    assert.equal(snapshot.calibration_capture_interval_ms, config.calibration_capture_interval_ms);
    const image = await fetch(base + state.heatmaps.cameras[0].url);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/svg+xml');
    assert.ok((await image.text()).includes('<svg'));
    assert.equal((await fetch(base + '/local-api/calibration/heatmaps/unknown')).status, 404);
    assert.equal((await fetch(base + '/local-api/calibration/heatmaps/101?session=old')).status, 404);
  }
  const fullHeatmaps = (await get('/local-api/calibration/status')).heatmaps;
  const publishedIndex = JSON.parse(await readFile(join(data, 'calibration/latest.json')));
  const publishedPath = publishedIndex.calibration;
  const published = await readFile(publishedPath, 'utf8');
  assert.equal(publishedPath, join((await get('/local-api/calibration/status')).sessionDirectory, 'Calibration160x120.json'));
  assert.ok(!(await readdir(data)).includes('logs'));
  assert.equal((await readdir(join(data, 'calibration'))).filter((name) => /^2026/.test(name)).length, 2);
  assert.equal((await fetch(base + '/local-api/calibration/result')).status, 200);
  assert.equal((await fetch(base + '/local-api/calibration/latest-json', { method: 'HEAD' })).status, 200);
  // A fresh container publishes the saved calibration without image acquisition.
  for (const [enabled, infoEnabled] of [[true, true], [false, true], [true, false], [false, false]]) {
    const restored = createWorkflows({ config: configPath, dataRoot: data,
      publishCalibrationTf: enabled, calibrationTfScript, python: process.execPath,
      publishCalibrationCameraInfo: infoEnabled, calibrationCameraInfoScript });
    const server = createHttpServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      void restored.handle(request, response, url.pathname, url);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    let restoredPid, restoredInfoPid;
    try {
      const status = await (await fetch(`http://127.0.0.1:${server.address().port}/local-api/calibration/status`)).json();
      assert.equal(status.transforms.enabled, enabled);
      assert.equal(status.transforms.running, enabled);
      if (enabled) assert.equal(status.transforms.calibration, publishedPath);
      restoredPid = status.transforms.pid;
      assert.equal(status.cameraInfo.enabled, infoEnabled);
      assert.equal(status.cameraInfo.running, infoEnabled, 'Camera info does not depend on the TF flag');
      if (infoEnabled) assert.equal(status.cameraInfo.calibration, publishedPath);
      restoredInfoPid = status.cameraInfo.pid;
      const view = await fetch(`http://127.0.0.1:${server.address().port}/local-api/calibration/views/202`);
      assert.equal(await view.text(), 'HD camera 202', 'Individual views survive an API restart');
    } finally {
      await restored.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
    if (restoredPid) assert.throws(() => process.kill(restoredPid, 0), { code: 'ESRCH' }, 'Container shutdown stops TF');
    if (restoredInfoPid) assert.throws(() => process.kill(restoredInfoPid, 0), { code: 'ESRCH' }, 'Container shutdown stops camera info');
  }
  // Quick validation ignores the capture delay, even if a client supplies one.
  assert.equal((await post('/local-api/calibration/validate', { delaySeconds: 300 })).status, 202);
  const quick = await finished();
  assert.equal(quick.transforms.running, true);
  assert.notEqual(quick.transforms.pid, transformPid, 'Successful quick validation relaunches the TF node');
  assert.equal(quick.cameraInfo.running, true);
  assert.notEqual(quick.cameraInfo.pid, cameraInfoPid, 'Successful quick validation relaunches camera info');
  assert.equal(quick.result.success, true);
  assert.equal(quick.captureStartsAt, null);
  assert.equal(quick.stages.capture, 'pending');
  assert.equal(quick.stages.calibrate, 'pending');
  assert.equal(quick.stages.validate, 'success');
  assert.deepEqual(quick.heatmaps, fullHeatmaps, 'Quick validation retains coverage of the recorded calibration');
  // Duplicate markers fail validation but publish an annotated preview, including after restart.
  for (const action of ['validate', 'run']) {
    await writeFile(configPath, JSON.stringify({ ...config, __duplicates: true }));
    assert.equal((await post(`/local-api/calibration/${action}`, { delaySeconds: 0 })).status, 202);
    const conflict = await finished();
    assert.equal(conflict.transforms.running, false, 'Failed quick validation stops TF; a failed full calibration cannot unblock it');
    assert.equal(conflict.cameraInfo.running, false, 'Failed quick validation stops camera info too');
    assert.equal(conflict.result.success, false);
    assert.equal(conflict.result.resultAvailable, true);
    assert.equal(conflict.result.previewKind, 'duplicate-markers');
    assert.match(conflict.result.error, /Duplicate ArUco.*camera 101: IDs 17/);
    assert.equal(conflict.stages.validate, 'error');
    assert.equal(conflict.result.report, undefined, 'Detection failure has no reprojection statistics');
    const preview = await fetch(base + '/local-api/calibration/result');
    assert.equal(preview.headers.get('content-type'), 'image/jpeg');
    assert.equal(await preview.text(), 'duplicate marker preview');
    const index = JSON.parse(await readFile(join(data, 'calibration/latest.json')));
    assert.equal(index.tf_allowed, false);
    assert.equal(index.publishers_allowed, false);
    assert.equal(index.calibration, publishedPath, 'Duplicate markers must not publish a failed candidate');
    assert.equal(index.preview, join(conflict.sessionDirectory, 'validation/duplicate_markers.jpg'));
    const restored = createWorkflows({ config: configPath, dataRoot: data,
      publishCalibrationTf: false, calibrationTfScript, python: process.execPath,
      publishCalibrationCameraInfo: true, calibrationCameraInfoScript });
    const server = createHttpServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      void restored.handle(request, response, url.pathname, url);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${server.address().port}/local-api/calibration/`;
      const status = await (await fetch(url + 'status')).json();
      assert.equal(status.transforms.running, false, 'A restart must preserve the failed-validation block');
      assert.equal(status.cameraInfo.running, false, 'The validation block also applies with only camera info enabled');
      assert.equal(status.result.previewKind, 'duplicate-markers');
      assert.equal(await (await fetch(url + 'result')).text(), 'duplicate marker preview');
    } finally {
      await restored.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  }
  await writeFile(configPath, JSON.stringify(config));
  await post('/local-api/calibration/validate');
  const recovered = await finished();
  assert.equal(recovered.transforms.running, true, 'Successful validation restores TF publication');
  assert.equal(recovered.cameraInfo.running, true, 'Successful validation restores camera-info publication');
  assert.equal(recovered.result.success, true);
  assert.equal(recovered.result.previewKind, undefined);
  assert.equal(await (await fetch(base + '/local-api/calibration/result')).text(), 'preview');
  // The default countdown reserves calibration and can be cancelled without capture.
  assert.equal((await post('/local-api/calibration/run')).status, 202);
  let waiting = await get('/local-api/calibration/status');
  assert.ok(waiting.captureStartsAt - waiting.serverTime > 9000, 'Default delay is 10 seconds');
  assert.ok(waiting.captureStartsAt - waiting.serverTime <= 10000);
  assert.equal((await post('/local-api/calibration/run', { delaySeconds: 0 })).status, 400);
  assert.equal((await post('/local-api/recorder/start')).status, 400);
  assert.equal((await post('/local-api/recorder/frame')).status, 400);
  const cancelledAt = Date.now();
  assert.equal((await post('/local-api/calibration/cancel')).status, 200);
  assert.ok(Date.now() - cancelledAt < 1000, 'Cancelling must not wait for the countdown');
  waiting = await finished();
  assert.equal(waiting.captureStartsAt, null);
  assert.match(waiting.result.error, /cancelled/);
  assert.equal(waiting.stages.capture, 'pending');
  assert.ok(!(await readdir(waiting.sessionDirectory)).includes('capture.started-at'));
  assert.equal(await readFile(publishedPath, 'utf8'), published);
  // Topics disappearing during the countdown must prevent the capture process.
  assert.equal((await post('/local-api/calibration/run', { delaySeconds: 1 })).status, 202);
  await get('/api/fixture/offline');
  const lostTopics = await finished();
  assert.equal(lostTopics.result.success, false);
  assert.match(lostTopics.result.error, /offline ROS 2 topics/);
  assert.ok(!(await readdir(lostTopics.sessionDirectory)).includes('capture.started-at'));
  await get('/api/fixture/online');
  for (const broken of [{ __missingPng: true }, { __invalidPng: true }]) {
    await writeFile(configPath, JSON.stringify({ ...config, ...broken }));
    await post('/local-api/calibration/run', { delaySeconds: 0 });
    const incomplete = await finished();
    assert.equal(incomplete.result.success, false);
    assert.equal(incomplete.stages.capture, 'error');
    assert.equal(incomplete.stages.calibrate, 'pending');
    assert.match(incomplete.result.error, /calibration PNG/);
    assert.equal(await readFile(publishedPath, 'utf8'), published);
  }
  await writeFile(configPath, JSON.stringify({ ...config, __reject: true }));
  await post('/local-api/calibration/run', { delaySeconds: 0 });
  const failed = await finished();
  assert.equal(failed.result.success, false);
  assert.equal(failed.result.resultAvailable, true);
  assert.equal(failed.stages.validate, 'error');
  assert.ok(failed.heatmaps.cameras.length === 2, 'Failed validation retains heatmaps for diagnosing the recording');
  const savedIndex = JSON.parse(await readFile(join(data, 'calibration/latest.json')));
  assert.equal(savedIndex.heatmaps, join(failed.sessionDirectory, 'heatmaps'));
  assert.equal(await readFile(publishedPath, 'utf8'), published);
  assert.equal(savedIndex.calibration, publishedPath, 'Failed runs must not replace the published calibration');
  assert.equal(JSON.parse(await readFile(join(failed.sessionDirectory, 'result.json'))).success, false);
  await writeFile(configPath, JSON.stringify({ ...config, __wait: true }));
  await post('/local-api/calibration/run', { delaySeconds: 0 });
  await pause(100);
  assert.equal((await post('/local-api/recorder/start', { name: 'blocked' })).status, 400);
  assert.equal((await post('/local-api/recorder/frame')).status, 400);
  assert.equal((await post('/local-api/calibration/cancel')).status, 200);
  assert.equal((await finished()).result.success, false);
  assert.equal(JSON.parse(await readFile(configPath)).__wait, true); // Mounted source is never rewritten.
  for (const validate of [null, 'false', 0])
    assert.equal((await post('/local-api/calibration/run', { delaySeconds: 0, validate })).status, 400);

  // The board need not be visible in every camera for the post-solve check.
  // A validator which would fail must never be invoked when it is disabled.
  for (const shift of [123, 456]) {
    await writeFile(configPath, JSON.stringify({ ...config, __reject: true, __shift: shift }));
    assert.equal((await post('/local-api/calibration/run', { delaySeconds: 0, validate: false })).status, 202);
    const skipped = await finished();
    assert.equal(skipped.result.success, true);
    assert.equal(skipped.result.validation, 'skipped');
    assert.equal(skipped.result.resultAvailable, false, 'A skipped check has no validation preview');
    assert.deepEqual(Object.values(skipped.stages), ['success', 'success', 'skipped']);
    assert.equal(skipped.validationAvailable, true);
    assert.ok(!(await readdir(skipped.sessionDirectory)).includes('validation'));
    assert.equal((await fetch(base + '/local-api/calibration/result')).status, 404);
    const jsonUrl = base + '/local-api/calibration/latest-json';
    assert.equal((await fetch(jsonUrl, { method: 'HEAD' })).status, 200);
    assert.equal((await (await fetch(jsonUrl)).json()).CAMERAS[0].Extrinsic[3], shift,
      'Viewer and clipboard receive the newest computed calibration');
    const index = JSON.parse(await readFile(join(data, 'calibration/latest.json')));
    assert.equal(index.calibration, join(skipped.sessionDirectory, 'Calibration160x120.json'));
    assert.equal(index.candidate, null);
    assert.equal(index.result.validation, 'skipped');
    assert.equal(skipped.transforms.calibration, index.calibration);
    assert.equal(skipped.cameraInfo.calibration, index.calibration);
    assert.equal(JSON.parse(await readFile(join(skipped.sessionDirectory, 'settings.json'))).validate_after_calibration, false);
  }
  const restored = createWorkflows({ config: configPath, dataRoot: data,
    publishCalibrationTf: false, publishCalibrationCameraInfo: false });
  const restoredServer = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!await restored.handle(req, res, url.pathname, url)) res.writeHead(404).end();
  });
  await new Promise(done => restoredServer.listen(0, '127.0.0.1', done));
  try {
    const restoredBase = `http://127.0.0.1:${restoredServer.address().port}/local-api/calibration/`;
    assert.equal((await (await fetch(restoredBase + 'latest-json')).json()).CAMERAS[0].Extrinsic[3], 456);
    const status = await (await fetch(restoredBase + 'status')).json();
    assert.equal(status.result.validation, 'skipped');
    assert.equal(status.stages.validate, 'skipped');
  } finally {
    await restored.close(); restoredServer.closeAllConnections();
    await new Promise(done => restoredServer.close(done));
  }
  // Quick validation remains a real check even if the previous full run skipped it.
  await post('/local-api/calibration/validate', { validate: false });
  assert.equal((await finished()).stages.validate, 'error');
  assert.equal((await get('/local-api/calibration/latest-json')).CAMERAS[0].Extrinsic[3], 456);
  await writeFile(configPath, JSON.stringify({ ...config, __invalidSolve: true }));
  await post('/local-api/calibration/run', { delaySeconds: 0, validate: false });
  const invalid = await finished();
  assert.equal(invalid.stages.calibrate, 'error');
  assert.equal(invalid.result.success, false);
  assert.equal((await get('/local-api/calibration/latest-json')).CAMERAS[0].Extrinsic[3], 456);
});

test('offline heatmaps are discovered and restored after restarting the API', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'mccs-heatmap-index-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const session = '2026-11-30-09-49-57';
  const directory = join(root, 'calibration', session, 'heatmaps');
  await mkdir(directory, { recursive: true });
  await mkdir(join(root, 'calibration', '2026-11-30-11-19-32')); // Quick validation has no recordings.
  await writeFile(join(root, 'calibration', session, 'Calibration640x480.json'), '{"valid":true}');
  await writeFile(join(root, 'calibration', session, 'result.json'), '{"success":true}');
  await writeFile(join(root, 'calibration', '2026-11-30-11-19-32', 'Calibration640x480.json'), '{"valid":false}');
  await writeFile(join(root, 'calibration', '2026-11-30-11-19-32', 'result.json'), '{"success":false}');
  await writeFile(join(directory, 'cam101.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(directory, 'cam202.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  await writeFile(join(directory, 'summary.json'), JSON.stringify({ cameras: [{ serial: '101',
    total_frames: 30, detected_frames: 28, corner_observations: 1200,
    grid_coverage_pct: 40, border_coverage_pct: 5 }, { serial: '202', file: 'cam202.png',
    total_frames: 30, detected_frames: 25, corner_observations: 1100,
    grid_coverage_pct: 35, border_coverage_pct: 4 }] }));
  const start = async () => {
    const workflows = createWorkflows({ config: join(root, 'unused.json'), dataRoot: root });
    const server = createHttpServer(async (request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (!await workflows.handle(request, response, url.pathname, url)) response.writeHead(404).end();
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    return { base: `http://127.0.0.1:${server.address().port}`, close: async () => {
      await workflows.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    } };
  };
  for (const persisted of [false, true]) {
    if (persisted) await writeFile(join(root, 'calibration/latest.json'), JSON.stringify({ heatmaps: directory }));
    const api = await start();
    try {
      const state = await (await fetch(api.base + '/local-api/calibration/status')).json();
      assert.equal(state.heatmaps.session, session);
      assert.equal(state.heatmaps.cameras[0].borderCoveragePercent, 5);
      assert.deepEqual(await (await fetch(api.base + '/local-api/calibration/latest-json')).json(), { valid: true },
        'Recovery must skip newer failed calibration candidates');
      assert.equal((await fetch(api.base + state.heatmaps.cameras[0].url, { method: 'HEAD' })).status, 200);
      assert.equal((await fetch(api.base + state.heatmaps.cameras[0].url, { method: 'HEAD' })).headers.get('content-type'), 'image/svg+xml');
      assert.equal((await fetch(api.base + state.heatmaps.cameras[1].url, { method: 'HEAD' })).headers.get('content-type'), persisted ? 'image/svg+xml' : 'image/png',
        'Existing PNG reports remain readable');
      if (!persisted) {
        await writeFile(join(directory, 'cam202.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
        await rm(join(directory, 'cam202.png'));
        assert.equal((await fetch(api.base + state.heatmaps.cameras[1].url)).headers.get('content-type'), 'image/svg+xml',
          'Upgrading a cached PNG report to SVG must not leave a broken image URL');
      }
      assert.equal((await fetch(api.base + '/local-api/calibration/heatmaps/101?session=unknown')).status, 404);
    } finally { await api.close(); }
  }
});

test('single-camera calibration selects one image topic, isolates results, cancels and preserves successful output', { timeout: 20000 }, async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'mccs-single-calibration-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, 'settings.json');
  const config = { serial_numbers: ['101', '202'], main_cam_serial: '101',
    calibration_capture_frames: 3, calibration_capture_interval_ms: 500,
    pattern_size_first: 11, pattern_size_second: 7, charuco_params_dict: 0,
    charuco_params_marker_border_pixel: 1, charuco_params_border_size: 1,
    charuco_params_square_size: 80, charuco_params_marker_to_square_ratio: 0.75 };
  await writeFile(configPath, JSON.stringify(config));
  const mock = async (name, code) => {
    const path = join(root, name + '.mjs');
    await writeFile(path, `#!${process.execPath}\n` + code, { mode: 0o755 });
    return path;
  };
  const capture = await mock('capture', `import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
    const config=JSON.parse(readFileSync(process.argv[2]));const directory=process.argv[3];
    mkdirSync(directory);mkdirSync(directory+'/images');
    if(config.__wait){console.log(JSON.stringify({event:'progress',frames:1,target_frames:3}));
      process.on('SIGTERM',()=>process.exit(1));setInterval(()=>{},1000);
    }else{
      const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/wAAAABJRU5ErkJggg==','base64');
      for(const sn of config.serial_numbers)for(let i=1;i<=3;i++)
        writeFileSync(directory+'/images/cam'+sn+'-'+String(i).padStart(4,'0')+'.png',png);
      writeFileSync(directory+'/session.json',JSON.stringify({status:'complete',capture_format:'png',calibration_capture:true,
        frames:3,width:160,height:120}));
    }`);
  const heatmapScript = await mock('heatmaps', `import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
    const session=process.argv[2],config=JSON.parse(readFileSync(session+'/settings.json'));
    mkdirSync(session+'/heatmaps');
    const cameras=config.serial_numbers.map(serial=>({serial,file:'cam'+serial+'.svg',total_frames:3,detected_frames:3,
      corner_observations:30,grid_coverage_pct:40,border_coverage_pct:10}));
    for(const camera of cameras)writeFileSync(session+'/heatmaps/'+camera.file,'<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(session+'/heatmaps/summary.json',JSON.stringify({cameras}));`);
  const singleCalibrator = await mock('solver', `import {writeFileSync,readFileSync} from 'node:fs';
    const session=process.argv[2],config=JSON.parse(readFileSync(session+'/settings.json'));
    if(config.__reject){console.log(JSON.stringify({event:'error',error:'Insufficient ChArUco detections'}));process.exit(1)}
    const camera={SerialNumber:config.serial_numbers[0],ID:0,Intrinsic:[100,0,80,0,100,60,0,0,1],distortion_model:config.distortion_model,Distortion:Array(({plumb_bob:5,rational_polynomial:8,equidistant:4})[config.distortion_model]).fill(0)};
    writeFileSync(session+'/Calibration160x120.json',JSON.stringify({CAMERAS:[camera]}));
    writeFileSync(session+'/intrinsic-report.json',JSON.stringify({distortion_model:config.distortion_model,
      rms_reprojection_error_px:0.25,mean_reprojection_error_px:0.2,max_reprojection_error_px:0.4,points:30,
      used_frames:3,total_frames:3,skipped_frames:0,image_errors:[1,2,3].map(frame=>({frame,file:'cam'+camera.SerialNumber+'-'+String(frame).padStart(4,'0')+'.png',status:'evaluated',points:10,
        rms_reprojection_error_px:0.25,mean_reprojection_error_px:0.2,max_reprojection_error_px:0.4}))}));`);
  let online = true;
  let clock = 0;
  const options = { config: configPath, dataRoot: root, python: process.execPath, captureExecutable: capture,
    heatmapScript, singleCalibrator, publishCalibrationTf: false, publishCalibrationCameraInfo: false,
    now: () => new Date(1795794000000 + clock++ * 1000),
    cameraMetadata: async () => ({ cameras: [{ id: '101', online }, { id: '202', online: false }] }),
    topicDiscovery: async () => [{ name: '/custom/rgb', types: ['sensor_msgs/msg/Image'] },
      { name: '/imu', types: ['sensor_msgs/msg/Imu'] }] };
  let workflows = createWorkflows(options);
  const server = createHttpServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (!await workflows.handle(request, response, url.pathname, url)) { response.writeHead(404); response.end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  context.after(async () => { await workflows.close(); server.closeAllConnections(); await new Promise((done) => server.close(done)); });
  const base = `http://127.0.0.1:${server.address().port}/local-api/`;
  const single = 'single-camera-calibration/';
  const get = async (path) => (await fetch(base + path)).json();
  const post = (path, values = {}) => fetch(base + path, { method: 'POST', body: JSON.stringify(values) });
  const run = (topic = '/grasshopper/camera_101/image_raw', delaySeconds = 0, distortionModel) => post(single + 'run', { topic, delaySeconds, distortionModel });
  const until = async (condition) => {
    const end = Date.now() + 5000;
    while (true) {
      const state = await get(single + 'status');
      if (condition(state)) return state;
      assert.ok(Date.now() < end, JSON.stringify(state)); await pause(20);
    }
  };
  const finished = () => until((state) => !state.running);
  for (const [topic, delay] of [[undefined, 0], ['/imu', 0], ['/absent/image', 0], ['/custom/rgb', -1], ['/custom/rgb', 301], ['/custom/rgb', 0.5]])
    assert.equal((await post(single + 'run', { topic, delaySeconds: delay })).status, 400);
  for (const distortionModel of ['unknown', '__proto__', null, 4])
    assert.equal((await run('/custom/rgb', 0, distortionModel)).status, 400);
  assert.equal((await run('/grasshopper/camera_202/image_raw')).status, 400);
  assert.equal((await run()).status, 202, 'Only the selected camera must be online');
  let state = await finished();
  assert.equal(state.result.success, true, JSON.stringify(state));
  assert.equal(state.stages.capture, 'success');
  assert.equal(state.stages.calibrate, 'success');
  const snapshot = JSON.parse(await readFile(join(state.sessionDirectory, 'settings.json')));
  assert.deepEqual(snapshot.serial_numbers, ['101']);
  assert.deepEqual(snapshot.image_topics, ['/grasshopper/camera_101/image_raw']);
  assert.equal(snapshot.distortion_model, 'plumb_bob');
  assert.equal(snapshot.calibration_capture_frames, 3);
  assert.equal(snapshot.calibration_capture_interval_ms, 500);
  assert.equal((await readdir(join(state.sessionDirectory, 'capture', 'images'))).length, 3);
  const result = await get(single + 'latest-json');
  assert.equal(result.CAMERAS.length, 1);
  assert.equal(result.CAMERAS[0].SerialNumber, '101');
  assert.ok(!('Extrinsic' in result.CAMERAS[0]));
  assert.equal(result.image_width, 160);
  assert.equal((await fetch(new URL(state.heatmaps.cameras[0].url, base))).status, 200);
  const wrongSession = new URL(state.heatmaps.cameras[0].url, base);
  wrongSession.searchParams.set('session', 'wrong');
  assert.equal((await fetch(wrongSession)).status, 404);
  assert.equal((await get('calibration/status')).result, null);
  assert.equal((await fetch(base + 'calibration/latest-json')).status, 404);

  // A nonconfigured discovered image topic is captured directly with a stable safe camera ID.
  assert.equal((await run('/custom/rgb')).status, 202);
  state = await finished();
  assert.equal(state.result.success, true, JSON.stringify(state));
  assert.match(state.heatmaps.cameras[0].serial, /^topic_[0-9a-f]{16}$/);
  assert.deepEqual(JSON.parse(await readFile(join(state.sessionDirectory, 'settings.json'))).image_topics, ['/custom/rgb']);
  for (const [model, count] of [['rational_polynomial', 8], ['equidistant', 4]]) {
    assert.equal((await run('/custom/rgb', 0, model)).status, 202);
    state = await finished();
    assert.equal(state.result.success, true, JSON.stringify(state));
    assert.equal(state.distortionModel, model);
    assert.equal(state.result.report.distortion_model, model);
    assert.equal(state.result.report.image_errors.length, 3);
    const output = await get(single + 'latest-json');
    assert.equal(output.CAMERAS[0].Distortion.length, count);
    assert.equal(output.CAMERAS[0].distortion_model, model);
    assert.equal(JSON.parse(await readFile(join(state.sessionDirectory, 'settings.json'))).distortion_model, model);
  }
  const successful = await get(single + 'latest-json');
  const successfulHeatmap = state.heatmaps;

  assert.equal((await run('/custom/rgb', 60)).status, 202);
  state = await until((value) => value.sessionDirectory !== null);
  assert.ok(state.captureStartsAt > state.serverTime);
  assert.equal((await get('recorder/status')).calibrationRunning, true);
  for (const path of ['calibration/run', 'recorder/start', 'recorder/frame', single + 'run'])
    assert.equal((await post(path, { topic: '/custom/rgb', delaySeconds: 0 })).status, 400);
  await post('calibration/cancel');
  assert.equal((await get(single + 'status')).running, true, 'Other tab cannot cancel this run');
  await post(single + 'cancel');
  state = await finished();
  assert.match(state.result.error, /cancelled/);
  assert.equal((await readdir(state.sessionDirectory)).includes('capture'), false);
  assert.deepEqual(await get(single + 'latest-json'), successful);

  // Going offline during the countdown prevents capture for a configured camera.
  assert.equal((await run('/grasshopper/camera_101/image_raw', 1)).status, 202);
  online = false;
  state = await finished();
  assert.match(state.result.error, /offline ROS 2 image topic/);
  assert.equal((await readdir(state.sessionDirectory)).includes('capture'), false);
  online = true;

  await writeFile(configPath, JSON.stringify({ ...config, __wait: true }));
  assert.equal((await run('/custom/rgb')).status, 202);
  await until((value) => value.captureProgress?.frames === 1);
  await post(single + 'cancel');
  assert.match((await finished()).result.error, /cancelled/);
  await writeFile(configPath, JSON.stringify({ ...config, __reject: true }));
  assert.equal((await run('/custom/rgb')).status, 202);
  state = await finished();
  assert.equal(state.stages.calibrate, 'error');
  assert.match(state.result.error, /Insufficient ChArUco/);
  assert.ok(state.logs.some((entry) => entry.stream === 'stderr' && /Insufficient ChArUco/.test(entry.message)));
  assert.deepEqual(await get(single + 'latest-json'), successful);
  await writeFile(configPath, JSON.stringify({ ...config, calibration_capture_frames: 4 }));
  assert.equal((await run('/custom/rgb')).status, 202);
  state = await finished();
  assert.equal(state.stages.capture, 'error');
  assert.match(state.result.error, /requested number/);
  assert.deepEqual(await get(single + 'latest-json'), successful);
  // Persistence retains the successful JSON and independent heatmaps across API restarts.
  await workflows.close();
  workflows = createWorkflows(options);
  assert.deepEqual(await get(single + 'latest-json'), successful);
  assert.equal((await get(single + 'status')).heatmaps.cameras[0].serial, successfulHeatmap.cameras[0].serial);
  assert.equal((await get('calibration/status')).heatmaps, null);
});

test('live calibration previews select topics, reuse workers, isolate sessions and clean up', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'mccs-live-'));
  context.after(() => rm(root, {recursive:true,force:true}));
  const config = join(root, 'settings.json');
  await writeFile(config, JSON.stringify({serial_numbers:['101','202']}));
  const script = join(root,'live.mjs');
  await writeFile(script, `import {readFileSync,writeFileSync,renameSync} from 'node:fs';
    const config=JSON.parse(readFileSync(process.argv[2]));const dir=process.argv[3];
    for(const serial of config.serial_numbers)writeFileSync(dir+'/cam'+serial+'.jpg','JPEG preview');
    setInterval(()=>{let images=null;try{images=JSON.parse(readFileSync(dir+'/control.json')).images}catch{}
      const cameras=config.serial_numbers.map((serial,i)=>({serial,topic:config.image_topics[i],previewSource:config.preview_urls[i],online:true,receivedAt:123,
        coverage:{frames:2,gridCounts:[[1,0],[0,2]],width:640,height:480}}));
      writeFileSync(dir+'/summary.tmp.json',JSON.stringify({cameras,images}));renameSync(dir+'/summary.tmp.json',dir+'/summary.json');
    },20);process.on('SIGTERM',()=>process.exit(0));`);
  const multiGuide = join(root,'multi.gif'), singleGuide = join(root,'single.gif');
  await writeFile(multiGuide,'multi guide'); await writeFile(singleGuide,'single guide');
  const workflows = createWorkflows({config,dataRoot:root,python:process.execPath,liveScript:script,multiGuide,singleGuide,streamerPort:8456,
    publishCalibrationTf:false,publishCalibrationCameraInfo:false,
    topicDiscovery:async()=>[{name:'/external/rgb',types:['sensor_msgs/msg/Image']}]});
  const server=createHttpServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');
    if(!await workflows.handle(req,res,url.pathname,url))res.writeHead(404).end();});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  context.after(async()=>{await workflows.close();server.closeAllConnections();await new Promise(done=>server.close(done));});
  const base=`http://127.0.0.1:${server.address().port}`;
  const get=async(path)=>(await fetch(base+path)).json();
  const path='/local-api/calibration/live';
  let first=await get(path);
  const end=Date.now()+5000;
  while(!first.cameras[0].imageUrl){assert.ok(Date.now()<end);await pause(30);first=await get(path);}
  assert.equal(first.cameras.length,2);
  const settingsFor=async(worker)=>JSON.parse(await readFile(join(root,'.session-settings','live-'+worker,'settings.json')));
  const liveSettings=await settingsFor(first.worker);
  assert.deepEqual(liveSettings.preview_urls,[0,1].map(i=>`http://127.0.0.1:8456/api/cameras/${i}/snapshot`));
  assert.equal((await get(path)).worker,first.worker);
  assert.equal((await fetch(base+first.cameras[0].imageUrl)).status,200);
  assert.equal((await fetch(base+first.cameras[0].imageUrl.replace(first.worker,'wrong'))).status,404);
  const single='/local-api/single-camera-calibration/live?topic=';
  const selected=await get(single+encodeURIComponent('/external/rgb'));
  assert.equal(selected.cameras.length,1);
  assert.equal(selected.cameras[0].topic,'/external/rgb');
  assert.deepEqual((await settingsFor(selected.worker)).preview_urls,[null]);
  assert.notEqual(selected.worker,first.worker);
  const changed=await get(single+encodeURIComponent('/grasshopper/camera_101/image_raw'));
  assert.notEqual(changed.worker,selected.worker);
  assert.equal(changed.cameras[0].serial,'101');
  assert.deepEqual((await settingsFor(changed.worker)).preview_urls,['http://127.0.0.1:8456/api/cameras/0/snapshot']);
  assert.equal((await fetch(base+single+encodeURIComponent('/imu'))).status,400);
  const hand='/local-api/hand-eye-calibration/live?topic='+encodeURIComponent('/external/rgb');
  const handView=await get(hand);
  assert.equal(handView.cameras.length,1);
  assert.equal(handView.cameras[0].topic,'/external/rgb');
  assert.equal(handView.session,null);
  assert.notEqual(handView.worker,selected.worker);
  assert.notEqual(handView.worker,changed.worker);
  const stereo='/local-api/stereo-camera-calibration/live?';
  const stereoQuery=new URLSearchParams([['topic','/grasshopper/camera_101/image_raw'],['topic','/external/rgb']]);
  const pair=await get(stereo+stereoQuery);
  assert.deepEqual(pair.cameras.map(camera=>camera.topic),['/grasshopper/camera_101/image_raw','/external/rgb']);
  assert.deepEqual((await settingsFor(pair.worker)).preview_urls,['http://127.0.0.1:8456/api/cameras/0/snapshot',null]);
  assert.equal(pair.session,null);
  assert.notEqual(pair.cameras[0].serial,pair.cameras[1].serial);
  assert.equal((await get(stereo+stereoQuery)).worker,pair.worker);
  const reversed=new URLSearchParams([['topic','/external/rgb'],['topic','/grasshopper/camera_101/image_raw']]);
  const reversedPair=await get(stereo+reversed);
  assert.notEqual(reversedPair.worker,pair.worker);
  assert.deepEqual(reversedPair.cameras.map(camera=>camera.topic),['/external/rgb','/grasshopper/camera_101/image_raw']);
  for(const topics of [[],['/external/rgb','/external/rgb'],['/external/rgb','/imu'],['/external/rgb','/extra','/third']]){
    const query=new URLSearchParams(topics.map(topic=>['topic',topic]));
    assert.equal((await fetch(base+stereo+query)).status,400);
  }
  assert.equal((await fetch(base+hand+'&topic='+encodeURIComponent('/grasshopper/camera_101/image_raw'))).status,400);
  assert.equal((await fetch(base+'/local-api/hand-eye-calibration/run',{method:'POST'})).status,404);
  assert.equal((await fetch(base+'/local-api/stereo-camera-calibration/run',{method:'POST'})).status,404);
  assert.equal(await (await fetch(base+'/local-api/calibration/guide')).text(),'multi guide');
  assert.equal(await (await fetch(base+'/local-api/single-camera-calibration/guide')).text(),'single guide');
  await workflows.close();
  assert.deepEqual(await readdir(join(root,'.session-settings')),[]);
});

test('quick validation retries an unpublished solved candidate after acquisition failure and restart', async (context) => {
  const root=await mkdtemp(join(tmpdir(),'mccs-validation-retry-'));
  context.after(()=>rm(root,{recursive:true,force:true}));
  const configPath=join(root,'settings.json');
  const config={serial_numbers:['101','202'],main_cam_serial:'101',pattern_size_first:11,pattern_size_second:7,
    charuco_params_dict:0,charuco_params_marker_border_pixel:1,charuco_params_border_size:1,
    charuco_params_square_size:80,charuco_params_marker_to_square_ratio:0.75};
  await writeFile(configPath,JSON.stringify({...config,__reject:true}));
  const session=join(root,'calibration','2026-12-03-10-00-00');await mkdir(session,{recursive:true});
  const candidate=join(session,'Calibration160x120.json');
  await writeFile(candidate,JSON.stringify({CAMERAS:config.serial_numbers.map(SerialNumber=>({SerialNumber,
    Intrinsic:[100,0,80,0,100,60,0,0,1],Distortion:[0,0,0,0,0],Extrinsic:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}))}));
  // Recover attempts written before candidate retry support existed.
  await writeFile(join(session,'result.json'),JSON.stringify({success:false,calibration:candidate,error:'No synchronized ROS image set received'}));
  const validator=join(root,'validator.mjs');
  await writeFile(validator,`import{readFileSync,mkdirSync,writeFileSync}from'node:fs';
    const config=JSON.parse(readFileSync(process.argv[2]));
    if(config.__reject){console.log(JSON.stringify({event:'error',error:'No synchronized ROS image set received'}));process.exit(1)}
    mkdirSync(process.argv[3]);writeFileSync(process.argv[3]+'/back_projeced3d.jpg','preview');
    writeFileSync(process.argv[3]+'/validation.json',JSON.stringify({passed:true,points:10,mean_reprojection_error_px:0.2}));`);
  let tick=0;
  const options={config:configPath,dataRoot:root,python:process.execPath,validator,
    publishCalibrationTf:false,publishCalibrationCameraInfo:false,
    cameraMetadata:async()=>({cameras:[{id:'101',online:true},{id:'202',online:true}]}),
    now:()=>new Date(1796317200000+tick++*1000)};
  let workflows=createWorkflows(options);
  const server=createHttpServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');
    if(!await workflows.handle(req,res,url.pathname,url))res.writeHead(404).end();});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  context.after(async()=>{await workflows.close();server.closeAllConnections();await new Promise(done=>server.close(done));});
  const base=`http://127.0.0.1:${server.address().port}/local-api/calibration/`;
  const get=async(path)=>(await fetch(base+path)).json();
  const done=async()=>{const deadline=Date.now()+5000;while(true){const state=await get('status');if(!state.running)return state;assert.ok(Date.now()<deadline);await pause(20);}};
  let state=await get('status');
  assert.equal(state.validationAvailable,true);
  assert.equal(state.validationUsesCandidate,true);
  assert.equal((await fetch(base+'latest-json',{method:'HEAD'})).status,404);
  assert.equal((await fetch(base+'validate',{method:'POST'})).status,202);
  state=await done();
  assert.equal(state.result.success,false);
  assert.equal(state.validationAvailable,true);
  assert.equal((await fetch(base+'latest-json')).status,404,'An unsuccessful retry never publishes');
  await workflows.close();workflows=createWorkflows(options);
  assert.equal((await get('status')).validationAvailable,true);
  await writeFile(configPath,JSON.stringify(config));
  assert.equal((await fetch(base+'validate',{method:'POST'})).status,202);
  state=await done();
  assert.equal(state.result.success,true);
  assert.equal(state.stages.capture,'pending');
  assert.equal(state.stages.calibrate,'pending');
  assert.equal(state.validationUsesCandidate,false);
  assert.equal((await fetch(base+'latest-json')).status,200);
  const index=JSON.parse(await readFile(join(root,'calibration/latest.json')));
  assert.equal(index.calibration,candidate);
  assert.equal(index.candidate,null);
});
