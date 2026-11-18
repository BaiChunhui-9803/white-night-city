import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/space-mono/latin-400.css';
import '../styles/font-design.css';

const bodyFonts = {
  geist: '"Geist", "Segoe UI", sans-serif',
  barlow: '"Barlow", "Segoe UI", sans-serif',
  'ibm-plex-mono': '"IBM Plex Mono", monospace',
} as const;
const monoFonts = {
  'ibm-plex-mono': '"IBM Plex Mono", Consolas, monospace',
  'space-mono': '"Space Mono", Consolas, monospace',
} as const;
const storageKey = 'wnight-design-fonts';

function choose<T extends Record<string, string>>(fonts: T, value: unknown, fallback: keyof T) {
  return typeof value === 'string' && Object.hasOwn(fonts, value) ? value as keyof T : fallback;
}

export function setupFontDesign(settings: HTMLDialogElement, panel: HTMLDialogElement, signal: AbortSignal) {
  const body = panel.querySelector<HTMLSelectElement>('#interface-body-font')!;
  const mono = panel.querySelector<HTMLSelectElement>('#interface-mono-font')!;
  const root = document.documentElement;
  const options = { signal };

  function apply() {
    root.style.setProperty('--sans', bodyFonts[choose(bodyFonts, body.value, 'geist')]);
    root.style.setProperty('--mono', monoFonts[choose(monoFonts, mono.value, 'ibm-plex-mono')]);
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    const legacyBody = saved?.ui === 'plex' ? 'ibm-plex-mono' : saved?.ui;
    const legacyMono = saved?.ui === 'barlow' ? 'space-mono' : 'ibm-plex-mono';
    body.value = choose(bodyFonts, saved?.body ?? legacyBody, 'geist');
    mono.value = choose(monoFonts, saved?.mono ?? legacyMono, 'ibm-plex-mono');
  } catch { /* A blocked or cleared preference uses the project defaults. */ }
  apply();

  const save = () => {
    apply();
    try { localStorage.setItem(storageKey, JSON.stringify({ body: body.value, mono: mono.value })); } catch {}
  };
  body.addEventListener('change', save, options);
  mono.addEventListener('change', save, options);
  panel.querySelector('#reset-font-design')?.addEventListener('click', () => {
    body.value = 'geist';
    mono.value = 'ibm-plex-mono';
    save();
  }, options);
  document.querySelector('#open-font-design')?.addEventListener('click', () => {
    settings.close();
    panel.show();
    body.focus();
  }, options);
  panel.querySelector('#close-font-design')?.addEventListener('click', () => panel.close(), options);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !panel.open) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    panel.close();
  }, { signal, capture: true });
  panel.addEventListener('close', () => {
    document.querySelector<HTMLElement>('[data-open-directory]:not([inert] *)')?.focus({ preventScroll: true });
  }, options);
}
