import type { PetConfig, PetState } from '../data/companion';

const PET_STATES: readonly PetState[] = ['idle', 'working', 'making', 'celebrate'];
const VIDEO_EXT_RE = /\.(webm|mp4)(?:$|\?)/i;

export function isReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return document.documentElement.dataset.motion === 'reduced'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

export function isSafariNoAlphaWebm(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  // Safari (macOS/iOS) WebKit does not reliably render VP9+alpha WebM cleanly without black box
  const isSafari = /^((?!chrome|chromium|android|crios|fxios|edgios|edg).)*safari/i.test(ua);
  if (isSafari) return true;
  if (typeof document !== 'undefined') {
    const probe = document.createElement('video');
    if (typeof probe.canPlayType === 'function' && probe.canPlayType('video/webm; codecs="vp9"') === '') {
      return true;
    }
  }
  return false;
}

export interface PetStageHandle {
  setState: (next: PetState, opts?: { once?: boolean; onDone?: () => void }) => void;
  getState: () => PetState;
  updateConfig: (next: PetConfig, basePath?: string) => void;
  destroy: () => void;
}

interface ResolvedSources {
  staticImage: string;
  states: Record<PetState, string | null>;
}

function resolveSources(config: PetConfig, basePath = '/pets/huigou'): ResolvedSources {
  const cleanBase = basePath.replace(/\/+$/, '');
  if (config.skin === 'custom') {
    const ca = config.customAssets;
    const fallbackStatic = ca.staticImage || `${cleanBase}/huigou-static-alpha.webp`;
    return {
      staticImage: fallbackStatic,
      states: {
        idle: ca.idle,
        working: ca.working || ca.idle,
        making: ca.making || ca.idle,
        celebrate: ca.celebrate || ca.making || ca.idle,
      },
    };
  }
  return {
    staticImage: `${cleanBase}/huigou-static-alpha.webp`,
    states: {
      idle: `${cleanBase}/huigou-idle-alpha.webm`,
      working: `${cleanBase}/huigou-working-alpha.webm`,
      making: `${cleanBase}/huigou-making-alpha.webm`,
      celebrate: `${cleanBase}/huigou-celebrate-alpha.webm`,
    },
  };
}

