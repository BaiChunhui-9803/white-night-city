import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempDisposableSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scratch = join(process.cwd(), 'local-content', '.test-tmp');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-camera-'));

const contentDir = join(temporary.path, 'content');
const yawcamDir = join(temporary.path, 'yawcam-ai');
const dataDir = join(temporary.path, 'yawcam-data');
mkdirSync(join(yawcamDir, 'jre', 'bin'), { recursive: true });
mkdirSync(join(yawcamDir, 'jre', 'lib'), { recursive: true });
mkdirSync(join(yawcamDir, 'jre', 'bin', 'server'), { recursive: true });
mkdirSync(join(yawcamDir, 'service'), { recursive: true });
mkdirSync(join(yawcamDir, 'script'), { recursive: true });
mkdirSync(join(dataDir, 'logs'), { recursive: true });

writeFileSync(join(yawcamDir, 'version.txt'), '1.11.1');
writeFileSync(join(yawcamDir, 'yawcam-ai.jar'), 'mock-jar');
writeFileSync(join(yawcamDir, 'jre', 'bin', 'java.exe'), 'mock-java');
writeFileSync(join(yawcamDir, 'jre', 'bin', 'javaw.exe'), 'mock-javaw');
for (const file of ['bin/server/jvm.dll', 'bin/java.dll', 'bin/jli.dll', 'lib/modules']) {
  writeFileSync(join(yawcamDir, 'jre', file), 'fixture');
}
writeFileSync(join(yawcamDir, 'service', 'service-install.bat'), '@echo off');
writeFileSync(join(yawcamDir, 'script', 'change-port-number.bat'), '@echo off');
writeFileSync(join(dataDir, 'logs', 'yawcam.log'), [
  '2026-11-30 00:45:00 INFO Starting Yawcam Ai 1.11.1',
  '2026-11-30 00:45:04 INFO Webcam detected: HIK 1080P Camera',
  '2026-11-30 00:45:05 INFO Tomcat started on port 5995',
].join('\n'));

process.env.WNC_CONTENT_DIR = contentDir;
process.env.WNC_YAWCAM_DIR = yawcamDir;
process.env.WNC_YAWCAM_DATA_DIR = dataDir;
process.env.WNC_DISABLE_CAMERA_PROBE = '1';

const {
  buildCameraServiceSnapshot,
  classifyNetworkEndpoints,
  inspectYawcamInstall,
  parseYawcamConfigPort,
  probeYawcamHttp,
  readStoredCameraSettings,
  readYawcamLogTail,
  saveCameraSettings,
  startYawcamService,
  restartYawcamService,
} = await import('../src/studio/camera-service.ts');

const {
  encodeQrMatrix,
  qrFormatBitsEccL,
  renderQrSvgString,
} = await import('../src/scripts/qr-svg.ts');

const {
  CAMERA_EMBED_PREFIX,
  handleCameraProxyHttp,
  isYawcamProxyPath,
  isYawcamWsPath,
  transformEmbedHtml,
} = await import('../src/studio/camera-proxy.ts');

const {
  listCameraArchive,
  resolveCameraEventImage,
  resolveCameraRecordingFile,
  saveYawcamRetentionPolicy,
} = await import('../src/studio/camera-archive.ts');

const { buildRangedVideoResponse } = await import('../src/studio/camera-recording-api.ts');

// 1. Settings persistence & input validation
const initialSettings = readStoredCameraSettings();
assert.equal(initialSettings.installDir, yawcamDir);
assert.equal(initialSettings.port, 5995);

