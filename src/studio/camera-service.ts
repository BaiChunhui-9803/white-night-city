import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync, renameSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { contentDirectory } from '../db/content.ts';
import type {
  CameraAccessEndpoint,
  CameraDeviceInfo,
  CameraServiceSnapshot,
  CameraServiceState,
  CameraSettings,
  RemoteToolsStatus,
  YawcamInstallStatus,
  YawcamRuntimeStatus,
} from '../data/camera-types.ts';

const execFileAsync = promisify(execFile);

export const DEFAULT_YAWCAM_DIR = 'D:\\Tool\\yawcam-ai\\yawcam-ai';
export const DEFAULT_YAWCAM_PORT = 5995;

export class CameraInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface StoredCameraState extends CameraSettings {
  lastActionAt?: number;
}

const LOGON_REG_PATH = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const LOGON_REG_NAME = 'YawcamAiBackground';

let lastLaunchRequestedAt = 0;
let launchFailure: { installDir: string; message: string; at: number } | null = null;
let lastAutoEnsureAt = 0;
let manuallyStopped = false;
let cachedHardware: {
  at: number;
  cameras: CameraDeviceInfo[];
  svcInstalled: boolean;
  svcStatus: string | null;
  logonAutostart: boolean;
  tailscale: boolean;
  easytier: boolean;
} | null = null;
let hardwareProbeInflight: Promise<void> | null = null;
let cachedProcess: { at: number; pid: number | null; memoryBytes: number | null; startedAt: string | null } | null = null;
let processProbeInflight: Promise<void> | null = null;

function settingsFilePath(): string {
  return join(contentDirectory(), 'camera-service.json');
}

export function resolveYawcamDataDir(): string {
  const override = process.env.WNC_YAWCAM_DATA_DIR?.trim();
  if (override) return resolve(override);
  return join(homedir(), '.yawcam-ai');
}

