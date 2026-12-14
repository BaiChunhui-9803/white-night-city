import '../styles/camera.css';
import type {
  CameraAccessEndpoint,
  CameraServiceSnapshot,
} from '../data/camera-types';
import { element } from '../scripts/render-record';
import { renderQrSvgString } from '../scripts/qr-svg';
import { mountCameraPlayback } from './camera-playback-ui';

const ENDPOINT = '/studio/camera.json';
const EMBED_PATH = '/studio/camera-embed/';

type ActiveTab = 'live' | 'playback' | 'manage';

function formatBytes(bytes: number | null): string {
  if (!Number.isFinite(bytes) || bytes === null || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatTime(ms: number | null): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

function pickDefaultEndpoint(endpoints: readonly CameraAccessEndpoint[]): CameraAccessEndpoint | null {
  return endpoints.find((e) => e.kind === 'lan' && e.primary)
    ?? endpoints.find((e) => e.kind === 'vpn' && e.primary)
    ?? endpoints.find((e) => e.kind === 'custom')
    ?? endpoints[0]
    ?? null;
}

export function mountCameraService(root: HTMLElement): () => void {
  const lifetime = new AbortController();
  root.replaceChildren();
  root.classList.add('cam-console');

  let snapshot: CameraServiceSnapshot | null = null;
  let activeTab: ActiveTab = 'live';
  let showSettings = false;
  let showLocalPreview = false;
  let selectedEndpointUrl = '';
  let busy = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveStoppedPolls = 0;
  let feedbackText = '';
  let feedbackTone: 'neutral' | 'ok' | 'warn' | 'error' = 'neutral';

  // Local browser WebRTC preview state (kept independent from Yawcam Ai server)
  let localStream: MediaStream | null = null;
  let localDevices: MediaDeviceInfo[] = [];
  let selectedDeviceId = '';
  let previewQuality: '1080p' | '720p' | '480p' = '1080p';
  let mirrored = false;
  let localPreviewError = '';
  let stopIframeAutoHeight: (() => void) | null = null;
  let liveIframeEl: HTMLIFrameElement | null = null;
  let liveShellEl: HTMLElement | null = null;
  let disposePlayback: (() => void) | null = null;
  let playbackMounted = false;

  function teardownIframeAutoHeight() {
    if (stopIframeAutoHeight) {
      stopIframeAutoHeight();
      stopIframeAutoHeight = null;
    }
  }

  function attachIframeAutoHeight(iframe: HTMLIFrameElement, shell: HTMLElement) {
    teardownIframeAutoHeight();
    let disposed = false;
    let observer: MutationObserver | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let routeTimer: number | null = null;
    let rafId = 0;
    let lastRoute = '';
    const BASE_H = 800;
    const MAX_H = 3200;

    const baseHeight = () => BASE_H;

    const measureOverflow = (doc: Document, win: Window): number => {
      const currentH = iframe.clientHeight || baseHeight();
      const docScroll = Math.max(doc.documentElement?.scrollHeight ?? 0, doc.body?.scrollHeight ?? 0);
      let extra = Math.max(0, docScroll - currentH);

      const rootEl = doc.getElementById('root') ?? doc.body;
      if (rootEl) {
        const candidates = rootEl.querySelectorAll('main, section, [role="tabpanel"], .MuiContainer-root, .MuiBox-root, .MuiPaper-root');
        let scanned = 0;
        for (const node of candidates) {
          if (++scanned > 80) break;
          const el = node as HTMLElement;
          if (!el || el.clientHeight < 120) continue;
          if (el.closest('[role="dialog"], [role="listbox"], .MuiMenu-paper, .MuiPopover-paper')) continue;
          if (el.scrollHeight <= el.clientHeight + 4) continue;
          const style = win.getComputedStyle(el);
          if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
            extra = Math.max(extra, el.scrollHeight - el.clientHeight);
          }
        }
      }
      return extra;
    };

    const syncHeight = () => {
      if (disposed || !iframe.isConnected) return;
      if (document.fullscreenElement === shell) return;
      let doc: Document | null = null;
      let win: Window | null = null;
      try {
        doc = iframe.contentDocument;
        win = iframe.contentWindow;
      } catch {
        return;
      }
      if (!doc || !win) return;

      const routeNow = `${win.location.pathname}${win.location.search}`;
      if (lastRoute && routeNow !== lastRoute) {
        lastRoute = routeNow;
        iframe.style.height = `${baseHeight()}px`;
        window.setTimeout(() => scheduleSync(), 120);
        window.setTimeout(() => scheduleSync(), 380);
        return;
      }
      lastRoute = routeNow;

      const extra = measureOverflow(doc, win);
      if (extra > 2) {
        const currentH = iframe.clientHeight || baseHeight();
        const nextH = Math.min(MAX_H, Math.max(baseHeight(), Math.ceil(currentH + extra + 12)));
        if (nextH > currentH + 2) {
          iframe.style.height = `${nextH}px`;
        }
      }
    };

    const scheduleSync = () => {
      if (disposed || rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        syncHeight();
      });
    };

    const bindDoc = () => {
      if (disposed) return;
      observer?.disconnect();
      resizeObserver?.disconnect();
      iframe.style.height = `${baseHeight()}px`;
      let doc: Document | null = null;
      let win: Window | null = null;
      try {
        doc = iframe.contentDocument;
        win = iframe.contentWindow;
      } catch {
        return;
      }
      if (!doc || !win || !doc.body) return;

      lastRoute = `${win.location.pathname}${win.location.search}`;
      observer = new MutationObserver(() => scheduleSync());
      observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'aria-expanded', 'hidden'] });

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => scheduleSync());
        resizeObserver.observe(doc.body);
        const rootEl = doc.getElementById('root');
        if (rootEl) resizeObserver.observe(rootEl);
      }

      if (routeTimer) window.clearInterval(routeTimer);
      routeTimer = window.setInterval(() => scheduleSync(), 500);
      scheduleSync();
      window.setTimeout(() => scheduleSync(), 350);
    };

    iframe.addEventListener('load', bindDoc);
    stopIframeAutoHeight = () => {
      disposed = true;
      iframe.removeEventListener('load', bindDoc);
      observer?.disconnect();
      resizeObserver?.disconnect();
      if (routeTimer) window.clearInterval(routeTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }

  // 1. Slim Single-Line Top Bar (View-First: camera feed appears immediately below!)
  const liveBar = element('section', 'cam-live-bar');
  const statusGroup = element('div', 'cam-status-group');
  const statusBadge = element('span', 'cam-badge');
  const statusDot = element('i', 'cam-badge-dot');
  const statusLabel = element('span', '', '连接本地常驻监控中…');
  statusBadge.append(statusDot, statusLabel);
  const daemonChip = element('span', 'cam-chip', '后台守护');
  statusGroup.append(statusBadge, daemonChip);

  const navRight = element('div', 'cam-actions');
  const viewTabs = element('div', 'cam-seg-group');
  viewTabs.setAttribute('role', 'tablist');
  viewTabs.setAttribute('aria-label', '监控视图切换');

  const liveTabBtn = element('button', 'cam-seg-btn', '实时监控画面');
  liveTabBtn.type = 'button';
  liveTabBtn.setAttribute('role', 'tab');
  const playbackTabBtn = element('button', 'cam-seg-btn', '连续录像回放');
  playbackTabBtn.type = 'button';
  playbackTabBtn.setAttribute('role', 'tab');
  const manageTabBtn = element('button', 'cam-seg-btn', '服务管理 · 扫码与直通');
  manageTabBtn.type = 'button';
  manageTabBtn.setAttribute('role', 'tab');
  viewTabs.append(liveTabBtn, playbackTabBtn, manageTabBtn);

  const reloadFrameBtn = element('button', 'cam-button cam-button-xs', '刷新画面');
  reloadFrameBtn.type = 'button';
  const fullFrameBtn = element('button', 'cam-button cam-button-xs', '全屏');
  fullFrameBtn.type = 'button';
  const extLink = element('a', 'cam-button cam-button-xs', '独立窗口');
  extLink.href = 'http://127.0.0.1:5995';
  extLink.target = '_blank';
  extLink.rel = 'noopener noreferrer';

  navRight.append(viewTabs, reloadFrameBtn, fullFrameBtn, extLink);
  liveBar.append(statusGroup, navRight);

  // 2. Main Body Container (Live View OR Management View)
  const mainBody = element('div', 'cam-console');
  root.append(liveBar, mainBody);

  function setFeedback(text: string, tone: 'neutral' | 'ok' | 'warn' | 'error' = 'neutral') {
    feedbackText = text;
    feedbackTone = tone;
    const msgEl = mainBody.querySelector<HTMLElement>('[data-cam-feedback]');
    if (msgEl) {
      msgEl.textContent = text;
      msgEl.dataset.tone = tone;
    }
  }

  function stopLocalPreview(rerender = false) {
    if (localStream) {
      for (const track of localStream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      localStream = null;
    }
    if (rerender && activeTab === 'manage') renderManageView();
  }

  async function refreshLocalDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      localDevices = devs.filter((d) => d.kind === 'videoinput');
      if (!selectedDeviceId && localDevices[0]?.deviceId) {
        selectedDeviceId = localDevices[0].deviceId;
      }
    } catch { /* ignore */ }
  }

  function scheduleNextPoll() {
    if (pollTimer) clearTimeout(pollTimer);
    if (lifetime.signal.aborted) return;
    const state = snapshot?.runtime.state;
    // Fast poll while waking up; gentle poll once running so live stream is never disturbed
    const delayMs = state === 'starting' ? 2500 : 12_000;
    pollTimer = setTimeout(() => {
      if (!document.hidden && !busy && !lifetime.signal.aborted) {
        void fetchSnapshot(false);
      } else {
        scheduleNextPoll();
      }
    }, delayMs);
  }

  async function fetchSnapshot(force = false) {
    if (lifetime.signal.aborted) return;
    try {
      const url = force ? `${ENDPOINT}?refresh=1` : ENDPOINT;
      const res = await fetch(url, { signal: lifetime.signal, cache: 'no-store' });
      const data = await res.json() as { snapshot?: CameraServiceSnapshot; error?: string };
      if (lifetime.signal.aborted) return;
      if (!res.ok || !data.snapshot) throw new Error(data.error || '无法读取监控服务状态。');
      snapshot = data.snapshot;
      if (snapshot.runtime.state === 'running') {
        consecutiveStoppedPolls = 0;
      } else {
        consecutiveStoppedPolls++;
      }
      if (!selectedEndpointUrl) {
        selectedEndpointUrl = pickDefaultEndpoint(snapshot.endpoints)?.url ?? '';
      }
      renderAll(false);
    } catch (error) {
      if (!lifetime.signal.aborted) {
        setFeedback(error instanceof Error ? error.message : '读取监控服务状态失败。', 'error');
      }
    } finally {
      scheduleNextPoll();
    }
  }

  async function postAction(payload: Record<string, unknown>) {
    busy = true;
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: lifetime.signal,
      });
      const data = await res.json().catch(() => ({})) as { snapshot?: CameraServiceSnapshot; message?: string; error?: string };
      if (!res.ok) throw new Error(data.error || '操作失败。');
      if (data.snapshot) snapshot = data.snapshot;
      if (data.message) setFeedback(data.message, 'ok');
      renderAll(payload.action === 'start' || payload.action === 'stop' || payload.action === 'restart');
      scheduleNextPoll();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '请求失败。', 'error');
    } finally {
      busy = false;
    }
  }

  function renderTopBar() {
    liveTabBtn.setAttribute('aria-selected', String(activeTab === 'live'));
    liveTabBtn.setAttribute('aria-pressed', String(activeTab === 'live'));
    playbackTabBtn.setAttribute('aria-selected', String(activeTab === 'playback'));
    playbackTabBtn.setAttribute('aria-pressed', String(activeTab === 'playback'));
    manageTabBtn.setAttribute('aria-selected', String(activeTab === 'manage'));
    manageTabBtn.setAttribute('aria-pressed', String(activeTab === 'manage'));

    const isLive = activeTab === 'live';
    reloadFrameBtn.hidden = !isLive;
    fullFrameBtn.hidden = !isLive;

    if (!snapshot) return;
    const { runtime, settings } = snapshot;
    const localUrl = `http://127.0.0.1:${runtime.port}`;
    extLink.href = localUrl;

    if (runtime.state === 'running') {
      statusBadge.dataset.tone = 'ok';
      const lat = runtime.httpLatencyMs ? ` · ${runtime.httpLatencyMs}ms` : '';
      statusLabel.textContent = `监控后台运行中 (:${runtime.port}${lat})`;
    } else if (runtime.state === 'starting') {
      statusBadge.dataset.tone = 'warn';
      statusLabel.textContent = '后台自动唤醒中…';
    } else if (runtime.state === 'missing') {
      statusBadge.dataset.tone = 'error';
      statusLabel.textContent = 'Yawcam Ai 安装不完整';
    } else if (runtime.lastError) {
      statusBadge.dataset.tone = 'error';
      statusLabel.textContent = 'Yawcam Ai 启动失败';
    } else {
      statusBadge.dataset.tone = 'muted';
      statusLabel.textContent = runtime.manuallyStopped ? '已手动暂停' : '后台待唤醒';
    }

    if (runtime.windowsServiceInstalled && runtime.windowsServiceStatus?.toLowerCase() === 'running') {
      daemonChip.textContent = 'Windows 服务常驻';
      daemonChip.dataset.tone = 'ok';
    } else if (runtime.windowsLogonAutostart) {
      daemonChip.textContent = 'Windows 开机常驻已开';
      daemonChip.dataset.tone = 'ok';
    } else if (settings.autoStart) {
      daemonChip.textContent = '随平台自动后台守护';
      daemonChip.dataset.tone = 'ok';
    } else {
      daemonChip.textContent = '按需启动模式';
      daemonChip.dataset.tone = '';
    }
  }

  function renderLiveView() {
    if (!snapshot) return;
    const { runtime, install, logTail } = snapshot;

    // Never tear down an already-mounted live iframe unless service truly stopped for 2+ polls or manually stopped
    if (
      liveIframeEl
      && liveIframeEl.isConnected
      && (runtime.state === 'running' || (!runtime.manuallyStopped && consecutiveStoppedPolls < 2))
    ) {
      return;
    }

    teardownIframeAutoHeight();
    liveIframeEl = null;
    liveShellEl = null;
    mainBody.replaceChildren();

    if (runtime.state === 'running') {
      const shell = element('div', 'cam-frame-shell');
      const iframe = element('iframe', 'cam-iframe');
      iframe.src = EMBED_PATH;
      iframe.title = 'Yawcam Ai 监控画面（后台常驻）';
      iframe.setAttribute('allow', 'camera; microphone; fullscreen');
      shell.append(iframe);
      mainBody.append(shell);
      liveIframeEl = iframe;
      liveShellEl = shell;
      attachIframeAutoHeight(iframe, shell);
      return;
    }

    if (runtime.state === 'starting') {
      const box = element('div', 'cam-launch-panel');
      box.append(
        element('h3', '', '后台监控服务正在自动唤醒…'),
        element('p', 'cam-message', `已自动在后台拉起 Yawcam Ai${runtime.pid ? ` (PID ${runtime.pid})` : ''}，约 5~10 秒后监控画面将自动出现，无需手动点击启动。`),
      );
      if (logTail.length > 0) {
        box.append(element('pre', 'cam-log-box', logTail.slice(-10).join('\n')));
      }
      mainBody.append(box);
      return;
    }

    const panel = element('div', 'cam-launch-panel');
    const head = element('div', 'cam-top-bar');
    head.append(
      element('h3', '', install.ready
        ? (runtime.manuallyStopped ? '监控服务已手动暂停' : '后台监控服务暂未运行')
        : '未检测到完整 Yawcam Ai 安装包'),
    );
    const resumeBtn = element('button', 'cam-button cam-button-primary', runtime.manuallyStopped ? '恢复后台常驻运行' : '立即启动后台运行');
    resumeBtn.type = 'button';
    resumeBtn.disabled = busy || !install.ready;
    resumeBtn.addEventListener('click', () => {
      if (localStream) stopLocalPreview(false);
      void postAction({ action: 'start' });
    });
    head.append(resumeBtn);
    panel.append(head);
    const issue = install.installationError ?? runtime.lastError;
    const detail = element('p', 'cam-message', issue ?? '可在「服务管理」查看自动启动设置。');
    if (issue) detail.dataset.tone = 'error';
    panel.append(detail);
    mainBody.append(panel);
  }

  function renderLocalPreviewSection(): HTMLElement {
    const wrap = element('div', 'cam-subcard');
    const head = element('div', 'cam-top-bar');
    head.append(element('h4', '', '本机 USB 摄像头直通画质测试 & 抓拍'));
    const toggleBtn = element('button', 'cam-button cam-button-xs', showLocalPreview ? '收起直通测试' : '展开直通测试');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', () => {
      showLocalPreview = !showLocalPreview;
      if (!showLocalPreview && localStream) stopLocalPreview(false);
      renderManageView();
    });
    head.append(toggleBtn);
    wrap.append(head);

    if (!showLocalPreview) {
      wrap.append(element('div', 'cam-sub-text', '用于排查镜头对焦/清晰度或直接抓拍未压缩 PNG（注意：Windows 下开启浏览器直通会独占 USB 摄像头，建议测试完关闭）。'));
      return wrap;
    }

    const warn = element(
      'div',
      'cam-notice-warn',
      '注意：Windows 上同一台 USB 摄像头通常只能被一个程序独占打开。切回「实时监控画面」或点击停止后会自动释放占用。',
    );
    wrap.append(warn);

    const toolbar = element('div', 'cam-top-bar');
    const left = element('div', 'cam-actions');

    const devSelect = element('select', 'cam-select');
    devSelect.setAttribute('aria-label', '选择浏览器摄像头设备');
    if (localDevices.length === 0) {
      devSelect.append(element('option', '', '默认摄像头（开启预览后识别名称）'));
    } else {
      for (const [idx, d] of localDevices.entries()) {
        const opt = element('option', '', d.label || `摄像头 #${idx + 1}`);
        opt.value = d.deviceId;
        if (d.deviceId === selectedDeviceId) opt.selected = true;
        devSelect.append(opt);
      }
    }
    devSelect.addEventListener('change', () => { selectedDeviceId = devSelect.value; });

    const resSelect = element('select', 'cam-select');
    resSelect.setAttribute('aria-label', '选择预览清晰度');
    for (const [val, label] of [['1080p', '1080p (1920×1080)'], ['720p', '720p (1280×720)'], ['480p', '480p (640×480)']] as const) {
      const opt = element('option', '', label);
      opt.value = val;
      if (previewQuality === val) opt.selected = true;
      resSelect.append(opt);
    }
    resSelect.addEventListener('change', () => { previewQuality = resSelect.value as '1080p' | '720p' | '480p'; });

    const startPrevBtn = element('button', 'cam-button cam-button-primary', localStream ? '切换/重连预览' : '开启本地画面预览');
    startPrevBtn.type = 'button';
    startPrevBtn.addEventListener('click', () => {
      void (async () => {
        if (!navigator.mediaDevices?.getUserMedia) {
          localPreviewError = '当前浏览器不支持 navigator.mediaDevices.getUserMedia。';
          renderManageView();
          return;
        }
        stopLocalPreview(false);
        localPreviewError = '';
        const dim = previewQuality === '1080p' ? { width: { ideal: 1920 }, height: { ideal: 1080 } }
          : previewQuality === '720p' ? { width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 640 }, height: { ideal: 480 } };
        const videoConstraint: MediaTrackConstraints = selectedDeviceId
          ? { deviceId: { exact: selectedDeviceId }, ...dim }
          : dim;
        try {
          localStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
          await refreshLocalDevices();
          const track = localStream.getVideoTracks()[0];
          const devId = track?.getSettings().deviceId;
          if (devId) selectedDeviceId = devId;
          setFeedback(`已开启本机摄像头直通预览：${track?.label || 'USB Camera'}。`, 'ok');
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          if (name === 'NotReadableError' || name === 'TrackStartError') {
            localPreviewError = '摄像头当前被 Yawcam Ai 或其他程序占用；可先暂停 Yawcam Ai 服务后再开启本机直通。';
          } else if (name === 'NotAllowedError') {
            localPreviewError = '浏览器拒绝了摄像头权限，请在地址栏左侧允许 127.0.0.1:4321 访问摄像头。';
          } else {
            localPreviewError = err instanceof Error ? err.message : '无法打开本机摄像头。';
          }
        }
        renderManageView();
      })();
    });

    const stopPrevBtn = element('button', 'cam-button cam-button-danger', '停止并释放摄像头');
    stopPrevBtn.type = 'button';
    stopPrevBtn.disabled = !localStream;
    stopPrevBtn.addEventListener('click', () => {
      stopLocalPreview(false);
      setFeedback('已释放本地摄像头占用。', 'ok');
      renderManageView();
    });

    left.append(devSelect, resSelect, startPrevBtn, stopPrevBtn);

    const right = element('div', 'cam-actions');
    const mirrorBtn = element('button', 'cam-button', mirrored ? '镜像: 开' : '镜像: 关');
    mirrorBtn.type = 'button';
    mirrorBtn.disabled = !localStream;
    mirrorBtn.addEventListener('click', () => {
      mirrored = !mirrored;
      renderManageView();
    });
    const snapBtn = element('button', 'cam-button', '抓拍 PNG');
    snapBtn.type = 'button';
    snapBtn.disabled = !localStream;
    right.append(mirrorBtn, snapBtn);
    toolbar.append(left, right);
    wrap.append(toolbar);

    if (localPreviewError) {
      const errP = element('p', 'cam-message', localPreviewError);
      errP.dataset.tone = 'error';
      wrap.append(errP);
    }

    const stage = element('div', 'cam-video-stage');
    if (localStream) {
      const video = element('video', 'cam-video');
      video.autoplay = true;
      video.playsInline = true;
      video.muted = true;
      video.dataset.mirrored = String(mirrored);
      video.srcObject = localStream;

      const track = localStream.getVideoTracks()[0];
      const st = track?.getSettings();
      const hud = element('div', 'cam-video-hud',
        `${track?.label || 'USB Camera'} · ${st?.width ?? '?'}×${st?.height ?? '?'}${st?.frameRate ? ` @ ${Math.round(st.frameRate)} fps` : ''}`);
      video.addEventListener('loadedmetadata', () => {
        hud.textContent = `${track?.label || 'USB Camera'} · ${video.videoWidth}×${video.videoHeight}${st?.frameRate ? ` @ ${Math.round(st.frameRate)} fps` : ''}`;
      });
      snapBtn.addEventListener('click', () => {
        if (!video.videoWidth || !video.videoHeight) return;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        if (mirrored) {
          ctx.translate(canvas.width, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(video, 0, 0);
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = `camera-snapshot-${Date.now()}.png`;
        a.click();
        setFeedback(`已抓拍并下载 ${video.videoWidth}×${video.videoHeight} PNG 截图。`, 'ok');
      });
      stage.append(video, hud);
    } else {
      stage.append(element('div', 'cam-video-empty', '点击「开启本地画面预览」可在浏览器中直接测试未压缩画质并抓拍 PNG。'));
    }
    wrap.append(stage);
    return wrap;
  }

  function renderManageView() {
    if (!snapshot) return;
    teardownIframeAutoHeight();
    liveIframeEl = null;
    liveShellEl = null;
    mainBody.replaceChildren();

    const { install, runtime, settings, cameras, endpoints, remoteTools, logTail, logUpdatedAt } = snapshot;

    // 1. Always-On Background Daemon & Lifecycle Control Card
    const daemonCard = element('section', 'cam-card');
    const head = element('div', 'cam-top-bar');
    head.append(element('h3', '', '后台常驻与开机自启管理'));

    const ctrlBtns = element('div', 'cam-actions');
    const startBtn = element('button', 'cam-button cam-button-primary cam-button-xs', runtime.state === 'running' ? '运行中' : '启动服务');
    startBtn.type = 'button';
    startBtn.disabled = busy || !install.ready || runtime.state === 'running' || runtime.state === 'starting';
    startBtn.addEventListener('click', () => {
      if (localStream) stopLocalPreview(false);
      void postAction({ action: 'start' });
    });

    const restartBtn = element('button', 'cam-button cam-button-xs', '重启服务');
    restartBtn.type = 'button';
    restartBtn.disabled = busy || !install.ready || runtime.state === 'stopped';
    restartBtn.addEventListener('click', () => {
      if (localStream) stopLocalPreview(false);
      void postAction({ action: 'restart' });
    });

    const stopBtn = element('button', 'cam-button cam-button-danger cam-button-xs', '手动暂停');
    stopBtn.type = 'button';
    stopBtn.disabled = busy || (runtime.state !== 'running' && runtime.state !== 'starting');
    stopBtn.addEventListener('click', () => { void postAction({ action: 'stop' }); });

    const refreshBtn = element('button', 'cam-button cam-button-xs', '刷新探测');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => { void fetchSnapshot(true); });

    const settingsBtn = element('button', 'cam-button cam-button-xs', showSettings ? '收起路径设置' : '路径与远程设置');
    settingsBtn.type = 'button';
    settingsBtn.addEventListener('click', () => {
      showSettings = !showSettings;
      renderManageView();
    });

    ctrlBtns.append(startBtn, restartBtn, stopBtn, refreshBtn, settingsBtn);
    head.append(ctrlBtns);
    daemonCard.append(head);

    // Two clear always-on switches: Windows Logon Autostart + Platform Auto-Keeper
    const dGrid = element('div', 'cam-daemon-grid');

    const winCard = element('div', 'cam-daemon-card');
    winCard.dataset.active = String(runtime.windowsLogonAutostart || runtime.windowsServiceInstalled);
    const winMeta = element('div', 'cam-daemon-meta');
    winMeta.append(
      element('strong', '', 'Windows 登录自动后台常驻（推荐）'),
      element('span', 'cam-sub-text', runtime.windowsServiceInstalled
        ? `已安装 Windows 系统服务 (${runtime.windowsServiceStatus ?? '已就绪'})，开机即后台运行。`
        : (runtime.windowsLogonAutostart
          ? '已开启：每次开机登录 Windows 后静默在后台运行并持续监控/录像，无需打开本页。'
          : '未开启：开启后将写入当前用户启动项（无黑框、免管理员权限），重启电脑后自动后台常驻。')),
    );
    const winToggleBtn = element(
      'button',
      runtime.windowsLogonAutostart ? 'cam-button cam-button-xs' : 'cam-button cam-button-primary cam-button-xs',
      runtime.windowsLogonAutostart ? '关闭开机自启' : '开启开机常驻',
    );
    winToggleBtn.type = 'button';
    winToggleBtn.disabled = busy || !install.ready || runtime.windowsServiceInstalled;
    winToggleBtn.addEventListener('click', () => {
      void postAction({ action: 'set-autostart', windowsLogonAutostart: !runtime.windowsLogonAutostart });
    });
    winCard.append(winMeta, winToggleBtn);

    const wncCard = element('div', 'cam-daemon-card');
    wncCard.dataset.active = String(settings.autoStart);
    const wncMeta = element('div', 'cam-daemon-meta');
    wncMeta.append(
      element('strong', '', '随 White Night City 自动守护拉起'),
      element('span', 'cam-sub-text', settings.autoStart
        ? '已开启：平台启动或打开本页时若监控未运行，自动静默拉起，无需手动点启动。'
        : '已关闭：仅在你手动点击「启动服务」时运行。'),
    );
    const wncToggleBtn = element(
      'button',
      settings.autoStart ? 'cam-button cam-button-xs' : 'cam-button cam-button-primary cam-button-xs',
      settings.autoStart ? '关闭自动拉起' : '开启自动拉起',
    );
    wncToggleBtn.type = 'button';
    wncToggleBtn.disabled = busy;
    wncToggleBtn.addEventListener('click', () => {
      void postAction({ action: 'set-autostart', autoStart: !settings.autoStart });
    });
    wncCard.append(wncMeta, wncToggleBtn);

    dGrid.append(winCard, wncCard);
    daemonCard.append(dGrid);

    const issue = install.installationError ?? (runtime.state === 'stopped' ? runtime.lastError : null);
    const fb = element('p', 'cam-message', issue || feedbackText || (runtime.state === 'running'
      ? `Yawcam Ai 正在后台持续运行于 http://127.0.0.1:${runtime.port}${runtime.pid ? ` (PID ${runtime.pid})` : ''}；若需后台自动录像，请在「实时监控画面 → Settings → Devices → Lab308」中开启 Detector 或将 Recorder 设为 Continuous。`
      : '服务配置已就绪。'));
    fb.setAttribute('data-cam-feedback', '1');
    fb.setAttribute('role', 'status');
    fb.dataset.tone = issue ? 'error' : feedbackTone;
    daemonCard.append(fb);

    if (showSettings) {
      const drawer = element('div', 'cam-drawer');
      drawer.append(element('h4', '', '安装目录、端口与自定义远程地址'));
      const formGrid = element('div', 'cam-form-grid');

      const dirField = element('div', 'cam-field');
      const dirInput = element('input', 'cam-input');
      dirInput.value = settings.installDir;
      dirField.append(element('label', '', 'Yawcam Ai 安装目录'), dirInput);

      const portField = element('div', 'cam-field');
      const portInput = element('input', 'cam-input');
      portInput.type = 'number';
      portInput.min = '1024';
      portInput.max = '65535';
      portInput.value = String(settings.port);
      portField.append(element('label', '', '默认监听端口'), portInput);

      const lanField = element('div', 'cam-field');
      const lanInput = element('input', 'cam-input');
      lanInput.placeholder = '留空自动识别（如 10.33.5.86）';
      lanInput.value = settings.preferredLanIp;
      lanField.append(element('label', '', '首选局域网 IP（可选）'), lanInput);

      const remoteField = element('div', 'cam-field');
      const remoteInput = element('input', 'cam-input');
      remoteInput.placeholder = '如 http://100.x.y.z:5995';
      remoteInput.value = settings.customRemoteUrl;
      remoteField.append(element('label', '', '自定义异地访问地址（可选）'), remoteInput);

      formGrid.append(dirField, portField, lanField, remoteField);

      const saveRow = element('div', 'cam-actions');
      const saveBtn = element('button', 'cam-button cam-button-primary', '保存设置');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', () => {
        void postAction({
          action: 'save-settings',
          installDir: dirInput.value.trim(),
          port: Number(portInput.value) || 5995,
          preferredLanIp: lanInput.value.trim(),
          customRemoteUrl: remoteInput.value.trim(),
        }).then(() => {
          showSettings = false;
          renderManageView();
        });
      });
      saveRow.append(saveBtn);
      drawer.append(formGrid, saveRow);
      daemonCard.append(drawer);
    }

    mainBody.append(daemonCard);

    // 2. KPI Summary Strip
    const kpiGrid = element('section', 'cam-kpis');
    const addKpi = (label: string, value: string, sub: string, tone: 'ok' | 'warn' | 'neutral' = 'neutral') => {
      const card = element('div', 'cam-kpi');
      if (tone !== 'neutral') card.dataset.tone = tone;
      card.append(
        element('span', 'cam-kpi-label', label),
        element('strong', 'cam-kpi-value', value),
        element('span', 'cam-kpi-sub', sub),
      );
      kpiGrid.append(card);
    };

    const okCams = cameras.filter((c) => c.status.toUpperCase() === 'OK');
    const lanEp = endpoints.find((e) => e.kind === 'lan' && e.primary);
    const vpnEp = endpoints.find((e) => e.kind === 'vpn' && e.primary) ?? endpoints.find((e) => e.kind === 'custom');

    addKpi(
      'Yawcam Ai 后台服务',
      runtime.state === 'running' ? '持续运行中' : runtime.state === 'starting' ? '唤醒中' : '未运行',
      runtime.state === 'running'
        ? `HTTP ${runtime.httpStatus ?? 200} (${runtime.httpLatencyMs ?? 1} ms)${runtime.pid ? ` · PID ${runtime.pid}` : ''}${runtime.memoryBytes ? ` · ${formatBytes(runtime.memoryBytes)}` : ''}`
        : `版本 ${install.version ?? '—'} · 端口 :${runtime.port}`,
      runtime.state === 'running' ? 'ok' : 'warn',
    );
    addKpi(
      '本机摄像头硬件',
      okCams.length > 0 ? `${okCams.length} 台就绪` : '后台探测中',
      okCams.length > 0 ? okCams.map((c) => c.friendlyName).join(' · ') : '物理设备 HIK 1080P Camera',
      okCams.length > 0 ? 'ok' : 'neutral',
    );
    addKpi(
      '局域网手机查看',
      lanEp ? lanEp.url : '未识别网卡',
      lanEp ? `网卡 ${lanEp.interfaceName} · 同 Wi-Fi 扫码即看` : '可在设置中指定局域网 IP',
      lanEp ? 'ok' : 'warn',
    );
    addKpi(
      '外网异地访问',
      vpnEp ? vpnEp.label : '待配置异地组网',
      vpnEp ? `${vpnEp.url} · 加密隧道直连` : '推荐 Tailscale / EasyTier 安全穿透',
      vpnEp ? 'ok' : 'neutral',
    );
    mainBody.append(kpiGrid);

    // 3. Optional Local Direct USB Test
    mainBody.append(renderLocalPreviewSection());

    // 4. Mobile QR Code + Windows Service Scripts & Log Tail
    const split = element('div', 'cam-split-grid');

    const leftCol = element('div', 'cam-subcard');
    leftCol.append(element('h4', '', '手机扫码访问与异地远程方案'));
    const activeEp = endpoints.find((e) => e.url === selectedEndpointUrl) ?? pickDefaultEndpoint(endpoints);
    const qrLayout = element('div', 'cam-qr-layout');
    const qrBox = element('div', 'cam-qr-box');
    const qrSvg = activeEp ? renderQrSvgString(activeEp.url) : null;
    if (qrSvg) qrBox.innerHTML = qrSvg;
    else qrBox.append(element('span', 'cam-sub-text', '网址不可用'));

    const epList = element('div', 'cam-endpoint-list');
    for (const ep of endpoints) {
      const btn = element('button', 'cam-endpoint-btn');
      btn.type = 'button';
      btn.dataset.selected = String(activeEp?.url === ep.url);
      const eHead = element('div', 'cam-endpoint-head');
      eHead.append(element('strong', '', ep.label), element('span', 'cam-sub-text', ep.interfaceName));
      btn.append(eHead, element('div', 'cam-mono', ep.url), element('div', 'cam-sub-text', ep.note));
      btn.addEventListener('click', () => {
        selectedEndpointUrl = ep.url;
        renderManageView();
      });
      epList.append(btn);
    }
    qrLayout.append(qrBox, epList);
    leftCol.append(qrLayout);

    if (activeEp) {
      const qrActions = element('div', 'cam-actions');
      const cpBtn = element('button', 'cam-button cam-button-primary cam-button-xs', '复制当前二维码地址');
      cpBtn.type = 'button';
      cpBtn.addEventListener('click', () => {
        void copyText(activeEp.url).then((ok) => setFeedback(ok ? `已复制：${activeEp.url}` : '复制失败。', ok ? 'ok' : 'error'));
      });
      const openBtn = element('a', 'cam-button cam-button-xs', '打开该地址');
      openBtn.href = activeEp.url;
      openBtn.target = '_blank';
      openBtn.rel = 'noopener noreferrer';
      qrActions.append(cpBtn, openBtn);
      leftCol.append(qrActions);
    }

    if (remoteTools.ignoredVirtualInterfaces.length > 0) {
      leftCol.append(element('div', 'cam-sub-text', `已排除虚拟网卡：${remoteTools.ignoredVirtualInterfaces.join('、')}`));
    }

    const rightCol = element('div', 'cam-subcard');
    const rHead = element('div', 'cam-top-bar');
    rHead.append(
      element('h4', '', 'Windows 系统服务脚本与运行日志'),
      element('span', 'cam-chip', runtime.windowsServiceInstalled ? `系统服务: ${runtime.windowsServiceStatus ?? '已安装'}` : '用户态常驻模式'),
    );
    rightCol.append(rHead);

    const cmdList = element('div', 'cam-cmd-list');
    for (const item of [
      { label: '安装为 Windows 系统服务（开机锁屏前即启动，需管理员）', path: install.serviceInstallBatPath },
      { label: '修改监听端口（需先停服）', path: install.changePortBatPath },
      { label: '配置与数据库目录', path: install.dataDir },
    ]) {
      const row = element('div', 'cam-cmd-row');
      const info = element('div', '');
      info.append(element('div', 'cam-sub-text', item.label), element('div', 'cam-mono', item.path));
      const cp = element('button', 'cam-button cam-button-xs', '复制路径');
      cp.type = 'button';
      cp.addEventListener('click', () => {
        void copyText(item.path).then((ok) => setFeedback(ok ? `已复制：${item.path}` : '复制失败。', ok ? 'ok' : 'error'));
      });
      row.append(info, cp);
      cmdList.append(row);
    }
    rightCol.append(cmdList);

    const logHead = element('div', 'cam-top-bar');
    logHead.append(element('span', 'cam-sub-text', `yawcam.log${logUpdatedAt ? ` · 更新 ${formatTime(logUpdatedAt)}` : ''}`));
    const refreshLogBtn = element('button', 'cam-button cam-button-xs', '刷新日志');
    refreshLogBtn.type = 'button';
    refreshLogBtn.addEventListener('click', () => { void fetchSnapshot(true); });
    logHead.append(refreshLogBtn);
    rightCol.append(logHead);
    rightCol.append(element('pre', 'cam-log-box', logTail.length > 0 ? logTail.join('\n') : '暂无日志。'));

    split.append(leftCol, rightCol);
    mainBody.append(split);
  }

  function teardownPlayback() {
    if (disposePlayback) {
      disposePlayback();
      disposePlayback = null;
    }
    playbackMounted = false;
  }

  function renderAll(forceLiveRerender = false) {
    renderTopBar();
    if (activeTab === 'live') {
      teardownPlayback();
      if (forceLiveRerender) {
        teardownIframeAutoHeight();
        liveIframeEl = null;
        liveShellEl = null;
      }
      renderLiveView();
    } else if (activeTab === 'playback') {
      if (playbackMounted && mainBody.querySelector('.cam-playback')) return;
      teardownIframeAutoHeight();
      liveIframeEl = null;
      liveShellEl = null;
      if (localStream) stopLocalPreview(false);
      teardownPlayback();
      disposePlayback = mountCameraPlayback(mainBody);
      playbackMounted = true;
    } else {
      teardownPlayback();
      // Do not tear down active local WebRTC video stream on background poll
      if (localStream && mainBody.querySelector('video')) return;
      renderManageView();
    }
  }

  // Top bar event wiring
  liveTabBtn.addEventListener('click', () => {
    if (activeTab === 'live') return;
    if (localStream) stopLocalPreview(false);
    activeTab = 'live';
    renderAll(true);
  });

  playbackTabBtn.addEventListener('click', () => {
    if (activeTab === 'playback') return;
    if (localStream) stopLocalPreview(false);
    activeTab = 'playback';
    renderAll(false);
  });

  manageTabBtn.addEventListener('click', () => {
    if (activeTab === 'manage') return;
    activeTab = 'manage';
    renderAll(false);
  });

  reloadFrameBtn.addEventListener('click', () => {
    if (liveIframeEl) {
      liveIframeEl.src = `${EMBED_PATH}?_t=${Date.now()}`;
    } else {
      void fetchSnapshot(true);
    }
  });

  fullFrameBtn.addEventListener('click', () => {
    if (liveShellEl) void liveShellEl.requestFullscreen?.().catch(() => {});
  });

  void refreshLocalDevices();
  void fetchSnapshot(false);

  return () => {
    lifetime.abort();
    if (pollTimer) clearTimeout(pollTimer);
    teardownIframeAutoHeight();
    teardownPlayback();
    stopLocalPreview(false);
  };
}
