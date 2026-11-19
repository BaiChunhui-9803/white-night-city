import '@fontsource/archivo-narrow/latin-400.css';
import '@fontsource/atkinson-hyperlegible-next/latin-400.css';
import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow-condensed/latin-400.css';
import '@fontsource/bricolage-grotesque/latin-400.css';
import '@fontsource/cormorant-garamond/latin-400.css';
import '@fontsource/dm-serif-text/latin-400.css';
import '@fontsource/fahkwang/latin-400.css';
import '@fontsource/instrument-sans/latin-400.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/playfair-display/latin-400.css';
import '@fontsource/source-sans-3/latin-400.css';
import '@fontsource/space-mono/latin-400.css';
import '@fontsource/spectral/latin-400.css';
import '../styles/font-design.css';
import { designFontFamilies, designFontRoles } from '../data/typography';

const families = new Map<string, string>(designFontFamilies.flatMap(({ fonts, fallback }) =>
  fonts.map(([id, name]) => [id, `"${name}", ${fallback}`] as const)));
const storageKey = 'wnight-design-fonts';

export function setupFontDesign(settings: HTMLDialogElement, panel: HTMLDialogElement, signal: AbortSignal) {
  const fields = designFontRoles.flatMap(({ roles }) => roles.map((role) => ({
    ...role, select: panel.querySelector<HTMLSelectElement>('#font-' + role.id)!,
  })));
  const style = document.documentElement.style;
  const options = { signal };
  const context = panel.querySelector<HTMLElement>('.font-context')!;

  function markCurrentFonts() {
    if (!panel.open) return;
    let current = false;
    for (const field of fields) {
      const visible = [...document.querySelectorAll(field.selector)].some((node) =>
        !node.closest('[inert], [hidden], [aria-hidden="true"]:not(svg, svg *), dialog')
        && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
        && (node instanceof SVGUseElement || !!node.textContent?.trim()));
      field.select.closest('label')!.toggleAttribute('data-current', visible);
      current ||= visible;
    }
    context.textContent = current ? 'Framed fonts are used in this view.' : 'This view uses fixed fonts.';
  }

  let pendingView = 0;
  const observer = new MutationObserver((entries) => {
    if (pendingView || entries.every(({ target }) => panel.contains(target))) return;
    pendingView = requestAnimationFrame(() => {
      pendingView = 0;
      if (panel.open) markCurrentFonts();
    });
  });
  function stopObserving() {
    observer.disconnect();
    cancelAnimationFrame(pendingView);
    pendingView = 0;
  }

  function apply() {
    for (const { id, select, defaultFamily } of fields) {
      const family = families.get(select.value);
      const property = '--font-' + id;
      if (family && select.value !== defaultFamily) style.setProperty(property, family);
      else style.removeProperty(property);
    }
  }

  let saved: Record<string, unknown> | null = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch {}
  for (const { id, select, defaultFamily } of fields) {
    const value = saved?.[id];
    select.value = typeof value === 'string' && families.has(value) ? value : defaultFamily;
  }
  apply();

  const save = () => {
    apply();
    const values = Object.fromEntries(fields.map(({ id, select }) => [id, select.value]));
    try { localStorage.setItem(storageKey, JSON.stringify(values)); } catch {}
  };
  panel.addEventListener('change', save, options);
  panel.querySelector('#reset-font-design')?.addEventListener('click', () => {
    for (const { select, defaultFamily } of fields) select.value = defaultFamily;
    save();
  }, options);
  document.querySelector('#open-font-design')?.addEventListener('click', () => {
    settings.close();
    panel.show();
    markCurrentFonts();
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['inert', 'hidden', 'aria-hidden', 'data-view', 'data-sidebar'],
    });
    const first = panel.querySelector<HTMLSelectElement>('.font-choice[data-current] select') ?? fields[0].select;
    first.focus({ preventScroll: true });
  }, options);
  panel.querySelector('#close-font-design')?.addEventListener('click', () => panel.close(), options);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !panel.open) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    panel.close();
  }, { signal, capture: true });
  panel.addEventListener('close', () => {
    stopObserving();
    document.querySelector<HTMLElement>('[data-open-directory]:not([inert] *)')?.focus({ preventScroll: true });
  }, options);
  window.addEventListener('resize', markCurrentFonts, options);
  signal.addEventListener('abort', stopObserving, { once: true });
}
