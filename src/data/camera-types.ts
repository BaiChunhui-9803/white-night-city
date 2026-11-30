export type CameraServiceState = 'running' | 'starting' | 'stopped' | 'missing';

export interface CameraSettings {
  installDir: string;
  port: number;
  customRemoteUrl: string;
  preferredLanIp: string;
  autoStart: boolean;
}

export interface CameraDeviceInfo {
  friendlyName: string;
  instanceId: string;
  status: string;
  deviceClass: string;
}

export type CameraEndpointKind = 'local' | 'lan' | 'vpn' | 'custom';

export interface CameraAccessEndpoint {
  kind: CameraEndpointKind;
  label: string;
  interfaceName: string;
  ip: string;
  url: string;
  primary: boolean;
  note: string;
}

export interface YawcamInstallStatus {
  installDir: string;
  dirExists: boolean;
  jarExists: boolean;
  javaExists: boolean;
  javawExists: boolean;
  serviceScriptsExist: boolean;
  ready: boolean;
  version: string | null;
  dataDir: string;
  dataInitialized: boolean;
  configFilePath: string;
  configPort: number | null;
  logFilePath: string;
  batPath: string;
  consoleBatPath: string;
  serviceInstallBatPath: string;
  changePortBatPath: string;
}

export interface YawcamRuntimeStatus {
  state: CameraServiceState;
  port: number;
  httpReachable: boolean;
  httpStatus: number | null;
  httpLatencyMs: number | null;
  iframeAllowed: boolean;
  iframeNote: string;
  pid: number | null;
  memoryBytes: number | null;
  startedAt: string | null;
  lockFilePresent: boolean;
  windowsServiceInstalled: boolean;
  windowsServiceStatus: string | null;
  windowsLogonAutostart: boolean;
  manuallyStopped: boolean;
  lastError: string | null;
}

export interface RemoteToolsStatus {
  tailscaleDetected: boolean;
  easytierDetected: boolean;
  vpnEndpointsCount: number;
  ignoredVirtualInterfaces: string[];
}

export interface CameraServiceSnapshot {
  generatedAt: number;
  settings: CameraSettings;
  install: YawcamInstallStatus;
  runtime: YawcamRuntimeStatus;
  cameras: CameraDeviceInfo[];
  endpoints: CameraAccessEndpoint[];
  remoteTools: RemoteToolsStatus;
  logTail: string[];
  logUpdatedAt: number | null;
}