export function readStoredCameraSettings(): StoredCameraState {
  const envDir = process.env.WNC_YAWCAM_DIR?.trim();
  const fallback: StoredCameraState = {
    installDir: envDir || DEFAULT_YAWCAM_DIR,
    port: DEFAULT_YAWCAM_PORT,
    customRemoteUrl: '',
    preferredLanIp: '',
    autoStart: true,
  };
  try {
    const raw = readFileSync(settingsFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredCameraState>;
    const installDir = typeof parsed.installDir === 'string' && parsed.installDir.trim()
      ? parsed.installDir.trim()
      : fallback.installDir;
    const portNum = typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port >= 1024 && parsed.port <= 65535
      ? parsed.port
      : fallback.port;
    const customRemoteUrl = typeof parsed.customRemoteUrl === 'string' ? parsed.customRemoteUrl.trim() : '';
    const preferredLanIp = typeof parsed.preferredLanIp === 'string' ? parsed.preferredLanIp.trim() : '';
    const autoStart = typeof parsed.autoStart === 'boolean' ? parsed.autoStart : true;
    const lastActionAt = typeof parsed.lastActionAt === 'number' && Number.isFinite(parsed.lastActionAt)
      ? parsed.lastActionAt
      : undefined;
    return { installDir, port: portNum, customRemoteUrl, preferredLanIp, autoStart, lastActionAt };
  } catch {
    return fallback;
  }
}

function writeStoredCameraSettings(next: StoredCameraState): StoredCameraState {
  const dir = contentDirectory();
  mkdirSync(dir, { recursive: true });
  const target = settingsFilePath();
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  renameSync(tmp, target);
  return next;
}

export function isAllowedRemoteUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function saveCameraSettings(input: {
  installDir?: unknown;
  port?: unknown;
  customRemoteUrl?: unknown;
  preferredLanIp?: unknown;
  autoStart?: unknown;
}): CameraSettings {
  const current = readStoredCameraSettings();
  let installDir = current.installDir;
  if (typeof input.installDir === 'string') {
    const trimmed = input.installDir.trim();
    if (!trimmed) {
      installDir = DEFAULT_YAWCAM_DIR;
    } else if (trimmed.length > 260 || /[\r\n\0"<>|]/.test(trimmed)) {
      throw new CameraInputError('请输入合法的本地 Yawcam Ai 安装目录路径。');
    } else {
      installDir = trimmed;
    }
  }

  let port = current.port;
  if (input.port !== undefined && input.port !== null && input.port !== '') {
    const parsedPort = typeof input.port === 'number' ? input.port : Number.parseInt(String(input.port), 10);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      throw new CameraInputError('端口号需为 1024 ~ 65535 之间的整数（Yawcam Ai 默认 5995）。');
    }
    port = parsedPort;
  }

  let customRemoteUrl = current.customRemoteUrl;
  if (typeof input.customRemoteUrl === 'string') {
    const trimmed = input.customRemoteUrl.trim();
    if (trimmed && (!isAllowedRemoteUrl(trimmed) || trimmed.length > 240)) {
      throw new CameraInputError('自定义远程访问地址需为合法的 http:// 或 https:// 网址。');
    }
    customRemoteUrl = trimmed;
  }

  let preferredLanIp = current.preferredLanIp;
  if (typeof input.preferredLanIp === 'string') {
    const trimmed = input.preferredLanIp.trim();
    if (trimmed && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(trimmed)) {
      throw new CameraInputError('局域网 IP 需为合法的 IPv4 地址（留空自动识别）。');
    }
    preferredLanIp = trimmed;
  }

  const autoStart = typeof input.autoStart === 'boolean' ? input.autoStart : current.autoStart;

  const saved = writeStoredCameraSettings({
    installDir,
    port,
    customRemoteUrl,
    preferredLanIp,
    autoStart,
    lastActionAt: Date.now(),
  });
  return {
    installDir: saved.installDir,
    port: saved.port,
    customRemoteUrl: saved.customRemoteUrl,
    preferredLanIp: saved.preferredLanIp,
    autoStart: saved.autoStart,
  };
}

export function parseYawcamConfigPort(configContent: string): number | null {
  const m = configContent.match(/^\s*port\s*:\s*(\d{2,5})\b/m);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function usableFile(path: string): boolean {
  try {
    const file = statSync(path);
    return file.isFile() && file.size > 0;
  } catch {
    return false;
  }
}

export function inspectYawcamInstall(installDir: string, dataDir = resolveYawcamDataDir()): YawcamInstallStatus {
  const resolvedDir = resolve(installDir || DEFAULT_YAWCAM_DIR);
  const dirExists = existsSync(resolvedDir);
  const jarPath = join(resolvedDir, 'yawcam-ai.jar');
  const javaPath = join(resolvedDir, 'jre', 'bin', 'java.exe');
  const javawPath = join(resolvedDir, 'jre', 'bin', 'javaw.exe');
  const versionPath = join(resolvedDir, 'version.txt');
  const batPath = join(resolvedDir, 'YawcamAi.bat');
  const consoleBatPath = join(resolvedDir, 'YawcamAi-console.bat');
  const serviceInstallBatPath = join(resolvedDir, 'service', 'service-install.bat');
  const changePortBatPath = join(resolvedDir, 'script', 'change-port-number.bat');

  const jarExists = dirExists && usableFile(jarPath);
  const javaExists = dirExists && usableFile(javaPath);
  const javawExists = dirExists && usableFile(javawPath);
  const serviceScriptsExist = dirExists && existsSync(serviceInstallBatPath);
  // A partial JRE can still contain the executable and DLLs that Windows had locked.
  const runtimeFiles = ['jre/lib/jvm.cfg', 'jre/lib/modules', 'jre/bin/server/jvm.dll', 'jre/bin/java.dll', 'jre/bin/jli.dll'];
  const missing = runtimeFiles.filter((file) => !usableFile(join(resolvedDir, file)));
  if (!javawExists && !javaExists) missing.push('jre/bin/java.exe 或 javaw.exe');
  let installationError: string | null = null;
  if (!dirExists || !jarExists) {
    installationError = `在 ${resolvedDir} 找不到有效的 yawcam-ai.jar，请检查安装目录。`;
  } else if (missing.length) {
    installationError = `Yawcam Ai 的 Java 运行环境缺少或无法读取 ${missing.join('、')}。请从同版本 Windows 安装包恢复完整的 jre 目录。`;
  }

  let version: string | null = null;
  if (dirExists && existsSync(versionPath)) {
    try {
      const txt = readFileSync(versionPath, 'utf8').trim();
      if (txt) version = txt.slice(0, 32);
    } catch {
      version = null;
    }
  }

  const configFilePath = join(dataDir, 'application-config.yml');
  const logFilePath = join(dataDir, 'logs', 'yawcam.log');
  const dataInitialized = existsSync(dataDir) && (existsSync(configFilePath) || existsSync(join(dataDir, 'database')) || existsSync(logFilePath));

  let configPort: number | null = null;
  if (existsSync(configFilePath)) {
    try {
      configPort = parseYawcamConfigPort(readFileSync(configFilePath, 'utf8'));
    } catch {
      configPort = null;
    }
  }

  return {
    installDir: resolvedDir,
    dirExists,
    jarExists,
    javaExists,
    javawExists,
    serviceScriptsExist,
    ready: !installationError,
    installationError,
    version,
    dataDir,
    dataInitialized,
    configFilePath,
    configPort,
    logFilePath,
    batPath,
    consoleBatPath,
    serviceInstallBatPath,
    changePortBatPath,
  };
}

export function readYawcamLogTail(logFilePath: string, maxLines = 80): { lines: string[]; updatedAt: number | null } {
  if (!existsSync(logFilePath)) return { lines: [], updatedAt: null };
  try {
    const st = statSync(logFilePath);
    const maxBytes = 32 * 1024;
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    if (len <= 0) return { lines: [], updatedAt: st.mtimeMs };
    const buf = Buffer.alloc(len);
    const fd = openSync(logFilePath, 'r');
    try {
      readSync(fd, buf, 0, len, start);
    } finally {
      closeSync(fd);
    }
    const text = buf.toString('utf8').replace(/\r\n/g, '\n');
    const allLines = text.split('\n');
    if (start > 0 && allLines.length > 1) allLines.shift(); // Drop partial first line
    const nonEmpty = allLines.filter((line) => line.length > 0);
    return {
      lines: nonEmpty.slice(-maxLines),
      updatedAt: st.mtimeMs,
    };
  } catch {
    return { lines: [], updatedAt: null };
  }
}

export function readLatestCameraTimestamp(): number | null {
  try {
    const settings = readStoredCameraSettings();
    const dataDir = resolveYawcamDataDir();
    const logPath = join(dataDir, 'logs', 'yawcam.log');
    const candidates: number[] = [];
    if (typeof settings.lastActionAt === 'number' && settings.lastActionAt > 0) candidates.push(settings.lastActionAt);
    if (existsSync(logPath)) {
      const mtime = statSync(logPath).mtimeMs;
      if (Number.isFinite(mtime) && mtime > 0) candidates.push(mtime);
    }
    return candidates.length > 0 ? Math.max(...candidates) : null;
  } catch {
    return null;
  }
}

const VPN_IFACE_RE = /tailscale|easytier|zerotier|wireguard|\bwg\d/i;
const VIRTUAL_IFACE_RE = /^meta$|vethernet|hyper-v|\bwsl\b|docker|vmware|virtualbox|vbox|loopback|clash|mihomo|utun|teredo|isatap/i;

function isCgnatVpnIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isFakeIpRange(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

export function classifyNetworkEndpoints(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  port: number,
  preferredLanIp = '',
  customRemoteUrl = '',
): { endpoints: CameraAccessEndpoint[]; ignoredVirtualInterfaces: string[] } {
  const lanList: CameraAccessEndpoint[] = [];
  const vpnList: CameraAccessEndpoint[] = [];
  const ignoredVirtualInterfaces: string[] = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal) continue;
      const family = String(info.family);
      if (family !== 'IPv4' && family !== '4') continue;
      const ip = info.address.trim();
      if (!ip || ip.startsWith('127.') || ip.startsWith('169.254.')) continue;

      if (VPN_IFACE_RE.test(name) || isCgnatVpnIp(ip)) {
        const vpnLabel = /tailscale/i.test(name)
          ? 'Tailscale 异地组网'
          : /easytier/i.test(name)
            ? 'EasyTier 异地组网'
            : /zerotier/i.test(name)
              ? 'ZeroTier 异地组网'
              : '异地组网 (VPN)';
        vpnList.push({
          kind: 'vpn',
          label: vpnLabel,
          interfaceName: name,
          ip,
          url: `http://${ip}:${port}`,
          primary: false,
          note: '外网手机连接同一异地组网后即可免公网端口映射直接打开。',
        });
        continue;
      }

      if (VIRTUAL_IFACE_RE.test(name) || isFakeIpRange(ip)) {
        ignoredVirtualInterfaces.push(`${name} (${ip})`);
        continue;
      }

      lanList.push({
        kind: 'lan',
        label: /wi-?fi|wlan/i.test(name) ? '局域网 (Wi-Fi)' : '局域网 (以太网)',
        interfaceName: name,
        ip,
        url: `http://${ip}:${port}`,
        primary: false,
        note: '手机连接同一路由器 Wi-Fi 时扫码或输入该地址即可查看画面，可添加到主屏幕当 PWA 使用。',
      });
    }
  }

  // Pick primary LAN interface (preferred IP > Wi-Fi/Ethernet > first)
  lanList.sort((a, b) => {
    const aPref = preferredLanIp && a.ip === preferredLanIp ? 0 : 1;
    const bPref = preferredLanIp && b.ip === preferredLanIp ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    const aPhys = /ethernet|wi-?fi|wlan|以太网/i.test(a.interfaceName) ? 0 : 1;
    const bPhys = /ethernet|wi-?fi|wlan|以太网/i.test(b.interfaceName) ? 0 : 1;
    return aPhys - bPhys || a.interfaceName.localeCompare(b.interfaceName);
  });
  if (lanList.length > 0) lanList[0].primary = true;
  if (vpnList.length > 0) vpnList[0].primary = true;

  const endpoints: CameraAccessEndpoint[] = [
    {
      kind: 'local',
      label: '本机控制台',
      interfaceName: 'Loopback',
      ip: '127.0.0.1',
      url: `http://127.0.0.1:${port}`,
      primary: true,
      note: '仅本机浏览器及 White Night City 控制台内嵌访问。',
    },
    ...lanList,
    ...vpnList,
  ];

  const custom = customRemoteUrl.trim();
  if (custom && isAllowedRemoteUrl(custom)) {
    endpoints.push({
      kind: 'custom',
      label: '自定义远程地址',
      interfaceName: 'Custom',
      ip: '',
      url: custom,
      primary: true,
      note: '手动配置的 Tailscale / EasyTier / frp 远程访问地址。',
    });
  }

  return { endpoints, ignoredVirtualInterfaces };
}

