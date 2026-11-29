import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startMccs } from '../server/server.mjs';
import { timestampName } from '../server/timestamps.mjs';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// Exercise the production HTTP workflow with process-boundary fixtures. Real
// image matching, bag storage and calibration mathematics have separate ROS tests.
test('recording lifecycle and calibration publication, failure, exclusivity, cancellation', { timeout: 30000 }, async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'mccs-workflows-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, 'data'); await mkdir(data);
  const configPath = join(root, 'settings.json');
  const config = { serial_numbers: ['101', '202'], main_cam_serial: '101', savedir: join(data, 'logs'),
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
  const calibrator = await mock('calibrator', `import {writeFileSync,readFileSync,readdirSync} from 'node:fs';
    if(!process.argv[2].endsWith('/images')||readdirSync(process.argv[2]).filter(name=>name.endsWith('.png')).length!==6)process.exit(2);
    const config=JSON.parse(readFileSync(process.argv[3]));
    writeFileSync(config.savedir+'/Calibration160x120.json',JSON.stringify({main_cam_serial:config.main_cam_serial,CAMERAS:config.serial_numbers.map(sn=>({SerialNumber:sn,Intrinsic:[100,0,80,0,100,60,0,0,1],Distortion:[0,0,0,0,0],Extrinsic:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]}))}));`);
  const validator = await mock('validator', `import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
    const config=JSON.parse(readFileSync(process.argv[2]));mkdirSync(process.argv[3]);
    writeFileSync(process.argv[3]+'/back_projeced3d.jpg','preview');
    writeFileSync(process.argv[3]+'/validation.json',JSON.stringify({passed:!config.__reject,points:10,mean_reprojection_error_px:config.__reject?20:0.2}));
    process.exit(config.__reject?1:0);`);
  const socket = createServer(); await new Promise((done) => socket.listen(0, done));
  const streamerPort = socket.address().port; await new Promise((done) => socket.close(done));
  let clock = 0;
  let frozenClock = null;
  const app = await startMccs({ port: 0, streamerPort, executable: preview, config: configPath, dist: root,
    dataRoot: data, bagRecorder: recorder, captureExecutable: capture, calibratorExecutable: calibrator,
    now: () => frozenClock ?? new Date(1795794000000 + clock++ * 1000),
    topicDiscovery: async () => [{ name: '/imu', types: ['sensor_msgs/msg/Imu'] }],
    python: process.execPath, validator });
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
    assert.match((await response.json()).error, /no images are arriving/);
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
    assert.equal(state.result.resultAvailable, true);
    assert.deepEqual(Object.values(state.stages), ['success', 'success', 'success']);
  }
  const published = await readFile(join(data, 'logs/Calibration160x120.json'), 'utf8');
  assert.equal((await readdir(join(data, 'logs/archive'))).length, 1);
  assert.equal((await fetch(base + '/local-api/calibration/result')).status, 200);
  assert.equal((await fetch(base + '/local-api/calibration/latest-json', { method: 'HEAD' })).status, 200);
  // Quick validation ignores the capture delay, even if a client supplies one.
  assert.equal((await post('/local-api/calibration/validate', { delaySeconds: 300 })).status, 202);
  const quick = await finished();
  assert.equal(quick.result.success, true);
  assert.equal(quick.captureStartsAt, null);
  assert.equal(quick.stages.capture, 'pending');
  assert.equal(quick.stages.calibrate, 'pending');
  assert.equal(quick.stages.validate, 'success');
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
  assert.equal(await readFile(join(data, 'logs/Calibration160x120.json'), 'utf8'), published);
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
    assert.equal(await readFile(join(data, 'logs/Calibration160x120.json'), 'utf8'), published);
  }
  await writeFile(configPath, JSON.stringify({ ...config, __reject: true }));
  await post('/local-api/calibration/run', { delaySeconds: 0 });
  const failed = await finished();
  assert.equal(failed.result.success, false);
  assert.equal(failed.result.resultAvailable, true);
  assert.equal(failed.stages.validate, 'error');
  assert.equal(await readFile(join(data, 'logs/Calibration160x120.json'), 'utf8'), published);
  assert.equal((await readdir(join(data, 'logs/archive'))).length, 1);
  await writeFile(configPath, JSON.stringify({ ...config, __wait: true }));
  await post('/local-api/calibration/run', { delaySeconds: 0 });
  await pause(100);
  assert.equal((await post('/local-api/recorder/start', { name: 'blocked' })).status, 400);
  assert.equal((await post('/local-api/recorder/frame')).status, 400);
  assert.equal((await post('/local-api/calibration/cancel')).status, 200);
  assert.equal((await finished()).result.success, false);
  assert.equal(JSON.parse(await readFile(configPath)).__wait, true); // Mounted source is never rewritten.
});
