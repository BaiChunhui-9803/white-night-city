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
  installationError: string | null;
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

export interface CameraArchiveDevice {
  id: string;
  name: string;
  recorderType: string;
  encoding: string;
  webcamFormat: string;
  resolution: string;
  fps: string;
  usedStorageBytes: number;
  maxVideoDays: number | null;
  maxVideoSizeGb: number | null;
}

export interface CameraArchiveDateSpan {
  startSec: number;
  endSec: number;
}

export interface CameraArchiveDateEntry {
  date: string;
  segmentCount: number;
  coveredSeconds: number;
  eventCount: number;
  firstSec: number | null;
  lastSec: number | null;
  spans: CameraArchiveDateSpan[];
}

export interface CameraArchiveSegment {
  file: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  startLabel: string;
  sizeBytes: number;
  ext: 'webm' | 'mp4';
}

export interface CameraArchiveSpan {
  startSec: number;
  endSec: number;
  segmentCount: number;
  firstIndex: number;
  lastIndex: number;
}

export interface CameraArchiveHourBucket {
  hour: number;
  segmentCount: number;
  totalBytes: number;
  firstIndex: number;
}

export interface CameraArchiveEvent {
  id: string;
  imageFile: string;
  date: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  startLabel: string;
  detections: string[];
  imageUrl: string;
}

export interface CameraRetentionPolicy {
  useMaxVideoDays: boolean;
  maxVideoDays: number;
  useMaxVideoSize: boolean;
  maxVideoSizeGb: number;
  deleteRelatedEvent: boolean;
  deleteRelatedVideo: boolean;
}

export interface CameraArchiveSnapshot {
  generatedAt: number;
  videoLocation: string;
  videoLocationExists: boolean;
  devices: CameraArchiveDevice[];
  selectedDeviceId: string;
  selectedDeviceName: string;
  dates: CameraArchiveDateEntry[];
  selectedDate: string;
  segments: CameraArchiveSegment[];
  spans: CameraArchiveSpan[];
  hours: CameraArchiveHourBucket[];
  events: CameraArchiveEvent[];
  allEvents: CameraArchiveEvent[];
  dayTotalBytes: number;
  dayCoveredSeconds: number;
  totalSegmentCount: number;
  totalCoveredSeconds: number;
  estimatedDailyBytes: number;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  retentionPolicy: CameraRetentionPolicy;
  maxVideoDays: number | null;
  maxVideoSizeGb: number | null;
  usedStorageBytes: number;
  recorderType: string;
}