export async function probeYawcamHttp(port: number): Promise<{
  reachable: boolean;
  status: number | null;
  latencyMs: number | null;
  iframeAllowed: boolean;
  iframeNote: string;
  error: string | null;
}> {
  const started = Date.now();
  return new Promise((resolvePromise) => {
    let settled = false;
    const done = (result: {
      reachable: boolean;
      status: number | null;
      latencyMs: number | null;
      iframeAllowed: boolean;
      iframeNote: string;
      error: string | null;
    }) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/',
        method: 'GET',
        timeout: 2500,
        headers: { Connection: 'close' },
      },
      (res) => {
        const latencyMs = Math.max(1, Date.now() - started);
        const xfoRaw = res.headers['x-frame-options'];
        const xfo = (Array.isArray(xfoRaw) ? xfoRaw[0] : (xfoRaw ?? '')).trim().toUpperCase();
        const cspRaw = res.headers['content-security-policy'];
        const csp = (Array.isArray(cspRaw) ? cspRaw.join('; ') : (cspRaw ?? '')).trim();
        const frameAncestorsMatch = csp.match(/frame-ancestors\s+([^;]+)/i);
        const frameAncestors = frameAncestorsMatch ? frameAncestorsMatch[1].trim().toLowerCase() : '';

        let iframeAllowed = true;
        let iframeNote = '支持在 White Night City 页面内直接嵌入显示，也可随时独立新标签打开。';
        if (xfo === 'DENY' || xfo === 'SAMEORIGIN') {
          iframeAllowed = false;
          iframeNote = `Yawcam Ai 响应头设置了 X-Frame-Options: ${xfo}，已通过 White Night City 同源代理直接打通内嵌。`;
        } else if (frameAncestors && (frameAncestors.includes("'none'") || (frameAncestors.includes("'self'") && !frameAncestors.includes('127.0.0.1:4321')))) {
          iframeAllowed = false;
          iframeNote = `Yawcam Ai 响应头设置了 CSP frame-ancestors (${frameAncestors})，已通过同源代理处理。`;
        }
        res.resume();
        done({
          reachable: true,
          status: res.statusCode ?? 200,
          latencyMs,
          iframeAllowed,
          iframeNote,
          error: null,
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('HTTP probe timeout'));
    });
    req.on('error', (error) => {
      done({
        reachable: false,
        status: null,
        latencyMs: null,
        iframeAllowed: true,
        iframeNote: '',
        error: error instanceof Error ? error.message : 'Connection refused',
      });
    });
    req.end();
  });
}

