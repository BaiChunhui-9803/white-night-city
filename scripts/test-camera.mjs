import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scratch = join(process.cwd(), 'local-content', '.test-tmp');
mkdirSync(scratch, { recursive: true });
using temporary = mkdtempDisposableSync(join(scratch, 'test-camera-'));

const contentDir = join(temporary.path, 'content');
const yawcamDir = join(temporary.path, 'yawcam-ai');
const dataDir = join(temporary.path, 'yawcam-data');
mkdirSync(join(yawcamDir, 'jre', 'bin'), { recursive: true });
mkdirSync(join(yawcamDir, 'service'), { recursive: true });
mkdirSync(join(yawcamDir, 'script'), { recursive: true });
mkdirSync(join(dataDir, 'logs'), { recursive: true });

writeFileSync(join(yawcamDir, 'version.txt'), '1.11.1');
writeFileSync(join(yawcamDir, 'yawcam-ai.jar'), 'mock-jar');
writeFileSync(join(yawcamDir, 'jre', 'bin', 'java.exe'), 'mock-java');
writeFileSync(join(yawcamDir, 'jre', 'bin', 'javaw.exe'), 'mock-javaw');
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
} = await import('../src/studio/camera-service.ts');

const {
  encodeQrMatrix,
  qrFormatBitsEccL,
  renderQrSvgString,
} = await import('../src/scripts/qr-svg.ts');

const {
  CAMERA_EMBED_PREFIX,
  isYawcamProxyPath,
  isYawcamWsPath,
  transformEmbedHtml,
} = await import('../src/studio/camera-proxy.ts');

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
const install = inspectYawcamInstall(yawcamDir, dataDir);
assert.equal(install.ready, true);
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

console.log('Camera tests passed: settings validation, Yawcam Ai install & config inspection, LAN/VPN/virtual adapter filtering, HTTP/iframe probe, same-origin proxy rules, and ISO/IEC 18004 offline QR SVG.');
