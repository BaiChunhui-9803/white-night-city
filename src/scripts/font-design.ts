import '@fontsource/archivo-black/latin-400.css';
import '@fontsource/barlow-condensed/latin-400.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow/latin-400.css';
import '@fontsource/cinzel/latin-500.css';
import '@fontsource/fahkwang/latin-600.css';
import '@fontsource/space-mono/latin-400.css';
import '../styles/font-design.css';

const headings = {
  'instrument-serif': ['Instrument Serif', '400', 'serif'],
  cinzel: ['Cinzel', '500', 'serif'],
  'barlow-condensed': ['Barlow Condensed', '600', 'sans-serif'],
  fahkwang: ['Fahkwang', '600', 'sans-serif'],
  'archivo-black': ['Archivo Black', '400', 'sans-serif'],
  geist: ['Geist', '600', 'sans-serif'],
} as const;
const interfaces = {
  geist: ['Geist', 'IBM Plex Mono'],
  barlow: ['Barlow', 'Space Mono'],
  plex: ['IBM Plex Mono', 'IBM Plex Mono'],
} as const;
const storageKey = 'wnight-design-fonts';

export function setupFontDesign(settings: HTMLDialogElement, panel: HTMLDialogElement, signal: AbortSignal) {
  const heading = panel.querySelector<HTMLSelectElement>('#heading-font')!;
  const ui = panel.querySelector<HTMLSelectElement>('#interface-font')!;
  const root = document.documentElement;
  const options = { signal };

  function apply() {
    const [family, weight, fallback] = headings[heading.value as keyof typeof headings] ?? headings['instrument-serif'];
    const [body, code] = interfaces[ui.value as keyof typeof interfaces] ?? interfaces.geist;
    root.style.setProperty('--display', '"' + family + '", ' + fallback);
    root.style.setProperty('--display-weight', weight);
    root.style.setProperty('--sans', '"' + body + '", sans-serif');
    root.style.setProperty('--mono', '"' + code + '", monospace');
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    if (Object.hasOwn(headings, saved.heading)) heading.value = saved.heading;
    if (Object.hasOwn(interfaces, saved.ui)) ui.value = saved.ui;
  } catch { /* A blocked or cleared preference uses the project defaults. */ }
  apply();

  const save = () => {
    apply();
    try { localStorage.setItem(storageKey, JSON.stringify({ heading: heading.value, ui: ui.value })); } catch {}
  };
  heading.addEventListener('change', save, options);
  ui.addEventListener('change', save, options);
  panel.querySelector('#reset-font-design')?.addEventListener('click', () => {
    heading.value = 'instrument-serif';
    ui.value = 'geist';
    save();
  }, options);
  document.querySelector('#open-font-design')?.addEventListener('click', () => {
    settings.close();
    panel.show();
    heading.focus();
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