async function runPowerShellJson(script: string, timeoutMs = 8000): Promise<unknown> {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 },
  );
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  return JSON.parse(trimmed);
}

const EMPTY_HARDWARE = {
  cameras: [] as CameraDeviceInfo[],
  svcInstalled: false,
  svcStatus: null as string | null,
  logonAutostart: false,
  tailscale: false,
  easytier: false,
};

async function probeHardwareAndService(force = false): Promise<{
  cameras: CameraDeviceInfo[];
  svcInstalled: boolean;
  svcStatus: string | null;
  logonAutostart: boolean;
  tailscale: boolean;
  easytier: boolean;
}> {
  if (process.env.WNC_DISABLE_CAMERA_PROBE === '1' || process.platform !== 'win32') {
    return EMPTY_HARDWARE;
  }
  const now = Date.now();
  if (!force && cachedHardware && now - cachedHardware.at < 300_000) {
    return cachedHardware;
  }
  try {
    const raw = await runPowerShellJson(`
      $cams = @(Get-PnpDevice -Class Camera -ErrorAction SilentlyContinue | ForEach-Object {
        [PSCustomObject]@{ FriendlyName = [string]$_.FriendlyName; InstanceId = [string]$_.InstanceId; Status = [string]$_.Status; Class = [string]$_.Class }
      })
      $svc = Get-Service -Name 'Yawcam Ai' -ErrorAction SilentlyContinue
      $runVal = $null
      try { $runVal = (Get-ItemProperty -Path '${LOGON_REG_PATH}' -Name '${LOGON_REG_NAME}' -ErrorAction Stop).'${LOGON_REG_NAME}' } catch {}
      $ts = [bool](Get-Command tailscale -ErrorAction SilentlyContinue)
      $et = [bool](Get-Command easytier-cli, easytier-core -ErrorAction SilentlyContinue)
      [PSCustomObject]@{
        cameras = $cams
        svcInstalled = [bool]($null -ne $svc)
        svcStatus = if ($null -ne $svc) { [string]$svc.Status } else { $null }
        logonAutostart = [bool]($null -ne $runVal -and [string]$runVal -ne '')
        tailscale = $ts
        easytier = $et
      } | ConvertTo-Json -Depth 4 -Compress
    `, 9000) as {
      cameras?: { FriendlyName?: string; InstanceId?: string; Status?: string; Class?: string }[];
      svcInstalled?: boolean;
      svcStatus?: string | null;
      logonAutostart?: boolean;
      tailscale?: boolean;
      easytier?: boolean;
    } | null;

    const cameras: CameraDeviceInfo[] = Array.isArray(raw?.cameras)
      ? raw.cameras
          .filter((c) => c && c.FriendlyName)
          .map((c) => ({
            friendlyName: String(c.FriendlyName),
            instanceId: String(c.InstanceId ?? ''),
            status: String(c.Status ?? 'Unknown'),
            deviceClass: String(c.Class ?? 'Camera'),
          }))
      : [];

    cachedHardware = {
      at: Date.now(),
      cameras,
      svcInstalled: Boolean(raw?.svcInstalled),
      svcStatus: typeof raw?.svcStatus === 'string' ? raw.svcStatus : null,
      logonAutostart: Boolean(raw?.logonAutostart),
      tailscale: Boolean(raw?.tailscale),
      easytier: Boolean(raw?.easytier),
    };
    return cachedHardware;
  } catch {
    return cachedHardware ?? EMPTY_HARDWARE;
  }
}