export function createPetStage(
  container: HTMLElement,
  options: {
    config: PetConfig;
    basePath?: string;
    signal?: AbortSignal;
  },
): PetStageHandle {
  let config = options.config;
  let basePath = options.basePath ?? '/pets/huigou';
  let currentState: PetState = 'idle';
  let oneShotToken = 0;
  let oneShotTimer: number | null = null;
  let destroyed = false;

  const stageEl = document.createElement('div');
  stageEl.className = 'huigou-stage';
  stageEl.dataset.state = 'idle';
  container.replaceChildren(stageEl);

  const staticImg = document.createElement('img');
  staticImg.className = 'huigou-media huigou-static-img';
  staticImg.alt = '';
  staticImg.draggable = false;
  staticImg.decoding = 'async';
  stageEl.append(staticImg);

  const videoEls = new Map<PetState, HTMLVideoElement>();
  const stateImgEls = new Map<PetState, HTMLImageElement>();
  const loadedUrls = new Map<PetState, string>();

  function clearOneShot() {
    oneShotToken++;
    if (oneShotTimer !== null) {
      window.clearTimeout(oneShotTimer);
      oneShotTimer = null;
    }
  }

  function showOnlyStatic(state: PetState, src: string) {
    staticImg.src = src;
    staticImg.dataset.active = 'true';
    stageEl.dataset.mode = isReducedMotion() ? 'reduced' : 'static';
    stageEl.dataset.state = state;
    for (const v of videoEls.values()) {
      v.dataset.active = 'false';
      try { v.pause(); } catch { /* ignore */ }
    }
    for (const img of stateImgEls.values()) {
      img.dataset.active = 'false';
    }
  }

  function mountMedia() {
    if (destroyed) return;
    const sources = resolveSources(config, basePath);
    staticImg.src = sources.staticImage;

    const safariFallback = isSafariNoAlphaWebm();
    const reduced = isReducedMotion();

    if (safariFallback || reduced) {
      for (const v of videoEls.values()) v.remove();
      for (const img of stateImgEls.values()) img.remove();
      videoEls.clear();
      stateImgEls.clear();
      loadedUrls.clear();
      showOnlyStatic(currentState, sources.staticImage);
      return;
    }

    stageEl.dataset.mode = 'animated';

    for (const state of PET_STATES) {
      const src = sources.states[state];
      const prevUrl = loadedUrls.get(state);

      if (!src) {
        videoEls.get(state)?.remove();
        videoEls.delete(state);
        stateImgEls.get(state)?.remove();
        stateImgEls.delete(state);
        loadedUrls.delete(state);
        continue;
      }

      if (VIDEO_EXT_RE.test(src)) {
        stateImgEls.get(state)?.remove();
        stateImgEls.delete(state);
        let video = videoEls.get(state);
        if (!video) {
          video = document.createElement('video');
          video.className = 'huigou-media huigou-video';
          video.muted = true;
          video.playsInline = true;
          video.preload = 'auto';
          video.disablePictureInPicture = true;
          video.setAttribute('aria-hidden', 'true');
          video.dataset.active = 'false';
          stageEl.append(video);
          videoEls.set(state, video);
        }
        video.loop = state === 'idle' || state === 'working';
        video.autoplay = state === 'idle';
        if (prevUrl !== src) {
          loadedUrls.set(state, src);
          video.src = src;
          video.load();
        }
      } else {
        videoEls.get(state)?.remove();
        videoEls.delete(state);
        let img = stateImgEls.get(state);
        if (!img) {
          img = document.createElement('img');
          img.className = 'huigou-media huigou-state-img';
          img.alt = '';
          img.draggable = false;
          img.dataset.active = 'false';
          stageEl.append(img);
          stateImgEls.set(state, img);
        }
        if (prevUrl !== src) {
          loadedUrls.set(state, src);
          img.src = src;
        }
      }
    }

    setState(currentState);
  }

  function setState(next: PetState, opts: { once?: boolean; onDone?: () => void } = {}) {
    if (destroyed) return;
    clearOneShot();
    currentState = next;
    stageEl.dataset.state = next;

    const sources = resolveSources(config, basePath);
    const reduced = isReducedMotion();
    const safariFallback = isSafariNoAlphaWebm();

    if (reduced || safariFallback) {
      showOnlyStatic(next, sources.staticImage);
      if (opts.once && opts.onDone) {
        const token = ++oneShotToken;
        oneShotTimer = window.setTimeout(() => {
          if (!destroyed && token === oneShotToken) opts.onDone?.();
        }, reduced ? 700 : 2600);
      }
      return;
    }

    const activeVideo = videoEls.get(next);
    const activeStateImg = stateImgEls.get(next);

    if (!activeVideo && !activeStateImg) {
      showOnlyStatic(next, sources.staticImage);
      if (opts.once && opts.onDone) {
        const token = ++oneShotToken;
        oneShotTimer = window.setTimeout(() => {
          if (!destroyed && token === oneShotToken) opts.onDone?.();
        }, 2600);
      }
      return;
    }

    stageEl.dataset.mode = 'animated';

    if (activeStateImg) {
      staticImg.dataset.active = 'false';
      for (const [st, v] of videoEls.entries()) {
        if (st !== next) {
          v.dataset.active = 'false';
          try { v.pause(); } catch { /* ignore */ }
        }
      }
      for (const [st, img] of stateImgEls.entries()) {
        img.dataset.active = String(st === next);
      }
      if (opts.once && opts.onDone) {
        const token = ++oneShotToken;
        oneShotTimer = window.setTimeout(() => {
          if (!destroyed && token === oneShotToken) opts.onDone?.();
        }, 3200);
      }
      return;
    }

    // Active video path: keep static backdrop visible only until video has decoded data to prevent flash
    if (activeVideo) {
      for (const img of stateImgEls.values()) img.dataset.active = 'false';

      const activateVideo = () => {
        if (destroyed || currentState !== next) return;
        staticImg.dataset.active = 'false';
        for (const [st, v] of videoEls.entries()) {
          const isTarget = st === next;
          v.dataset.active = String(isTarget);
          if (!isTarget) {
            try { v.pause(); } catch { /* ignore */ }
          }
        }
      };

      const isOneShot = opts.once ?? (next === 'making' || next === 'celebrate');
      activeVideo.loop = !isOneShot;

      if (isOneShot) {
        try { activeVideo.currentTime = 0; } catch { /* ignore */ }
        const token = ++oneShotToken;
        const finish = () => {
          if (destroyed || token !== oneShotToken) return;
          clearOneShot();
          opts.onDone?.();
        };
        activeVideo.addEventListener('ended', finish, { once: true });
        oneShotTimer = window.setTimeout(finish, 6000);
      }

      if (activeVideo.readyState >= 2) {
        activateVideo();
      } else {
        staticImg.dataset.active = 'true';
        activeVideo.addEventListener('loadeddata', activateVideo, { once: true });
        activeVideo.addEventListener('error', () => {
          if (!destroyed && currentState === next) showOnlyStatic(next, sources.staticImage);
        }, { once: true });
      }

      void activeVideo.play().catch(() => {
        if (!destroyed && currentState === next && activeVideo.readyState < 2) {
          showOnlyStatic(next, sources.staticImage);
        }
      });
    }
  }

  mountMedia();

  const onMotionChange = () => mountMedia();
  const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  mq?.addEventListener?.('change', onMotionChange);

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    clearOneShot();
    mq?.removeEventListener?.('change', onMotionChange);
    for (const v of videoEls.values()) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch { /* ignore */ }
    }
    videoEls.clear();
    stateImgEls.clear();
    loadedUrls.clear();
    stageEl.remove();
  };

  options.signal?.addEventListener('abort', destroy, { once: true });

  return {
    setState,
    getState: () => currentState,
    updateConfig: (next: PetConfig, nextBasePath?: string) => {
      config = next;
      if (nextBasePath) basePath = nextBasePath;
      mountMedia();
    },
    destroy,
  };
}
