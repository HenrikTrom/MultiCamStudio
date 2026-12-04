import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createCalibrationLive } from './calibration-live.mjs';
import { timestampName } from './timestamps.mjs';
import { createCalibrationTf } from './calibration-tf.mjs';
import { createCalibrationCameraInfo } from './calibration-camera-info.mjs';
import { createReadStream } from 'node:fs';
import { access, mkdir, open, readFile, readdir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep, join, basename } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const distortionModels = new Map([['plumb_bob', 5], ['rational_polynomial', 8], ['equidistant', 4]]);
const binaryRoot = '/opt/mccs/ros2/lib/ros2_multicam_interface';
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const execute = promisify(execFile);
const exists = (path) => access(path).then(() => true, () => false);
const json = (response, status, value) => {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
};
async function body(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 16000) throw new Error('Request is too large');
  }
  return text ? JSON.parse(text) : {};
}
async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
  await rename(temporary, path);
}

async function pngCapture(capture, serials) {
  const manifest = JSON.parse(await readFile(join(capture, 'session.json'), 'utf8'));
  if (manifest.status !== 'complete' || manifest.capture_format !== 'png' || !manifest.calibration_capture ||
      !Number.isInteger(manifest.frames) || manifest.frames < 3 || manifest.frames > 999 ||
      !Number.isInteger(manifest.width) || manifest.width < 1 || !Number.isInteger(manifest.height) || manifest.height < 1)
    throw new Error('Calibration requires at least three complete synchronized PNG image sets');
  const images = join(capture, 'images');
  const names = new Set((await readdir(images, { withFileTypes: true }))
    .filter((entry) => entry.isFile()).map((entry) => entry.name));
  for (let frame = 1; frame <= manifest.frames; frame++) {
    for (const serial of serials) {
      const name = `cam${serial}-${String(frame).padStart(4, '0')}.png`;
      if (!names.has(name)) throw new Error('Missing synchronized calibration PNG: ' + name);
      await pngFile(join(images, name));
    }
  }
  return { manifest, images };
}
async function pngFile(path) {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(8);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== 8 || !buffer.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      throw new Error('Invalid calibration PNG: ' + basename(path));
  } finally { await file.close(); }
}
function settingsValid(config, calibration = false, single = false) {
  const ids = config.serial_numbers;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_]+$/.test(id))) {
    throw new Error('Camera settings require unique serial_numbers');
  }
  if (!calibration) return;
  if (config.calibration_capture_frames !== undefined && (!Number.isInteger(config.calibration_capture_frames) ||
      config.calibration_capture_frames < 3 || config.calibration_capture_frames > 999))
    throw new Error('Invalid calibration setting: calibration_capture_frames (expected an integer from 3 to 999)');
  if (config.calibration_capture_interval_ms !== undefined && (!Number.isFinite(config.calibration_capture_interval_ms) ||
      config.calibration_capture_interval_ms < 1 || config.calibration_capture_interval_ms > 60000))
    throw new Error('Invalid calibration setting: calibration_capture_interval_ms (expected 1 to 60000 ms; minimum effective interval is 500 ms)');
  if (!single && (ids.length < 2 || ids.some((id) => !/^\d+$/.test(id)) || !ids.includes(config.main_cam_serial))) {
    throw new Error('Calibration requires at least two numeric camera IDs and a configured main_cam_serial');
  }
  for (const key of ['pattern_size_first', 'pattern_size_second', 'charuco_params_dict',
    'charuco_params_marker_border_pixel']) {
    if (!Number.isInteger(config[key]) || config[key] < (key === 'charuco_params_dict' ? 0 : 1))
      throw new Error('Invalid calibration setting: ' + key);
  }
  for (const key of ['charuco_params_square_size', 'charuco_params_border_size', 'charuco_params_marker_to_square_ratio']) {
    if (!Number.isFinite(config[key]) || config[key] <= 0) throw new Error('Invalid calibration setting: ' + key);
  }
  if (config.pattern_size_first < 3 || config.pattern_size_second < 3 || config.charuco_params_marker_to_square_ratio >= 1)
    throw new Error('Invalid calibration board geometry');
}