function getHardwareAndServiceFast(triggerRefresh = false) {
  if (process.env.WNC_DISABLE_CAMERA_PROBE === '1' || process.platform !== 'win32') {
    return EMPTY_HARDWARE;
  }
  const stale = !cachedHardware || Date.now() - cachedHardware.at >= 300_000;
  if ((triggerRefresh || stale) && !hardwareProbeInflight) {
    hardwareProbeInflight = probeHardwareAndService(true)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => { hardwareProbeInflight = null; });
  }
  return cachedHardware ?? EMPTY_HARDWARE;
}

async function probeYawcamProcess(force = false): Promise<{
  pid: number | null;
  memoryBytes: number | null;
  startedAt: string | null;
}> {
  if (process.env.WNC_DISABLE_CAMERA_PROBE === '1' || process.platform !== 'win32') {
    return { pid: null, memoryBytes: null, startedAt: null };
  }
  const now = Date.now();
  if (!force && cachedProcess && now - cachedProcess.at < 30_000) {
    return cachedProcess;
  }
  try {
    const raw = await runPowerShellJson(`
      $p = Get-CimInstance Win32_Process -Filter "(Name = 'javaw.exe' OR Name = 'java.exe') AND CommandLine LIKE '%yawcam-ai.jar%'" -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($null -eq $p) { '{}' } else {
        [PSCustomObject]@{
          pid = [int]$p.ProcessId
          memoryBytes = [int64]$p.WorkingSetSize
          startedAt = if ($p.CreationDate) { $p.CreationDate.ToString('o') } else { $null }
        } | ConvertTo-Json -Compress
      }
    `, 8000) as { pid?: number; memoryBytes?: number; startedAt?: string | null } | null;

    cachedProcess = {
      at: Date.now(),
      pid: typeof raw?.pid === 'number' && raw.pid > 0 ? raw.pid : null,
      memoryBytes: typeof raw?.memoryBytes === 'number' && raw.memoryBytes > 0 ? raw.memoryBytes : null,
      startedAt: typeof raw?.startedAt === 'string' ? raw.startedAt : null,
    };
    return cachedProcess;
  } catch {
    return cachedProcess ?? { pid: null, memoryBytes: null, startedAt: null };
  }
}

function getYawcamProcessFast(triggerRefresh = false) {
  if (process.env.WNC_DISABLE_CAMERA_PROBE === '1' || process.platform !== 'win32') {
    return { pid: null, memoryBytes: null, startedAt: null };
  }
  const stale = !cachedProcess || Date.now() - cachedProcess.at >= 30_000;
  if ((triggerRefresh || stale) && !processProbeInflight) {
    processProbeInflight = probeYawcamProcess(true)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => { processProbeInflight = null; });
  }
  return cachedProcess ?? { pid: null, memoryBytes: null, startedAt: null };
}

