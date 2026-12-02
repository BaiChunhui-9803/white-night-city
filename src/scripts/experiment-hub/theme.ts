export type HubTheme = 'dark' | 'light';

const STORAGE_KEY = 'wnc-experiment-panel-theme';

export interface CanvasPalette {
  bg: string;
  grid: string;
  axis: string;
  text: string;
  textStrong: string;
  highlight: string;
  series: Record<string, string>;
}

const DARK_PALETTE: CanvasPalette = {
  bg: '#0b161f',
  grid: '#1e3140',
  axis: '#496275',
  text: '#9eb3c0',
  textStrong: '#eaf2f5',
  highlight: 'rgba(105, 207, 226, 0.12)',
  series: {
    cyan: '#69cfe2',
    emerald: '#76d7a2',
    amber: '#edb27e',
    violet: '#c6a0ee',
    indigo: '#9db2f2',
    rose: '#f08e9a',
    teal: '#5fd3bc',
    coral: '#f49776',
    gold: '#e6cf73',
    slate: '#8ba2b2',
    muted: '#90a6b3',
  },
};

const LIGHT_PALETTE: CanvasPalette = {
  bg: '#fafcfe',
  grid: '#dde5ee',
  axis: '#8fa1b4',
  text: '#4b5e71',
  textStrong: '#13202e',
  highlight: 'rgba(15, 107, 138, 0.09)',
  series: {
    cyan: '#0d7894',
    emerald: '#158059',
    amber: '#c46317',
    violet: '#7647b5',
    indigo: '#3e5ab5',
    rose: '#be374e',
    teal: '#0f766e',
    coral: '#c2412d',
    gold: '#9a740a',
    slate: '#586d80',
    muted: '#5f7386',
  },
};

export function resolveInitialTheme(): HubTheme {
  const param = new URLSearchParams(location.search).get('theme');
  if (param === 'light' || param === 'dark') return param;
  try {
    return localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function currentTheme(): HubTheme {
  return document.documentElement.dataset.panelTheme === 'light' ? 'light' : 'dark';
}

export function canvasPalette(): CanvasPalette {
  return currentTheme() === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
}

export function seriesColor(key: string): string {
  const pal = canvasPalette();
  return pal.series[key] ?? pal.series.cyan;
}

export function applyTheme(theme: HubTheme, notifyParent = true, onChange?: (t: HubTheme) => void) {
  document.documentElement.dataset.panelTheme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {}
  if (notifyParent && window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'wnc-panel-theme', theme }, location.origin);
    } catch {}
  }
  // Forward theme to any nested interactive board iframes (latent space / 3-view t-SNE)
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe.hub-embedded-frame')) {
    try {
      frame.contentWindow?.postMessage({ type: 'wnc-panel-theme', theme }, location.origin);
    } catch {}
  }
  onChange?.(theme);
}

export function bindThemeBridge(onThemeChange: (t: HubTheme) => void, onFullscreenChange?: (fs: boolean) => void) {
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || !event.data || typeof event.data !== 'object') return;
    const msg = event.data as { type?: string; theme?: unknown; fullscreen?: unknown };
    if (msg.type === 'wnc-panel-theme' && (msg.theme === 'dark' || msg.theme === 'light')) {
      applyTheme(msg.theme, false, onThemeChange);
    } else if (msg.type === 'wnc-panel-fullscreen' && typeof msg.fullscreen === 'boolean') {
      onFullscreenChange?.(msg.fullscreen);
    }
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && window.parent !== window) {
      window.parent.postMessage({ type: 'wnc-panel-exit-fullscreen' }, location.origin);
    }
  });
}