assert.throws(() => saveCameraSettings({ port: 80 }), /1024 ~ 65535/);
assert.throws(() => saveCameraSettings({ customRemoteUrl: 'javascript:alert(1)' }), /http:\/\/ 或 https:\/\//);
assert.throws(() => saveCameraSettings({ preferredLanIp: 'not-an-ip' }), /IPv4/);

const saved = saveCameraSettings({
  installDir: yawcamDir,
  port: 5995,
  preferredLanIp: '10.33.5.86',
  customRemoteUrl: 'https://cam.example.com',
});
assert.equal(saved.customRemoteUrl, 'https://cam.example.com');
assert.equal(saved.preferredLanIp, '10.33.5.86');

// 2. Yawcam Ai install & config inspection
assert.equal(parseYawcamConfigPort('server:\n  port: 6100\n'), 6100);
writeFileSync(join(dataDir, 'application-config.yml'), 'server:\n  port: 5995\n');
const incomplete = inspectYawcamInstall(yawcamDir, dataDir);
assert.equal(incomplete.ready, false);
assert.match(incomplete.installationError, /jvm\.cfg/);
await assert.rejects(startYawcamService(), /jvm\.cfg/);
await assert.rejects(restartYawcamService(), /jvm\.cfg/);
const jvmConfig = join(yawcamDir, 'jre', 'lib', 'jvm.cfg');
writeFileSync(jvmConfig, '');
assert.equal(inspectYawcamInstall(yawcamDir, dataDir).ready, false);
writeFileSync(jvmConfig, '-server KNOWN\n-client IGNORE\n');
const install = inspectYawcamInstall(yawcamDir, dataDir);
assert.equal(install.ready, true);
assert.equal(install.installationError, null);
assert.equal(install.version, '1.11.1');
assert.equal(install.serviceScriptsExist, true);
assert.equal(install.dataInitialized, true);
assert.equal(install.configPort, 5995);

const logTail = readYawcamLogTail(install.logFilePath, 2);
assert.equal(logTail.lines.length, 2);
assert.ok(logTail.lines[1].includes('5995'));

// 3. Network interface classification (LAN vs VPN vs Virtual/Clash TUN)
const classified = classifyNetworkEndpoints(
  {
    Loopback: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' }],
    Meta: [{ address: '198.18.0.1', netmask: '255.255.255.252', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '198.18.0.1/30' }],
    'vEthernet (Default Switch)': [{ address: '172.28.0.1', netmask: '255.255.240.0', family: 'IPv4', mac: '00:15:5d:00:00:01', internal: false, cidr: '172.28.0.1/20' }],
    Ethernet: [{ address: '10.33.5.86', netmask: '255.255.0.0', family: 'IPv4', mac: 'aa:bb:cc:dd:ee:ff', internal: false, cidr: '10.33.5.86/16' }],
    Tailscale: [{ address: '100.88.12.34', netmask: '255.192.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '100.88.12.34/10' }],
  },
  5995,
  '10.33.5.86',
  'https://cam.example.com',
);
assert.equal(classified.ignoredVirtualInterfaces.length, 2, 'Meta Clash TUN and vEthernet are filtered out of primary endpoints.');
const primaryLan = classified.endpoints.find((e) => e.kind === 'lan' && e.primary);
assert.equal(primaryLan?.url, 'http://10.33.5.86:5995');
const primaryVpn = classified.endpoints.find((e) => e.kind === 'vpn' && e.primary);
assert.equal(primaryVpn?.url, 'http://100.88.12.34:5995');
assert.ok(classified.endpoints.some((e) => e.kind === 'custom' && e.url === 'https://cam.example.com'));

// 4. Live mock Yawcam Ai HTTP probe & snapshot verification
let sendFrameDeny = false;
const mockServer = http.createServer((_req, res) => {
  const headers = { 'Content-Type': 'text/html; charset=utf-8' };
  if (sendFrameDeny) headers['X-Frame-Options'] = 'SAMEORIGIN';
  res.writeHead(200, headers);
  res.end('<html><body>Yawcam Ai Mock</body></html>');
});
await new Promise((resolveListen) => mockServer.listen(0, '127.0.0.1', resolveListen));
const addr = mockServer.address();
assert.ok(addr && typeof addr === 'object');
const mockPort = addr.port;
try {
  writeFileSync(join(dataDir, 'application-config.yml'), `server:\n  port: ${mockPort}\n`);
  const probeOk = await probeYawcamHttp(mockPort);
  assert.equal(probeOk.reachable, true);
  assert.equal(probeOk.status, 200);
  assert.equal(probeOk.iframeAllowed, true);

  sendFrameDeny = true;
  const probeBlocked = await probeYawcamHttp(mockPort);
  assert.equal(probeBlocked.reachable, true);
  assert.equal(probeBlocked.iframeAllowed, false);

  const snap = await buildCameraServiceSnapshot({ forceProbe: true });
  assert.equal(snap.runtime.state, 'running');
  assert.equal(snap.runtime.port, mockPort);
  assert.equal(snap.install.version, '1.11.1');
  assert.equal(snap.logTail.length, 3);
} finally {
  await new Promise((resolveClose) => mockServer.close(resolveClose));
}

// 5. Offline ISO/IEC 18004 QR Code SVG generator verification
const expectedEccLFormatStrings = [
  '111011111000100',
  '111001011110011',
  '111110110101010',
  '111100010011101',
  '110011000101111',
  '110001100011000',
  '110110001000001',
  '110100101110110',
];
for (let mask = 0; mask < 8; mask++) {
  assert.equal(qrFormatBitsEccL(mask).toString(2).padStart(15, '0'), expectedEccLFormatStrings[mask], `ECC-L format bits for mask ${mask} match ISO/IEC 18004.`);
}
const qrV2 = encodeQrMatrix('http://10.33.5.86:5995');
assert.ok(qrV2 && qrV2.version === 2 && qrV2.size === 25);
const qrV6 = encodeQrMatrix('https://camera.example.com/live/stream?token=' + 'a'.repeat(70));
assert.ok(qrV6 && qrV6.version === 6 && qrV6.size === 41);
const svg = renderQrSvgString('http://10.33.5.86:5995');
assert.ok(svg && svg.startsWith('<svg ') && svg.includes('viewBox="0 0 31 31"') && svg.includes('<path d="M'));

// 6. Same-origin reverse proxy path routing & HTML embed transform
assert.equal(isYawcamProxyPath(`${CAMERA_EMBED_PREFIX}/`), true);
assert.equal(isYawcamProxyPath('/api/auth/init'), true);
assert.equal(isYawcamProxyPath('/ws/app-events'), true);
assert.equal(isYawcamProxyPath('/stream/hls/1/hls-stream.m3u8'), true);
assert.equal(isYawcamProxyPath('/vod/dev-1/2026-11-30/video-20261130-101452.webm'), true);
assert.equal(isYawcamProxyPath('/images/stream.jpg'), true);
assert.equal(isYawcamProxyPath('/assets/index-abc.js'), true);
assert.equal(isYawcamProxyPath('/app-env.js'), true);
assert.equal(isYawcamProxyPath('/'), false);
assert.equal(isYawcamProxyPath('/studio/camera.json'), false);
assert.equal(isYawcamProxyPath('/studio/network.json'), false);
assert.equal(isYawcamProxyPath('/records/about.json'), false);
assert.equal(isYawcamProxyPath('/_astro/main.js'), false);
assert.equal(isYawcamWsPath('/ws/app-events'), true);
assert.equal(isYawcamWsPath('/?token=vite-hmr'), false);

const transformed = transformEmbedHtml(
  '<!DOCTYPE html><html><head><title>Yawcam Ai</title><script id="vite-plugin-pwa:register-sw" src="/registerSW.js"></script></head><body></body></html>',
);
assert.equal(transformed.includes('registerSW.js'), false, 'PWA service worker registration is stripped from embedded iframe.');
assert.ok(transformed.includes('history.replaceState') && transformed.includes(CAMERA_EMBED_PREFIX), 'Embed HTML injects pathname normalization shim.');

// 7. VOD WebM proxy respects upstream auth (401) and adds HTTP 206 Partial Content Range support
process.env.WNC_DISABLE_VOD_REPAIR = '1';
const sampleWebm = Buffer.from('0123456789abcdef0123456789abcdef');
const vodUpstream = http.createServer((req, res) => {
  if (req.headers.cookie !== 'accessToken=ok') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end('{"error":"unauthorized"}');
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(sampleWebm.length),
    'Last-Modified': 'Mon, 30 Nov 2026 02:00:00 GMT',
  });
  res.end(req.method === 'HEAD' ? undefined : sampleWebm);
});
await new Promise((resolveListen) => vodUpstream.listen(0, '127.0.0.1', resolveListen));
const vodUpPort = vodUpstream.address().port;
writeFileSync(join(dataDir, 'application-config.yml'), `server:\n  port: ${vodUpPort}\n`);

const proxyFront = http.createServer((req, res) => {
  if (!handleCameraProxyHttp(req, res)) {
    res.writeHead(404);
    res.end('not proxied');
  }
});
await new Promise((resolveListen) => proxyFront.listen(0, '127.0.0.1', resolveListen));
const proxyPort = proxyFront.address().port;
try {
  const unauthRes = await fetch(`http://127.0.0.1:${proxyPort}/vod/dev1/2026-11-30/video-1.webm`);
  assert.equal(unauthRes.status, 401, 'Unauthenticated VOD request receives upstream 401.');

  const rangeRes = await fetch(`http://127.0.0.1:${proxyPort}/vod/dev1/2026-11-30/video-1.webm`, {
    headers: {
      Cookie: 'accessToken=ok',
      Range: 'bytes=4-11',
      'If-Modified-Since': 'Mon, 30 Nov 2026 02:00:00 GMT',
    },
  });
  assert.equal(rangeRes.status, 206, 'Authenticated VOD Range request returns 206 Partial Content even when upstream sends application/octet-stream.');
  assert.equal(rangeRes.headers.get('content-type'), 'video/webm');
  assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(rangeRes.headers.get('cache-control'), 'no-store');
  assert.equal(rangeRes.headers.get('content-range'), `bytes 4-11/${sampleWebm.length}`);
  assert.equal(await rangeRes.text(), '456789ab');

  // Cached hit must still enforce upstream auth via HEAD
  const unauthAfterCache = await fetch(`http://127.0.0.1:${proxyPort}/vod/dev1/2026-11-30/video-1.webm`);
  assert.equal(unauthAfterCache.status, 401, 'Cached VOD segment still enforces upstream auth on every request.');
} finally {
  await new Promise((resolveClose) => proxyFront.close(resolveClose));
  await new Promise((resolveClose) => vodUpstream.close(resolveClose));
}

// 8. Continuous recording archive indexer, path traversal guard, and HTTP 206 Range response builder
const videoRoot = join(temporary.path, 'videos');
const devId = 'dev-lab308';
const dayDir = join(videoRoot, devId, '2026-11-30');
mkdirSync(dayDir, { recursive: true });
writeFileSync(join(dataDir, 'yawcam-settings.json'), JSON.stringify({
  storage: { videoLocation: videoRoot },
  globalCleaner: { useMaxVideoDays: true, maxVideoDays: 30, useMaxVideoSize: true, maxVideoSizeInGB: 50 },
  deviceMap: {
    [devId]: {
      id: devId,
      name: 'Lab308',
      webcamFormat: 'mjpeg',
      webcamResolution: '1920x1080',
      webcamFps: '30',
      usedStorageInBytes: 600_000,
      recorder: { enabled: true, recorderType: 'ALWAYS', encoding: 'VP9' },
      cleaner: { type: 'GLOBAL' },
    },
  },
}));
const fakeClip = Buffer.alloc(300_000, 0x41);
writeFileSync(join(dayDir, 'video-20261130-101500.webm'), fakeClip);
writeFileSync(join(dayDir, 'video-20261130-101510.webm'), fakeClip);
writeFileSync(join(dayDir, 'video-20261130-101520.webm'), fakeClip);
writeFileSync(join(dayDir, 'video-20261130-101530.webm'), Buffer.alloc(0)); // 0-byte active file must be skipped

// Add a second day of recordings + rotated daily log to verify multi-day archive indexing
const day2Dir = join(videoRoot, devId, '2026-12-01');
mkdirSync(day2Dir, { recursive: true });
writeFileSync(join(day2Dir, 'video-20261201-080000.webm'), fakeClip);
writeFileSync(join(day2Dir, 'video-20261201-080010.webm'), fakeClip);

// Add matching AI detection event snapshots across both days + rotated daily log + active yawcam.log
const eventsDevDir = join(dataDir, 'events', devId);
mkdirSync(eventsDevDir, { recursive: true });
const eventImgPath = join(eventsDevDir, 'image-33.jpg');
writeFileSync(eventImgPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
const eventMtime = new Date(2026, 10, 30, 10, 15, 12);
utimesSync(eventImgPath, eventMtime, eventMtime);
const eventImg2Path = join(eventsDevDir, 'image-99.jpg');
writeFileSync(eventImg2Path, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
const eventMtime2 = new Date(2026, 11, 1, 8, 0, 6);
utimesSync(eventImg2Path, eventMtime2, eventMtime2);

writeFileSync(join(dataDir, 'logs', 'yawcam-2026-11-30-1.log'), [
  '2026-11-30 00:45:00 INFO Starting Yawcam Ai 1.11.1',
  '2026-11-30 10:15:11.788 [DetectorThread [Lab308]] INFO  com.yawcam.ai.detector.DetectorThread - Lab308: Motion detector triggered!',
  '2026-11-30 10:15:29.535 [DetectorThread [Lab308]] INFO  com.yawcam.ai.detector.DetectorThread - Lab308: Motion detector not triggered any more!',
].join('\n'));
writeFileSync(join(dataDir, 'logs', 'yawcam.log'), [
  '2026-12-01 08:00:05.100 [DetectorThread [Lab308]] INFO  com.yawcam.ai.detector.DetectorThread - Lab308: Motion detector triggered!',
  '2026-12-01 08:00:27.400 [DetectorThread [Lab308]] INFO  com.yawcam.ai.detector.DetectorThread - Lab308: Motion detector not triggered any more!',
].join('\n'));

const archiveLatest = listCameraArchive({ dataDir, nowMs: Date.now() + 10_000 });
assert.equal(archiveLatest.selectedDeviceId, devId);
assert.equal(archiveLatest.selectedDate, '2026-12-01', 'Defaults to newest recorded date.');
assert.equal(archiveLatest.dates.length, 2, 'Indexes all available recorded dates.');
assert.equal(archiveLatest.dates[0].date, '2026-12-01');
assert.equal(archiveLatest.dates[0].eventCount, 1);
assert.equal(archiveLatest.dates[0].spans.length, 1);
assert.equal(archiveLatest.dates[1].date, '2026-11-30');
assert.equal(archiveLatest.dates[1].eventCount, 1);
assert.equal(archiveLatest.dates[1].spans.length, 1);
assert.equal(archiveLatest.allEvents.length, 2, 'Aggregates detected events chronologically across all recorded dates.');
assert.equal(archiveLatest.allEvents[0].date, '2026-11-30');
assert.equal(archiveLatest.allEvents[0].durationSec, 18, 'Matches historical day event duration from rotated yawcam-YYYY-MM-DD-*.log.');
assert.equal(archiveLatest.allEvents[1].date, '2026-12-01');
assert.equal(archiveLatest.allEvents[1].durationSec, 22, 'Matches active day event duration from yawcam.log.');
assert.equal(archiveLatest.totalSegmentCount, 6);
assert.ok(archiveLatest.totalCoveredSeconds >= 50);

const archive = listCameraArchive({ dataDir, date: '2026-11-30', nowMs: Date.now() + 10_000 });
assert.equal(archive.selectedDeviceId, devId);
assert.equal(archive.selectedDate, '2026-11-30');
assert.equal(archive.segments.length, 3, 'Skips 0-byte incomplete segment and indexes 3 finished segments.');
assert.equal(archive.spans.length, 1, 'Merges contiguous 10s segments into 1 timeline span.');
assert.equal(archive.hours[10].segmentCount, 3);
assert.equal(archive.maxVideoDays, 30);
assert.equal(archive.maxVideoSizeGb, 50);
assert.equal(archive.events.length, 1, 'Indexes on-disk event snapshot paired with rotated log trigger duration.');
assert.equal(archive.events[0].id, '33');
assert.equal(archive.events[0].startLabel, '10:15:11');
assert.equal(archive.events[0].durationSec, 18);
assert.equal(archive.events[0].imageFile, 'image-33.jpg');
assert.equal(archive.retentionPolicy.maxVideoDays, 30);
assert.equal(archive.retentionPolicy.maxVideoSizeGb, 50);

// 9. Storage retention policy validation & atomic update
assert.throws(() => saveYawcamRetentionPolicy({ maxVideoDays: 0 }, dataDir), /1 ~ 365/);
assert.throws(() => saveYawcamRetentionPolicy({ maxVideoSizeGb: 2 }, dataDir), /5 ~ 4000/);
assert.throws(() => saveYawcamRetentionPolicy({ useMaxVideoDays: false, useMaxVideoSize: false }, dataDir), /至少启用/);
const updatedPol = saveYawcamRetentionPolicy({
  useMaxVideoDays: true,
  maxVideoDays: 7,
  useMaxVideoSize: true,
  maxVideoSizeGb: 150,
  deleteRelatedEvent: true,
}, dataDir);
assert.equal(updatedPol.maxVideoDays, 7);
assert.equal(updatedPol.maxVideoSizeGb, 150);
const archiveAfterPolicy = listCameraArchive({ dataDir, nowMs: Date.now() + 10_000 });
assert.equal(archiveAfterPolicy.maxVideoDays, 7);
assert.equal(archiveAfterPolicy.maxVideoSizeGb, 150);
assert.equal(archiveAfterPolicy.retentionPolicy.maxVideoDays, 7);
assert.equal(archiveAfterPolicy.retentionPolicy.maxVideoSizeGb, 150);

assert.ok(resolveCameraRecordingFile({ deviceId: devId, date: '2026-11-30', file: 'video-20261130-101500.webm', dataDir }));
assert.equal(resolveCameraRecordingFile({ deviceId: '../evil', date: '2026-11-30', file: 'video-20261130-101500.webm', dataDir }), null, 'Rejects path traversal in deviceId.');
assert.equal(resolveCameraRecordingFile({ deviceId: devId, date: '2026-11-30', file: '../secret.webm', dataDir }), null, 'Rejects path traversal in filename.');

const resolvedEventImg = resolveCameraEventImage({ deviceId: devId, file: 'image-33.jpg', dataDir });
assert.ok(resolvedEventImg && resolvedEventImg.contentType === 'image/jpeg');
assert.equal(resolveCameraEventImage({ deviceId: '../evil', file: 'image-33.jpg', dataDir }), null, 'Rejects path traversal in event deviceId.');
assert.equal(resolveCameraEventImage({ deviceId: devId, file: '../secret.jpg', dataDir }), null, 'Rejects path traversal in event filename.');
assert.equal(resolveCameraEventImage({ deviceId: devId, file: 'not-an-event.txt', dataDir }), null, 'Rejects invalid event image filename.');

const rangedResp = buildRangedVideoResponse(
  new Request('http://127.0.0.1:4321/studio/camera-recording', { headers: { Range: 'bytes=0-15' } }),
  Buffer.from('abcdefghijklmnopqrstuvwxyz'),
  'video/webm',
  { repaired: true },
);
assert.equal(rangedResp.status, 206);
assert.equal(rangedResp.headers.get('content-range'), 'bytes 0-15/26');
assert.equal(rangedResp.headers.get('x-wnc-vod-repair'), 'tv-range');
assert.equal(await rangedResp.text(), 'abcdefghijklmnop');

console.log('Camera tests passed: settings validation, Yawcam Ai install & config inspection, LAN/VPN/virtual adapter filtering, HTTP/iframe probe, same-origin proxy rules, continuous recording archive, and ISO/IEC 18004 offline QR SVG.');