export async function setWindowsLogonAutostart(enabled: boolean): Promise<{ ok: boolean; enabled: boolean; message: string }> {
  if (process.platform !== 'win32') {
    throw new CameraInputError('Windows 登录自动启动仅支持在 Windows 主机使用。', 400);
  }
  const settings = readStoredCameraSettings();
  const install = inspectYawcamInstall(settings.installDir);
  if (enabled && install.installationError) throw new CameraInputError(install.installationError);

  const vbsPath = join(install.dataDir, 'yawcam-autostart.vbs');
  if (enabled) {
    mkdirSync(install.dataDir, { recursive: true });
    const javaBin = install.javawExists
      ? join(install.installDir, 'jre', 'bin', 'javaw.exe')
      : join(install.installDir, 'jre', 'bin', 'java.exe');
    const springConfigLocation = `optional:file:${install.dataDir.replace(/\\/g, '/')}/application-config.yml`;
    const escVbs = (s: string) => s.replace(/"/g, '""');
    const cmdLine = `"${javaBin}" --enable-native-access=ALL-UNNAMED --sun-misc-unsafe-memory-access=allow -jar yawcam-ai.jar --spring.config.additional-location=${springConfigLocation} --spring.profiles.active=config`;
    const vbsBody = [
      'Set sh = CreateObject("WScript.Shell")',
      `sh.CurrentDirectory = "${escVbs(install.installDir)}"`,
      `sh.Run "${escVbs(cmdLine)}", 0, False`,
      '',
    ].join('\r\n');
    writeFileSync(vbsPath, vbsBody, 'utf8');

    const regVal = `wscript.exe //B //Nologo "${vbsPath}"`;
    const psVal = regVal.replace(/'/g, "''");
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Set-ItemProperty -Path '${LOGON_REG_PATH}' -Name '${LOGON_REG_NAME}' -Value '${psVal}'`,
      ],
      { timeout: 8000, windowsHide: true },
    );
  } else {
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Remove-ItemProperty -Path '${LOGON_REG_PATH}' -Name '${LOGON_REG_NAME}' -ErrorAction SilentlyContinue`,
      ],
      { timeout: 8000, windowsHide: true },
    );
  }

  if (cachedHardware) {
    cachedHardware = { ...cachedHardware, logonAutostart: enabled, at: Date.now() };
  }
  return {
    ok: true,
    enabled,
    message: enabled
      ? '已开启 Windows 登录自动后台常驻（重启电脑登录后无需打开网页，Yawcam Ai 将自动静默后台运行与录像）。'
      : '已取消 Windows 登录自动后台常驻。',
  };
}

export async function startYawcamService(): Promise<{ ok: boolean; alreadyRunning: boolean; pid: number | null; message: string }> {
  const settings = readStoredCameraSettings();
  const install = inspectYawcamInstall(settings.installDir);
  if (install.installationError) throw new CameraInputError(install.installationError);

  manuallyStopped = false;
  const effectivePort = install.configPort ?? settings.port;
  const httpRes = await probeYawcamHttp(effectivePort);
  if (httpRes.reachable) {
    const procRes = getYawcamProcessFast(true);
    return {
      ok: true,
      alreadyRunning: true,
      pid: procRes.pid,
      message: `Yawcam Ai 已在 http://127.0.0.1:${effectivePort} 运行中。`,
    };
  }
  const procRes = await probeYawcamProcess(true);
  if (procRes.pid !== null) {
    return {
      ok: true,
      alreadyRunning: true,
      pid: procRes.pid,
      message: `Yawcam Ai 进程 (PID ${procRes.pid}) 正在启动初始化，请稍候片刻。`,
    };
  }

  const javaBin = install.javawExists
    ? join(install.installDir, 'jre', 'bin', 'javaw.exe')
    : join(install.installDir, 'jre', 'bin', 'java.exe');
  const springConfigLocation = `optional:file:${install.dataDir.replace(/\\/g, '/')}/application-config.yml`;

  if (install.javaExists) {
    try {
      await execFileAsync(join(install.installDir, 'jre', 'bin', 'java.exe'), ['--version'], {
        cwd: install.installDir, windowsHide: true, timeout: 8000,
      });
    } catch {
      const message = 'Yawcam Ai 自带的 Java 无法启动，请从同版本 Windows 安装包恢复完整的 jre 目录。';
      launchFailure = { installDir: install.installDir, message, at: Date.now() };
      throw new CameraInputError(message, 500);
    }
  }

  const child = spawn(
    javaBin,
    [
      '--enable-native-access=ALL-UNNAMED',
      '--sun-misc-unsafe-memory-access=allow',
      '-jar',
      'yawcam-ai.jar',
      `--spring.config.additional-location=${springConfigLocation}`,
      '--spring.profiles.active=config',
    ],
    {
      cwd: install.installDir,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    },
  );
  try {
    await once(child, 'spawn');
  } catch {
    const message = 'Windows 无法启动 Yawcam Ai，请检查 Java 程序和安装目录的访问权限。';
    launchFailure = { installDir: install.installDir, message, at: Date.now() };
    throw new CameraInputError(message, 500);
  }
  child.unref();
  launchFailure = null;
  const requestedAt = Date.now();
  lastLaunchRequestedAt = requestedAt;
  child.once('exit', (code) => {
    if (cachedProcess?.pid === child.pid) cachedProcess = null;
    if (manuallyStopped || lastLaunchRequestedAt !== requestedAt) return;
    lastLaunchRequestedAt = 0;
    if (Date.now() - requestedAt < 90_000) {
      const message = `Yawcam Ai 在启动时退出（退出码 ${code ?? '未知'}），请查看 ${install.logFilePath}。`;
      launchFailure = { installDir: install.installDir, message, at: Date.now() };
    }
  });
  cachedProcess = { at: Date.now(), pid: child.pid ?? null, memoryBytes: null, startedAt: new Date().toISOString() };
  writeStoredCameraSettings({ ...settings, lastActionAt: lastLaunchRequestedAt });

  return {
    ok: true,
    alreadyRunning: false,
    pid: child.pid ?? null,
    message: install.dataInitialized
      ? `已后台启动 Yawcam Ai（PID ${child.pid ?? '—'}），约 5~15 秒后 http://127.0.0.1:${effectivePort} 就绪。`
      : `已首次启动 Yawcam Ai（PID ${child.pid ?? '—'}），正在初始化 %USERPROFILE%\\.yawcam-ai 配置与数据库（约需 20~40 秒）。`,
  };
}