export function createWorkflows(options) {
  const configPath = options.config;
  const dataRoot = resolve(options.dataRoot ?? process.env.CALIBRATION_DATA ?? '/home/docker/workspace/data');
  const bagRecorder = options.bagRecorder ?? process.env.ROS_BAG_RECORDER_SCRIPT ?? `${binaryRoot}/record_rosbag.py`;
  const captureExecutable = options.captureExecutable ?? process.env.ROS_CALIBRATION_RECORDER_EXECUTABLE ?? `${binaryRoot}/calibration_tab_ros2_image_recorder`;
  const calibratorExecutable = options.calibratorExecutable ?? '/opt/mccs/calibration/bin/Multi_Camera_Calibration';
  const python = options.python ?? process.env.MCCS_PYTHON_EXECUTABLE ?? '/opt/mccs/python/bin/python3';
  const validator = options.validator ?? process.env.ROS_CALIBRATION_CHECK_SCRIPT ?? `${binaryRoot}/check_calibration.py`;
  const singleCalibrator = options.singleCalibrator ?? process.env.SINGLE_CAMERA_CALIBRATION_SCRIPT ?? `${binaryRoot}/single_camera_calibration.py`;
  const heatmapScript = options.heatmapScript ?? process.env.CALIBRATION_HEATMAP_SCRIPT ?? `${binaryRoot}/calibration_heatmaps.py`;
  let active = null;
  let closing = false;
  let recorder = null;
  let recorderStarting = false;
  let recordCancelled = false;
  let recorderReady = false;
  let recorderStartedAt = null;
  let recorderSession = null;
  let recorderError = '';
  let recorderProgress = null;
  let stoppingRecorder = null;
  let frameProcess = null;
  let frameStarting = false;
  let frameSession = null;
  let frameError = '';
  let topicCache = null;
  let topicQuery = null;
  let topicCacheAt = 0;
  const now = () => options.now ? options.now() : new Date();
  const recorderLogs = [];
  let nextLog = 1;
  let pipeline = null;
  let pipelineChild = null;
  let endCaptureDelay = null;
  let cancelled = false;
  let latestCalibration = null;
  let pendingCalibration = null;
  let latestSingleCalibration = null;
  let pipelineMode = null;
  let calibrationPublishingAllowed = true;
  let previewPath = null;
  const multiCoverage = { directory: null, report: null };
  const singleCoverage = { directory: null, report: null };
  let calibration = { running: false, stages: { capture: 'pending', calibrate: 'pending', validate: 'pending' },
    captureStartsAt: null, sessionDirectory: null, result: null, logs: [] };
  let singleCalibration = { running: false, stages: { capture: 'pending', calibrate: 'pending', validate: 'pending' },
    captureStartsAt: null, sessionDirectory: null, result: null, topic: null, logs: [] };
  const append = (target, stream, message) => {
    target.push({ id: nextLog++, stream, message });
    if (target.length > 2000) target.splice(0, target.length - 2000);
    console.log(`[${target === recorderLogs ? 'recorder' : 'calibration'}] ${message}`);
  };
  const transformPublisher = createCalibrationTf({ ...options, config: configPath },
    (stream, message) => append(calibration.logs, stream, message));
  const cameraInfoPublisher = createCalibrationCameraInfo({ ...options, config: configPath },
    (stream, message) => append(calibration.logs, stream, message));
  const publishers = [transformPublisher, cameraInfoPublisher];
  const updatePublishers = (path) => Promise.all(publishers.map((publisher) => publisher.update(path)));
  const readConfig = async () => {
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    settingsValid(config);
    return config;
  };
  const within = (path) => {
    const rel = relative(dataRoot, resolve(path));
    if (rel === '..' || rel.startsWith('..' + sep) || resolve(path) === '/') throw new Error('Choose a save directory inside ' + dataRoot);
    return resolve(path);
  };
  const writableDirectory = async (path) => {
    const target = within(path);
    // Check existing ancestors before creating directories, including symlinks.
    let ancestor = target;
    while (!await exists(ancestor)) ancestor = dirname(ancestor);
    const actual = await realpath(ancestor);
    if (await exists(dataRoot)) {
      const root = await realpath(dataRoot);
      const rel = relative(root, actual);
      // A not-yet-created data root may have its parent as the existing ancestor.
      if (ancestor !== dirname(dataRoot) && (rel === '..' || rel.startsWith('..' + sep))) throw new Error('Save directory resolves outside the data mount');
    }
    await mkdir(target, { recursive: true });
    return target;
  };
  const pointer = join(dataRoot, 'calibration', 'latest.json');
  const singlePointer = join(dataRoot, 'single-camera-calibration', 'latest.json');
  async function heatmapFile(directory, serial, declared) {
    const svg = `cam${serial}.svg`, png = `cam${serial}.png`;
    if (declared !== undefined && ![svg, png].includes(declared)) throw new Error('Invalid heatmap filename');
    // A running API may still hold PNG metadata when reports are upgraded.
    // Resolve the available image on each request and prefer the SVG export.
    if (await exists(join(directory, svg))) return svg;
    if (await exists(join(directory, png))) return png;
    return null;
  }
  async function loadHeatmaps(directory, coverage = multiCoverage) {
    directory = within(directory);
    const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
    if (!Array.isArray(summary.cameras) || !summary.cameras.length) throw new Error('Heatmap summary has no cameras');
    const session = basename(dirname(directory));
    const version = (await stat(join(directory, 'summary.json'))).mtimeMs;
    const cameras = [];
    for (const camera of summary.cameras) {
      if (typeof camera.serial !== 'string' || !/^[A-Za-z0-9_]+$/.test(camera.serial) ||
          cameras.some((entry) => entry.serial === camera.serial) ||
          !Number.isInteger(camera.total_frames) || camera.total_frames < 1 ||
          !Number.isInteger(camera.detected_frames) || camera.detected_frames < 0 || camera.detected_frames > camera.total_frames ||
          !Number.isInteger(camera.corner_observations) || camera.corner_observations < 0 ||
          [camera.grid_coverage_pct, camera.border_coverage_pct].some((value) => !Number.isFinite(value) || value < 0 || value > 100))
        throw new Error('Invalid heatmap camera or missing image');
      const file = await heatmapFile(directory, camera.serial, camera.file);
      if (!file) throw new Error('Missing heatmap image');
      cameras.push({ serial: camera.serial, file, totalFrames: camera.total_frames,
        detectedFrames: camera.detected_frames, corners: camera.corner_observations,
        coveragePercent: camera.grid_coverage_pct, borderCoveragePercent: camera.border_coverage_pct,
        url: `/local-api/${coverage === singleCoverage ? 'single-camera-calibration' : 'calibration'}/heatmaps/${camera.serial}?session=${encodeURIComponent(session)}&v=${version}` });
    }
    coverage.directory = directory;
    coverage.report = { session, cameras };
  }
  const initialized = (async () => {
    try {
      const saved = JSON.parse(await readFile(pointer, 'utf8'));
      calibrationPublishingAllowed = saved.publishers_allowed !== false && saved.tf_allowed !== false;
      if (saved.calibration && within(saved.calibration) && await exists(saved.calibration)) latestCalibration = saved.calibration;
      if (saved.candidate && within(saved.candidate) && await exists(saved.candidate)) pendingCalibration = saved.candidate;
      if (saved.preview && within(saved.preview) && await exists(saved.preview)) previewPath = saved.preview;
      calibration.result = saved.result ?? null;
      if (calibration.result?.validation === 'skipped') calibration.stages.validate = 'skipped';
      if (saved.heatmaps) await loadHeatmaps(saved.heatmaps);
    } catch { /* A new workspace has no published calibration yet. */ }
    try {
      const saved = JSON.parse(await readFile(singlePointer, 'utf8'));
      if (saved.calibration && within(saved.calibration) && await exists(saved.calibration)) latestSingleCalibration = saved.calibration;
      singleCalibration.result = saved.result ?? null;
      singleCalibration.topic = saved.topic ?? null;
      singleCalibration.distortionModel = saved.distortionModel ?? 'plumb_bob';
      singleCalibration.sessionDirectory = saved.sessionDirectory ?? null;
      if (saved.heatmaps) await loadHeatmaps(saved.heatmaps, singleCoverage);
    } catch { /* No single-camera calibration has been saved yet. */ }
    // Older failed solves predate the candidate index. Recover a complete solve
    // for validation retries without exposing it through the published JSON API.
    if (!pendingCalibration) {
      const root = join(dataRoot, 'calibration');
      const sessions = (await readdir(root, { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}/.test(entry.name)).map((entry) => entry.name).sort().reverse();
      for (const session of sessions) {
        try {
          const result = JSON.parse(await readFile(join(root, session, 'result.json'), 'utf8'));
          if (result.success || !result.calibration) continue;
          const path = within(result.calibration);
          const value = JSON.parse(await readFile(path, 'utf8'));
          if (!Array.isArray(value.CAMERAS) || value.CAMERAS.length < 2 || value.CAMERAS.some((camera) =>
            typeof camera.SerialNumber !== 'string' || camera.Intrinsic?.length !== 9 || camera.Extrinsic?.length !== 16 ||
            !Array.isArray(camera.Distortion) || [...camera.Intrinsic, ...camera.Extrinsic, ...camera.Distortion].some((n) => !Number.isFinite(n)))) continue;
          pendingCalibration = path; break;
        } catch { /* Skip attempts without a complete calibration candidate. */ }
      }
    }
    // Also discover heatmaps generated offline for an existing recording.
    if (!multiCoverage.report) {
      const root = join(dataRoot, 'calibration');
      const sessions = (await readdir(root, { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}/.test(entry.name))
        .map((entry) => entry.name).sort().reverse();
      for (const session of sessions) {
        try { await loadHeatmaps(join(root, session, 'heatmaps')); break; }
        catch { /* Skip attempts without completed heatmaps. */ }
      }
    }
  })();
  async function latest() {
    await initialized;
    if (latestCalibration && await exists(latestCalibration)) return latestCalibration;
    const root = join(dataRoot, 'calibration');
    const sessions = (await readdir(root, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}/.test(entry.name))
      .map((entry) => entry.name).sort().reverse();
    for (const name of sessions) {
      const directory = join(root, name);
      try {
        const result = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'));
        if (!result.success) continue;
      } catch {
        const report = await readFile(join(directory, 'validation', 'validation.json'), 'utf8').catch(() => 'null');
        try { if (!JSON.parse(report)?.passed) continue; } catch { continue; }
      }
      const files = (await readdir(directory)).filter((file) => /^Calibration\d+x\d+\.json$/.test(file));
      if (files.length) { latestCalibration = join(directory, files.sort()[0]); return latestCalibration; }
    }
    return null;
  }
  async function validationInput() {
    return await latest() ?? (pendingCalibration && await exists(pendingCalibration) ? pendingCalibration : null);
  }
  const publishersInitialized = initialized.then(async () => {
    if (!closing && calibrationPublishingAllowed) await updatePublishers(await latest());
  }).catch((error) => append(calibration.logs, 'stderr', 'Could not start calibration publishers: ' + error.message));
  function launch(executable, args, environment, logs, onEvent = () => {}) {
    const child = spawn(executable, args, { env: { ...process.env, ...environment },
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let error = '';
    for (const stream of ['stdout', 'stderr']) createInterface({ input: child[stream] }).on('line', (line) => {
      let event = null;
      if (stream === 'stdout') {
        try { event = JSON.parse(line); } catch { /* Native solver text. */ }
      }
      if (event?.event) {
        if (event.error) error = event.error;
        const message = event.event === 'ready' ? (event.capture_format === 'rosbag2' ?
          `ROS bag recording: ${event.topics.length} selected topics` : `Synchronized capture ready: ${event.cameras} cameras, ${event.width} × ${event.height}`) :
          event.event === 'progress' ? (event.bytes_written !== undefined ? `${event.bytes_written} bag bytes written` : `Saved ${event.frames} aligned frame sets`) :
          event.event === 'complete' ? (event.capture_format === 'rosbag2' ? `ROS bag finalized: ${event.message_count} messages` :
            `Capture ${event.status}: ${event.frames} aligned frame sets${event.error ? ' — ' + event.error : ''}`) : event.error || line;
        append(logs, event.error ? 'stderr' : stream, message);
        onEvent(event);
      } else append(logs, stream, line);
    });
    const done = new Promise((resolveDone) => {
      child.once('error', (reason) => { error = reason.message; append(logs, 'stderr', error); });
      child.once('close', (code, signal) => resolveDone({ code: code ?? 1, error: error || (signal ? 'Process stopped: ' + signal : '') }));
    });
    return { child, done };
  }
  async function terminate(process) {
    if (!process || process.child.exitCode !== null || process.child.signalCode !== null) return;
    const timer = setTimeout(() => {
      try {
        if (globalThis.process.platform !== 'win32') globalThis.process.kill(-process.child.pid, 'SIGKILL');
        else process.child.kill('SIGKILL');
      } catch { /* The process group already exited. */ }
    }, 25000);
    process.child.kill('SIGTERM');
    try { await process.done; } finally { clearTimeout(timer); }
  }
  const recordState = (after = 0) => ({ recording: Boolean(recorder || recorderStarting || stoppingRecorder),
    ready: recorderReady, startedAt: recorderStartedAt, session: recorderSession, error: recorderError,
    progress: recorderProgress, calibrationRunning: calibration.running || singleCalibration.running,
    frameCapturing: Boolean(frameProcess || frameStarting), frameSession, frameError,
    logs: recorderLogs.filter((entry) => entry.id > after) });

  function cameraTopics(config) {
    const template = process.env.ROS_IMAGE_TOPIC_TEMPLATE || '/grasshopper/camera_{serial}/image_raw';
    if (template.split('{serial}').length !== 2) throw new Error('ROS_IMAGE_TOPIC_TEMPLATE must contain exactly one {serial}');
    return config.serial_numbers.map((serial) => ({ serial, topic: template.replace('{serial}', serial) }));
  }
  async function discoveredTopics() {
    if (topicCache && Date.now() - topicCacheAt < 5000) return topicCache;
    if (!topicQuery) topicQuery = (async () => {
      const topics = options.topicDiscovery ? await options.topicDiscovery() :
        JSON.parse((await execute(python, [bagRecorder, '--list-topics'], { timeout: 7000, maxBuffer: 1024 * 1024 })).stdout).topics;
      if (!Array.isArray(topics)) throw new Error('Invalid ROS topic discovery response');
      topicCache = topics; topicCacheAt = Date.now(); return topics;
    })().finally(() => { topicQuery = null; });
    return topicQuery;
  }
  async function recordingPath(directory, prefix = '') {
    const saveDirectory = await writableDirectory(directory || join(dataRoot, 'recordings'));
    const name = prefix + timestampName(now());
    const outputDirectory = join(saveDirectory, name);
    if (await exists(outputDirectory)) throw new Error('A recording with this timestamp already exists; wait for the next second');
    return { name, saveDirectory, outputDirectory };
  }
  async function startRecording(request) {
    if (closing) throw new Error('MCCS is shutting down');
    if (active) throw new Error('Stop the current recording or calibration first');
    active = 'recording'; recorderStarting = true; recordCancelled = false; recorderError = ''; recorderReady = false;
    recorderLogs.length = 0; recorderProgress = null;
    try {
      const values = await body(request);
      if (values.name && values.name !== timestampName(now())) throw new Error('Recording names use the current YYYY-MM-DD-HH-mm-ss timestamp');
      const config = await readConfig();
      const topics = values.topics ?? cameraTopics(config).map((camera) => camera.topic);
      if (!Array.isArray(topics) || !topics.length || topics.length > 256 || topics.some((topic) =>
        typeof topic !== 'string' || topic.length > 255 || !/^\/[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/.test(topic)))
        throw new Error('Select at least one valid ROS topic');
      recorderSession = { ...await recordingPath(values.saveDirectory), topics: [...new Set(topics)] };
      let readyResolve, readyReject;
      const ready = new Promise((resolveReady, rejectReady) => { readyResolve = resolveReady; readyReject = rejectReady; });
      if (recordCancelled) throw new Error('Recording cancelled');
      const current = launch(python, [bagRecorder, '--output', recorderSession.outputDirectory,
        '--topics', ...recorderSession.topics], {}, recorderLogs, (event) => {
        if (event.event === 'ready') { recorderReady = true; recorderStartedAt = Date.now(); readyResolve(); }
        if (event.event === 'progress' || event.event === 'complete') recorderProgress = event;
      });
      recorder = current;
      current.done.then((result) => {
        if (recorder === current) { recorder = null; recorderReady = false; recorderStartedAt = null; active = null; }
        if (result.code !== 0) recorderError = result.error || 'ROS bag recording failed; see recorder output';
        readyReject(new Error(recorderError || 'Recorder exited before it was ready'));
      });
      const timeout = setTimeout(() => readyReject(new Error('Timed out starting ROS bag recording; see recorder output')),
        (Number(process.env.RECORD_START_TIMEOUT_SEC || 15) + 3) * 1000);
      try { await ready; } catch (error) { await terminate(current); throw error; }
      finally { clearTimeout(timeout); }
      return recordState();
    } catch (error) {
      recorderError = error.message;
      if (!recorder) active = null;
      throw error;
    } finally { recorderStarting = false; }
  }
  async function stopRecording() {
    recordCancelled = true;
    if (stoppingRecorder) return stoppingRecorder;
    stoppingRecorder = (async () => { recorderReady = false; await terminate(recorder); })().finally(() => { stoppingRecorder = null; });
    return stoppingRecorder;
  }
  async function recordFrame(request) {
    if (closing) throw new Error('MCCS is shutting down');
    if (active === 'calibration' || frameProcess || frameStarting) throw new Error('A frame capture or calibration is already running');
    frameStarting = true; frameError = '';
    let snapshot;
    try {
      const values = await body(request);
      const config = await readConfig();
      await requireCameraTopics(config, 'record frame');
      const session = await recordingPath(values.saveDirectory, 'frame_');
      const settingsDirectory = await writableDirectory(join(dataRoot, '.session-settings'));
      snapshot = join(settingsDirectory, randomUUID() + '.json');
      await atomicJson(snapshot, config);
      if (closing) throw new Error('MCCS is shutting down');
      const current = launch(captureExecutable, ['--frame', snapshot, session.outputDirectory], {}, recorderLogs);
      frameProcess = current;
      const result = await current.done;
      if (result.code !== 0) throw new Error(result.error || 'Synchronized frame capture failed');
      const manifest = JSON.parse(await readFile(join(session.outputDirectory, 'session.json'), 'utf8'));
      if (manifest.status !== 'complete' || manifest.capture_format !== 'png' || manifest.frames !== 1)
        throw new Error('No complete synchronized frame set was saved');
      for (const serial of config.serial_numbers) await pngFile(join(session.outputDirectory, `cam${serial}.png`));
      frameSession = { ...session, width: manifest.width, height: manifest.height };
      append(recorderLogs, 'stdout', 'Synchronized PNG frame saved in ' + session.outputDirectory);
      return frameSession;
    } catch (error) { frameError = error.message; throw error; }
    finally { frameProcess = null; frameStarting = false; if (snapshot) await unlink(snapshot).catch(() => {}); }
  }
  const previewLogs = { 'hand-eye-calibration': [], 'stereo-camera-calibration': [] };
  const live = createCalibrationLive({
    root: () => writableDirectory(join(dataRoot, '.session-settings')),
    python, script: options.liveScript ?? process.env.CALIBRATION_LIVE_SCRIPT ?? `${binaryRoot}/calibration_live.py`,
    launch, terminate, serveFile,
    log: (mode) => mode === 'calibration' ? calibration.logs : mode === 'single-camera-calibration' ? singleCalibration.logs : previewLogs[mode],
    state: (mode) => mode === 'calibration' ? calibration : mode === 'single-camera-calibration' ? singleCalibration : { sessionDirectory: null },
    settings: async (mode, topics) => {
      const config = await readConfig();
      const cameras = cameraTopics(config);
      const snapshotBase = `http://127.0.0.1:${options.streamerPort ?? process.env.STREAMER_PORT ?? 8080}`;
      const previewUrl = (topic) => { const index = cameras.findIndex((camera) => camera.topic === topic);
        return index < 0 ? null : `${snapshotBase}/api/cameras/${index}/snapshot`; };
      if (mode === 'calibration') return { ...config, image_topics: cameras.map((camera) => camera.topic),
        preview_urls: cameras.map((camera) => previewUrl(camera.topic)) };
      const maximum = mode === 'stereo-camera-calibration' ? 2 : 1;
      if (!topics.length || topics.length > maximum || new Set(topics).size !== topics.length || topics.some((topic) =>
          typeof topic !== 'string' || topic.length > 255 || !/^\/[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/.test(topic)))
        throw new Error(maximum === 2 ? 'Select one or two distinct camera image topics' : 'Select one camera image topic');
      let graph;
      const serials = [];
      for (const topic of topics) {
        const configured = cameras.find((camera) => camera.topic === topic);
        if (!configured) {
          graph ??= await discoveredTopics();
          if (!graph.some((entry) => entry.name === topic && entry.types?.includes('sensor_msgs/msg/Image')))
            throw new Error('Selected topic must publish sensor_msgs/msg/Image');
        }
        serials.push(configured?.serial ?? ('topic_' + createHash('sha256').update(topic).digest('hex').slice(0, 16)));
      }
      return { ...config, serial_numbers: serials, image_topics: topics, preview_urls: topics.map(previewUrl) };

    },
  });
  async function persistLatest(result) {
    await atomicJson(pointer, { calibration: latestCalibration, candidate: pendingCalibration, preview: previewPath, heatmaps: multiCoverage.directory,
      result, publishers_allowed: calibrationPublishingAllowed, tf_allowed: calibrationPublishingAllowed });
  }
  async function invalidatePublishers(reason) {
    calibrationPublishingAllowed = false;
    await updatePublishers(null);
    if (transformPublisher.status.enabled) append(calibration.logs, 'stderr', 'ROS TF stopped: ' + reason);
    if (cameraInfoPublisher.status.enabled) append(calibration.logs, 'stderr', 'ROS camera info stopped: ' + reason);
  }
  async function stage(id, executable, args, environment = {}, state = calibration) {
    if (cancelled) throw new Error('Calibration cancelled');
    state.stages[id] = 'running';
    const process = launch(executable, args, environment, state.logs, (event) => {
      if (id === 'capture' && event.event === 'progress') state.captureProgress = event;
    });
    pipelineChild = process;
    const result = await process.done;
    pipelineChild = null;
    if (cancelled || result.code !== 0) {
      state.stages[id] = 'error';
      throw new Error(cancelled ? 'Calibration cancelled' : result.error || `${id} failed (exit code ${result.code}); see calibration output`);
    }
    state.stages[id] = 'success';
  }
  async function waitForCapture(state = calibration) {
    if (cancelled) throw new Error('Calibration cancelled');
    const remaining = (state.captureStartsAt ?? 0) - Date.now();
    if (remaining > 0) {
      append(state.logs, 'stdout', `Capture starts in ${Math.ceil(remaining / 1000)} seconds`);
      await new Promise((resolve) => {
        const finish = () => { clearTimeout(timer); endCaptureDelay = null; resolve(); };
        const timer = setTimeout(finish, remaining);
        endCaptureDelay = finish;
      });
    }
    state.captureStartsAt = null;
    if (cancelled) throw new Error('Calibration cancelled');
  }
  async function requireCameraTopics(config, label) {
    let metadata;
    try { metadata = await options.cameraMetadata?.(); }
    catch { throw new Error(`Cannot ${label}: ROS 2 camera monitoring is unavailable`); }
    if (!Array.isArray(metadata?.cameras)) throw new Error(`Cannot ${label}: ROS 2 camera monitoring is unavailable`);
    const offline = cameraTopics(config).filter(({ serial, topic }) => !metadata.cameras.some((camera) =>
      (String(camera.id) === String(serial) || camera.topic === topic) && camera.online === true));
    if (offline.length) throw new Error(`Cannot ${label}: offline ROS 2 topics: ${offline.map(({ topic }) => topic).join(', ')}. Images are required from every configured camera.`);
  }
  async function requireSingleTopic(config, topic) {
    const configured = cameraTopics(config).find((camera) => camera.topic === topic);
    const graph = await discoveredTopics().catch((error) => { if (!configured) throw error; return []; });
    const discovered = graph.find((entry) => entry.name === topic);
    if (discovered ? !discovered.types?.includes('sensor_msgs/msg/Image') : !configured)
      throw new Error('Selected topic must publish sensor_msgs/msg/Image');
    if (configured) {
      const metadata = await options.cameraMetadata?.();
      if (!metadata?.cameras?.some((camera) =>
        (String(camera.id) === configured.serial || camera.topic === topic) && camera.online === true))
        throw new Error('Cannot run calibration: offline ROS 2 image topic: ' + topic);
    }
  }
  async function startCalibration(quick, { delaySeconds = 10, single = false, topic = null,
    distortionModel = 'plumb_bob', validate = true } = {}) {
    if (typeof validate !== 'boolean') throw new Error('Validate after calibration must be a boolean');
    const shouldValidate = !single && (quick || validate);
    if (!quick && (!Number.isInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > 300))
      throw new Error('Capture delay must be a whole number between 0 and 300 seconds');
    if (single && !distortionModels.has(distortionModel)) throw new Error('Unsupported distortion model');
    await initialized;
    await publishersInitialized;
    if (closing) throw new Error('MCCS is shutting down');
    if (active || frameProcess || frameStarting) throw new Error('Stop the current recording or frame capture first');
    const label = quick ? 'run quick validation' : 'run calibration';
    let config;
    try {
      config = await readConfig();
      settingsValid(config, true, single);
      if (single) {
        if (typeof topic !== 'string' || topic.length > 255 || !/^\/[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z_][A-Za-z0-9_]*)*$/.test(topic))
          throw new Error('Select a valid camera image topic');
        await requireSingleTopic(config, topic);
        const serial = cameraTopics(config).find((camera) => camera.topic === topic)?.serial ??
          ('topic_' + createHash('sha256').update(topic).digest('hex').slice(0, 16));
        config = { ...config, serial_numbers: [serial], main_cam_serial: serial, image_topics: [topic], distortion_model: distortionModel };
      } else await requireCameraTopics(config, label);
    } catch (error) {
      if (quick) {
        await invalidatePublishers(error.message);
        await persistLatest(calibration.result).catch((reason) => append(calibration.logs, 'stderr', reason.message));
      }
      throw error;
    }
    if (closing) throw new Error('MCCS is shutting down');
    if (active || frameProcess || frameStarting) throw new Error('Stop the current recording or frame capture first');
    active = 'calibration'; cancelled = false; pipelineMode = single ? 'single' : 'multi';
    const state = { running: true, stages: { capture: 'pending', calibrate: 'pending', validate: 'pending' },
      validationEnabled: shouldValidate,
      captureStartsAt: quick || delaySeconds === 0 ? null : Date.now() + delaySeconds * 1000,
      sessionDirectory: null, result: null, captureProgress: { frames: 0, target_frames: config.calibration_capture_frames ?? 30 }, ...(single ? { topic, distortionModel } : {}), logs: [] };
    if (single) singleCalibration = state; else calibration = state;
    const coverage = single ? singleCoverage : multiCoverage;
    pipeline = (async () => {
      let candidate = null;
      let validationDirectory = null;
      try {
        const root = await writableDirectory(join(dataRoot, single ? 'single-camera-calibration' : 'calibration'));
        const session = join(root, timestampName(now()));
        if (await exists(session)) throw new Error('A calibration attempt for this second already exists; wait for the next second');
        await mkdir(session);
        state.sessionDirectory = session;
        const snapshot = join(session, 'settings.json');
        await atomicJson(snapshot, { ...config, savedir: session, ...(!single ? { validate_after_calibration: shouldValidate } : {}) });
        validationDirectory = join(session, 'validation');
        if (!single) previewPath = null;
        if (quick) {
          candidate = await validationInput();
          if (!candidate) throw new Error('No solved calibration is available yet. Record and calibrate first.');
        } else {
          const capture = join(session, 'capture');
          await waitForCapture(state);
          if (single) await requireSingleTopic(await readConfig(), topic);
          else await requireCameraTopics(config, label);
          await stage('capture', captureExecutable, [snapshot, capture], {}, state);
          let captured;
          try { captured = await pngCapture(capture, config.serial_numbers); }
          catch (error) { state.stages.capture = 'error'; throw error; }
          const { manifest, images } = captured;
          if (single && manifest.frames !== (config.calibration_capture_frames ?? 30)) {
            state.stages.capture = 'error';
            throw new Error('Single-camera capture did not save the requested number of PNG images');
          }
          append(state.logs, 'stdout', single ? `Captured ${manifest.frames} PNG images from ${topic} in ${images}` :
            `Captured ${manifest.frames} synchronized PNG sets in ${images}`);
          append(state.logs, 'stdout', 'Computing recorded corner coverage heatmaps…');
          await stage('calibrate', python, [heatmapScript, session], {}, state);
          state.stages.calibrate = 'running';
          await loadHeatmaps(join(session, 'heatmaps'), coverage);
          if (single) await stage('calibrate', python, [singleCalibrator, session], {}, state);
          else await stage('calibrate', calibratorExecutable, [images, snapshot], {}, state);
          candidate = join(session, `Calibration${manifest.width}x${manifest.height}.json`);
          // The unmodified native tool can return zero after a solver failure.
          try {
            const result = JSON.parse(await readFile(candidate, 'utf8').catch(() => { throw new Error('The calibration solver did not produce a result'); }));
            const serials = result.CAMERAS?.map((camera) => camera.SerialNumber);
            if (!serials || serials.length !== config.serial_numbers.length || config.serial_numbers.some((id) => !serials.includes(id)))
              throw new Error('Calibration output does not contain the configured cameras');
            if (!single && result.CAMERAS.some((camera) => camera.Intrinsic?.length !== 9 || camera.Extrinsic?.length !== 16 ||
                !Array.isArray(camera.Distortion) || [...camera.Intrinsic, ...camera.Extrinsic, ...camera.Distortion].some((value) => !Number.isFinite(value))))
              throw new Error('Invalid multi-camera calibration output');
            if (single && result.CAMERAS.some((camera) => 'Extrinsic' in camera ||
                camera.Intrinsic?.length !== 9 || camera.Distortion?.length !== distortionModels.get(distortionModel) ||
                camera.distortion_model !== distortionModel ||
                [...camera.Intrinsic, ...camera.Distortion].some((value) => !Number.isFinite(value))))
              throw new Error('Invalid intrinsic-only calibration output');
            result.image_width = manifest.width; result.image_height = manifest.height;
            await atomicJson(candidate, result);
            if (!single) pendingCalibration = candidate;
          } catch (error) { state.stages.calibrate = 'error'; throw error; }
        }
        if (shouldValidate) await stage('validate', python, [validator, snapshot, validationDirectory, '--calibration-file', candidate], {}, state);
        else if (!single) {
          state.stages.validate = 'skipped';
          append(state.logs, 'stdout', 'Validation skipped. The computed calibration is available in the 3D view and clipboard.');
        }
        if (cancelled) throw new Error('Calibration cancelled');
        let intrinsicReport;
        if (single) {
          intrinsicReport = JSON.parse(await readFile(join(session, 'intrinsic-report.json'), 'utf8'));
          if (!Number.isFinite(intrinsicReport.mean_reprojection_error_px) ||
              !Number.isFinite(intrinsicReport.max_reprojection_error_px) || !Number.isInteger(intrinsicReport.points) ||
              !Number.isFinite(intrinsicReport.rms_reprojection_error_px) || intrinsicReport.distortion_model !== distortionModel ||
              intrinsicReport.total_frames !== (config.calibration_capture_frames ?? 30) ||
              !Number.isInteger(intrinsicReport.used_frames) || intrinsicReport.used_frames < 3 ||
              intrinsicReport.skipped_frames !== intrinsicReport.total_frames - intrinsicReport.used_frames ||
              !Array.isArray(intrinsicReport.image_errors) || intrinsicReport.image_errors.length !== intrinsicReport.total_frames)
            throw new Error('Invalid intrinsic calibration report');
          latestSingleCalibration = candidate;
        }
        else { latestCalibration = candidate; if (!quick || pendingCalibration === candidate) pendingCalibration = null; calibrationPublishingAllowed = true; }
        state.result = { success: true, error: '', resultAvailable: single || shouldValidate,
          ...(!single ? { validation: shouldValidate ? 'passed' : 'skipped' } : {}) };
        if (single) state.result.report = intrinsicReport;
      } catch (error) {
        if (quick) await invalidatePublishers(error.message);
        append(state.logs, 'stderr', error.message);
        for (const id of ['capture', 'calibrate', 'validate']) {
          if (state.stages[id] === 'running') state.stages[id] = 'error';
        }
        state.result = { success: false, error: error.message, resultAvailable: false };
      } finally {
        if (!single && validationDirectory && await exists(join(validationDirectory, 'duplicate_markers.jpg'))) {
          previewPath = join(validationDirectory, 'duplicate_markers.jpg');
          state.result.resultAvailable = true;
          state.result.previewKind = 'duplicate-markers';
        } else if (!single && validationDirectory && await exists(join(validationDirectory, 'back_projeced3d.jpg'))) {
          previewPath = join(validationDirectory, 'back_projeced3d.jpg');
          state.result.resultAvailable = true;
          try { state.result.report = JSON.parse(await readFile(join(validationDirectory, 'validation.json'), 'utf8')); } catch {}
        }
        state.result.finishedAt = Date.now();
        if (state.sessionDirectory) {
          try { await atomicJson(join(state.sessionDirectory, 'result.json'), { ...state.result, calibration: candidate }); }
          catch (error) { append(state.logs, 'stderr', 'Could not save calibration outcome: ' + error.message); }
        }
        try {
          if (single) await atomicJson(singlePointer, { calibration: latestSingleCalibration, heatmaps: coverage.directory,
            result: state.result, topic: state.topic, distortionModel: state.distortionModel, sessionDirectory: state.sessionDirectory });
          else {
            await persistLatest(state.result);
            if (state.result.success && !closing) await updatePublishers(latestCalibration);
          }
        } catch (error) { append(state.logs, 'stderr', 'Could not save calibration index: ' + error.message); }
        state.captureStartsAt = null;
        state.running = false; active = null; pipeline = null; pipelineMode = null;
      }
    })();
    return { running: true };
  }
  async function cancelCalibration() {
    cancelled = true;
    endCaptureDelay?.();
    await terminate(pipelineChild);
    if (pipeline) await pipeline;
  }
  async function serveFile(request, response, path, type) {
    if (!path || !await exists(path)) { json(response, 404, { error: 'No calibration result is available yet' }); return; }
    const file = await stat(path);
    response.writeHead(200, { 'Content-Type': type, 'Content-Length': file.size,
      'Cache-Control': 'no-store', 'Last-Modified': file.mtime.toUTCString() });
    if (request.method === 'HEAD') response.end();
    else createReadStream(path).on('error', () => response.destroy()).pipe(response);
  }
  return {
    close: async () => { closing = true; await Promise.all([
      publishersInitialized, ...publishers.map((publisher) => publisher.close()),
      stopRecording(), cancelCalibration(), terminate(frameProcess), live.close()]); },
    handle: async (request, response, path, url) => {
      if (!path.startsWith('/local-api/recorder/') && !path.startsWith('/local-api/calibration/') && !path.startsWith('/local-api/single-camera-calibration/') && !path.startsWith('/local-api/hand-eye-calibration/') && !path.startsWith('/local-api/stereo-camera-calibration/')) return false;
      await initialized;
      await publishersInitialized;
      try {
        if (await live.handle(request, response, path, url)) return true;
        if (path === '/local-api/single-camera-calibration/status' && request.method === 'GET') {
          json(response, 200, { ...singleCalibration, heatmaps: singleCoverage.report, serverTime: Date.now(),
            logs: singleCalibration.logs.filter((entry) => entry.id > Number(url.searchParams.get('after') || 0)) });
        } else if (path === '/local-api/single-camera-calibration/run' && request.method === 'POST') {
          const values = await body(request);
          json(response, 202, await startCalibration(false, { delaySeconds: values?.delaySeconds, single: true,
            topic: values?.topic, distortionModel: values?.distortionModel }));
        } else if (path === '/local-api/single-camera-calibration/cancel' && request.method === 'POST') {
          if (pipelineMode === 'single') await cancelCalibration();
          json(response, 200, { running: false });
        } else if (path === '/local-api/single-camera-calibration/latest-json' && ['GET', 'HEAD'].includes(request.method)) {
          await serveFile(request, response, latestSingleCalibration, 'application/json');
        } else if (path.startsWith('/local-api/single-camera-calibration/heatmaps/') && ['GET', 'HEAD'].includes(request.method)) {
          const serial = path.slice('/local-api/single-camera-calibration/heatmaps/'.length);
          const camera = singleCoverage.report?.cameras.find((camera) => camera.serial === serial);
          if (!camera || (url.searchParams.has('session') && url.searchParams.get('session') !== singleCoverage.report.session))
            json(response, 404, { error: 'No heatmap is available for this camera/session' });
          else {
            const file = await heatmapFile(singleCoverage.directory, camera.serial, camera.file);
            await serveFile(request, response, file ? join(singleCoverage.directory, file) : null,
              file?.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
          }
        } else if (path === '/local-api/recorder/config' && request.method === 'GET') {
          const config = await readConfig();
          const snapshot = await options.cameraMetadata().catch(() => ({ cameras: [] }));
          let topicsError = '';
          const graph = await discoveredTopics().catch((error) => { topicsError = error.message; return []; });
          const cameras = cameraTopics(config).map(({ serial, topic }) => {
            const camera = snapshot.cameras.find((entry) => entry.id === serial);
            return { serial, topic, online: camera?.online ?? false,
              width: camera?.width ?? 0, height: camera?.height ?? 0, inputFps: camera?.input_fps ?? 0 };
          });
          const topics = new Map(graph.map((entry) => [entry.name, { ...entry, camera: false, available: true }]));
          for (const camera of cameras) topics.set(camera.topic, { name: camera.topic,
            types: topics.get(camera.topic)?.types ?? ['sensor_msgs/msg/Image'], camera: true,
            available: topics.has(camera.topic) });
          json(response, 200, { saveDirectory: join(dataRoot, 'recordings'), cameras,
            topics: [...topics.values()].sort((a, b) => a.name.localeCompare(b.name)), topicsError,
            timestamp: timestampName(now()), timeZone: process.env.TZ || 'Europe/Berlin',
            syncToleranceMs: Number(process.env.RECORD_SYNC_TOLERANCE_MS || 5) });
        } else if (path === '/local-api/recorder/status' && request.method === 'GET') {
          json(response, 200, recordState(Number(url.searchParams.get('after') || 0)));
        } else if (path === '/local-api/recorder/start' && request.method === 'POST') {
          json(response, 200, await startRecording(request));
        } else if (path === '/local-api/recorder/stop' && request.method === 'POST') {
          await stopRecording(); json(response, 200, recordState());
        } else if (path === '/local-api/recorder/frame' && request.method === 'POST') {
          json(response, 200, await recordFrame(request));
        } else if (path === '/local-api/calibration/status' && request.method === 'GET') {
          const validationFile = await validationInput();
          json(response, 200, { ...calibration, validationAvailable: Boolean(validationFile), validationUsesCandidate: Boolean(validationFile && validationFile === pendingCalibration), heatmaps: multiCoverage.report, transforms: transformPublisher.status,
            cameraInfo: cameraInfoPublisher.status, serverTime: Date.now(),
            logs: calibration.logs.filter((entry) => entry.id > Number(url.searchParams.get('after') || 0)) });
        } else if ((path === '/local-api/calibration/run' || path === '/local-api/calibration/validate') && request.method === 'POST') {
          const values = await body(request);
          json(response, 202, await startCalibration(path.endsWith('/validate'), {
            delaySeconds: values?.delaySeconds, validate: values?.validate }));
        } else if (path === '/local-api/calibration/cancel' && request.method === 'POST') {
          if (pipelineMode === 'multi') await cancelCalibration(); json(response, 200, { running: false });
        } else if (path === '/local-api/calibration/latest-json' && ['GET', 'HEAD'].includes(request.method)) {
          await serveFile(request, response, await latest(), 'application/json');
        } else if (path === '/local-api/calibration/result' && ['GET', 'HEAD'].includes(request.method)) {
          await serveFile(request, response, previewPath, 'image/jpeg');
        } else if (path.startsWith('/local-api/calibration/views/') && ['GET', 'HEAD'].includes(request.method)) {
          const serial = decodeURIComponent(path.slice('/local-api/calibration/views/'.length));
          const view = calibration.result?.previewKind !== 'duplicate-markers'
            ? calibration.result?.report?.preview_views?.find((view) => view.serial === serial) : null;
          const size = url.searchParams.get('size') ?? 'hd';
          const file = size === 'thumbnail' ? view?.thumbnail_file : size === 'hd' ? view?.file : null;
          // Only serve generated view files from the current validation directory.
          const image = previewPath && typeof file === 'string' && /^view-\d+-(hd|thumbnail)\.jpg$/.test(file)
            ? within(join(dirname(previewPath), file)) : null;
          await serveFile(request, response, image, 'image/jpeg');
        } else if (path.startsWith('/local-api/calibration/heatmaps/') && ['GET', 'HEAD'].includes(request.method)) {
          const serial = path.slice('/local-api/calibration/heatmaps/'.length);
          const camera = multiCoverage.report?.cameras.find((camera) => camera.serial === serial);
          if (!camera || (url.searchParams.has('session') && url.searchParams.get('session') !== multiCoverage.report.session))
            json(response, 404, { error: 'No heatmap is available for this camera/session' });
          else {
            const file = await heatmapFile(multiCoverage.directory, camera.serial, camera.file);
            await serveFile(request, response, file ? join(multiCoverage.directory, file) : null,
              file?.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
          }
        } else if (['/local-api/calibration/guide', '/local-api/single-camera-calibration/guide'].includes(path) && request.method === 'GET') {
          const single = path.includes('single-camera');
          const guide = single ? options.singleGuide ?? process.env.SINGLE_CAMERA_CALIBRATION_GUIDE_GIF : options.multiGuide ?? process.env.MULTI_CAMERA_CALIBRATION_GUIDE_GIF;
          await serveFile(request, response, guide || options.guide || '/opt/mccs/web/calibration-guide.gif', 'image/gif');
        } else json(response, 404, { error: 'Unknown recording/calibration endpoint' });
      } catch (error) { json(response, 400, { error: error.message }); }
      return true;
    },
  };
}