export async function ensureYawcamBackgroundRunning(): Promise<{ ok: boolean; started: boolean; running: boolean }> {
  if (process.env.WNC_DISABLE_CAMERA_PROBE === '1' || process.platform !== 'win32' || manuallyStopped) {
    return { ok: true, started: false, running: false };
  }
  const now = Date.now();
  if (now - lastAutoEnsureAt < 25_000 || (lastLaunchRequestedAt > 0 && now - lastLaunchRequestedAt < 60_000)) {
    return { ok: true, started: false, running: false };
  }
  const settings = readStoredCameraSettings();
  if (!settings.autoStart) return { ok: true, started: false, running: false };
  const install = inspectYawcamInstall(settings.installDir);
  if (!install.ready) return { ok: false, started: false, running: false };

  lastAutoEnsureAt = now;
  const effectivePort = install.configPort ?? settings.port;
  const httpRes = await probeYawcamHttp(effectivePort);
  if (httpRes.reachable) return { ok: true, started: false, running: true };

  const started = await startYawcamService().catch(() => null);
  return { ok: Boolean(started?.ok), started: Boolean(started && !started.alreadyRunning), running: Boolean(started?.alreadyRunning) };
}

export async function stopYawcamService(): Promise<{ ok: boolean; stoppedPids: number[]; message: string }> {
  manuallyStopped = true;
  const settings = readStoredCameraSettings();
  const hw = await probeHardwareAndService(true);

  if (hw.svcInstalled && hw.svcStatus?.toLowerCase() === 'running') {
    try {
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', "Stop-Service -Name 'Yawcam Ai' -ErrorAction Stop"],
        { timeout: 8000, windowsHide: true },
      );
      lastLaunchRequestedAt = 0;
      cachedProcess = null;
      cachedHardware = null;
      writeStoredCameraSettings({ ...settings, lastActionAt: Date.now() });
      return { ok: true, stoppedPids: [], message: '已停止 Windows 系统服务 "Yawcam Ai"。' };
    } catch {
      throw new CameraInputError('Yawcam Ai 当前以 Windows 系统服务运行，需要管理员权限停止（可右键以管理员运行 service\\service-stop.bat）。', 403);
    }
  }

  const procRes = await probeYawcamProcess(true);
  if (!procRes.pid) {
    lastLaunchRequestedAt = 0;
    return { ok: true, stoppedPids: [], message: '未检测到正在运行的 Yawcam Ai 进程。' };
  }

  try {
    if (process.platform === 'win32') {
      // Tree-kill ensures wedged child ffmpeg grabbers holding the USB camera are released cleanly too.
      try {
        await execFileAsync('taskkill.exe', ['/PID', String(procRes.pid), '/T', '/F'], {
          timeout: 8000,
          windowsHide: true,
        });
      } catch {
        process.kill(procRes.pid);
      }
    } else {
      process.kill(procRes.pid);
    }
  } catch (err) {
    throw new CameraInputError(`无法停止 Yawcam Ai 进程 (PID ${procRes.pid})：${err instanceof Error ? err.message : '未知错误'}`, 500);
  }

  lastLaunchRequestedAt = 0;
  cachedProcess = null;
  writeStoredCameraSettings({ ...settings, lastActionAt: Date.now() });
  return { ok: true, stoppedPids: [procRes.pid], message: `已停止 Yawcam Ai 进程 (PID ${procRes.pid})。` };
}

export async function restartYawcamService(): Promise<{ ok: boolean; pid: number | null; message: string }> {
  const install = inspectYawcamInstall(readStoredCameraSettings().installDir);
  if (install.installationError) throw new CameraInputError(install.installationError);
  await stopYawcamService();
  // Wait briefly for port & lock release (up to 4s)
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const p = await probeYawcamProcess(true);
    if (!p.pid) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  const started = await startYawcamService();
  return { ok: started.ok, pid: started.pid, message: `重启中：${started.message}` };
}

export async function buildCameraServiceSnapshot(options: { forceProbe?: boolean } = {}): Promise<CameraServiceSnapshot> {
  const settings = readStoredCameraSettings();
  const install = inspectYawcamInstall(settings.installDir);
  const effectivePort = install.configPort ?? settings.port;

  // Non-blocking SWR for slow PowerShell probes keeps /studio/camera.json under ~30ms!
  const [httpProbe] = await Promise.all([probeYawcamHttp(effectivePort)]);
  const procProbe = getYawcamProcessFast(Boolean(options.forceProbe));
  const hwProbe = getHardwareAndServiceFast(Boolean(options.forceProbe));

  const lockFilePresent = existsSync(join(install.dataDir, 'yawcam.lock'));
  let startedAt = procProbe.startedAt;
  if (!startedAt) {
    const startTimeFile = join(install.dataDir, 'logs', 'start-time.txt');
    if (existsSync(startTimeFile)) {
      try {
        startedAt = readFileSync(startTimeFile, 'utf8').trim() || null;
      } catch {
        startedAt = null;
      }
    }
  }

  if (httpProbe.reachable || manuallyStopped || launchFailure?.installDir !== install.installDir) launchFailure = null;
  let state: CameraServiceState = 'stopped';
  if (httpProbe.reachable) {
    state = 'running';
  } else if (!install.ready) {
    state = 'missing';
  } else if (procProbe.pid !== null || (Date.now() - lastLaunchRequestedAt < 90_000 && lastLaunchRequestedAt > 0)) {
    state = 'starting';
  } else {
    state = 'stopped';
  }

  // If always-on autoStart is enabled and user didn't manually stop it, automatically wake in background!
  if (
    state === 'stopped'
    && settings.autoStart
    && !manuallyStopped
    && install.ready
    && (!launchFailure || Date.now() - launchFailure.at >= 60_000)
    && process.env.WNC_DISABLE_CAMERA_PROBE !== '1'
    && process.platform === 'win32'
  ) {
    state = 'starting';
    void ensureYawcamBackgroundRunning();
  }

  const runtime: YawcamRuntimeStatus = {
    state,
    port: effectivePort,
    httpReachable: httpProbe.reachable,
    httpStatus: httpProbe.status,
    httpLatencyMs: httpProbe.latencyMs,
    iframeAllowed: httpProbe.iframeAllowed,
    iframeNote: httpProbe.iframeNote,
    pid: procProbe.pid,
    memoryBytes: procProbe.memoryBytes,
    startedAt,
    lockFilePresent,
    windowsServiceInstalled: hwProbe.svcInstalled,
    windowsServiceStatus: hwProbe.svcStatus,
    windowsLogonAutostart: hwProbe.logonAutostart,
    manuallyStopped,
    lastError: install.installationError ?? launchFailure?.message ?? (state === 'stopped' ? null : httpProbe.error),
  };

  const { endpoints, ignoredVirtualInterfaces } = classifyNetworkEndpoints(
    networkInterfaces(),
    effectivePort,
    settings.preferredLanIp,
    settings.customRemoteUrl,
  );

  const remoteTools: RemoteToolsStatus = {
    tailscaleDetected: hwProbe.tailscale || endpoints.some((e) => e.kind === 'vpn' && /tailscale/i.test(e.interfaceName)),
    easytierDetected: hwProbe.easytier || endpoints.some((e) => e.kind === 'vpn' && /easytier/i.test(e.interfaceName)),
    vpnEndpointsCount: endpoints.filter((e) => e.kind === 'vpn').length,
    ignoredVirtualInterfaces,
  };

  const logInfo = readYawcamLogTail(install.logFilePath, 80);

  return {
    generatedAt: Date.now(),
    settings: {
      installDir: settings.installDir,
      port: settings.port,
      customRemoteUrl: settings.customRemoteUrl,
      preferredLanIp: settings.preferredLanIp,
      autoStart: settings.autoStart,
    },
    install,
    runtime,
    cameras: hwProbe.cameras,
    endpoints,
    remoteTools,
    logTail: logInfo.lines,
    logUpdatedAt: logInfo.updatedAt,
  };
}
