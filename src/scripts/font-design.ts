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
import { designFontFamilies, designFontRoles, titleWebFontFamilies } from '../data/typography';

const families = new Map<string, { name: string; fallback: string }>([...designFontFamilies, ...titleWebFontFamilies].flatMap(({ fonts, fallback }) =>
  fonts.map(([id, name]) => [id, { name, fallback }] as const)));
const storageKey = 'wnight-design-fonts';
const titleSizeVersion = 2;

function visible(node: Element) {
  return !node.closest('[inert], [hidden], .sr-only, dialog')
    && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
}

function usedFonts() {
  const used = new Set<string>();
  const symbols = [...document.querySelectorAll<SVGUseElement>('svg use')].filter(visible)
    .map((use) => document.getElementById(use.href.baseVal.slice(1))).filter(Boolean);
  const normalize = (family: string) => family.replace(/['"\s]/g, '').toLowerCase();
  const root = getComputedStyle(document.documentElement);
  function visit(rules: CSSRuleList) {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
      if (rule instanceof CSSSupportsRule && !CSS.supports(rule.conditionText)) continue;
      if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
      if (!(rule instanceof CSSStyleRule)) continue;
      const family = rule.style.fontFamily || rule.style.font;
      const match = /var\(--(font-([a-z-]+)|mono)\)/.exec(family);
      if (!match) continue;
      const id = match[2] ?? 'monospace';
      if (used.has(id)) continue;
      const expected = normalize(root.getPropertyValue('--' + match[1]));
      for (const node of document.querySelectorAll(rule.selectorText)) {
        const painted = node.closest('defs') ? symbols.some((symbol) => symbol?.contains(node)) : visible(node);
        const text = node.textContent?.trim() || node.matches('input:not([type="checkbox"], [type="radio"]), textarea, select');
        if (painted && text && normalize(getComputedStyle(node).fontFamily) === expected) { used.add(id); break; }
      }
    }
  }
  for (const sheet of document.styleSheets) {
    try { if (!sheet.disabled) visit(sheet.cssRules); } catch { /* A cross-origin stylesheet can expose no rules. */ }
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (/\p{Script=Han}/u.test(node.textContent ?? '') && node.parentElement
        && !node.parentElement.matches('.city-lettering-han') && visible(node.parentElement)) {
      used.add('chinese');
      break;
    }
  }
  return used;
}

export function setupFontDesign(settings: HTMLDialogElement, panel: HTMLDialogElement, signal: AbortSignal) {
  const titleFaces = titleWebFontFamilies.flatMap(({ fonts }) => fonts.map(([id, family]) => {
    const face = new FontFace(family, `url("${import.meta.env.BASE_URL}fonts/city-title/${id}.woff2") format("woff2")`, {
      display: 'swap', unicodeRange: 'U+591C, U+767D',
    });
    document.fonts.add(face);
    return face;
  }));
  signal.addEventListener('abort', () => titleFaces.forEach((face) => document.fonts.delete(face)), { once: true });

  const fields = designFontRoles.flatMap(({ roles }) => roles.filter((role) => !('fixed' in role)).map((role) => {
    const row = panel.querySelector<HTMLElement>('[data-font-role="' + role.id + '"]')!;
    return {
      id: role.id,
      defaultFamily: role.defaultFamily,
      chineseOnly: 'chineseOnly' in role,
      row,
      select: row.querySelector('select')!,
      size: 'size' in role ? { ...role.size, input: row.querySelector('input')!, output: row.querySelector('output')! } : null,
    };
  }));
  const style = document.documentElement.style;
  const options = { signal };
  const filter = panel.querySelector<HTMLInputElement>('#font-view-only')!;

  function markCurrentFonts() {
    if (!panel.open) return;
    const used = usedFonts();
    for (const { id, row } of fields) {
      row.toggleAttribute('data-current', used.has(id));
      row.hidden = filter.checked && !used.has(id);
    }
    for (const group of panel.querySelectorAll<HTMLFieldSetElement>('.font-design-group')) {
      group.hidden = filter.checked && !group.querySelector('.font-choice:not([hidden])');
    }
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
    for (const { id, select, defaultFamily, chineseOnly, size } of fields) {
      const family = families.get(select.value);
      const property = '--font-' + id;
      if (!family || select.value === defaultFamily) style.removeProperty(property);
      else style.setProperty(property, chineseOnly
        ? '"' + family.name + '", var(--font-chinese-default)' + (id === 'chinese' ? '' : ', sans-serif')
        : '"' + family.name + '", var(--font-chinese), ' + family.fallback);
      if (size) {
        const pixels = size.input.valueAsNumber;
        const label = pixels + ' px';
        size.output.value = label;
        if (pixels === size.value) style.removeProperty('--size-' + id);
        else style.setProperty('--size-' + id, pixels + 'px');
      }
    }
  }

  let saved: Record<string, unknown> | null = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch {}
  for (const { id, select, defaultFamily, size } of fields) {
    const value = saved?.[id];
    select.value = typeof value === 'string' && [...select.options].some((option) => option.value === value) ? value : defaultFamily;
    if (size) {
      const pixels = saved?.[id + '-size'];
      const oldDefault = (id === 'han-white' || id === 'han-night') && pixels === 84
        && saved?.['title-size-version'] !== titleSizeVersion;
      if (typeof pixels === 'number' && Number.isFinite(pixels) && !oldDefault) size.input.valueAsNumber = pixels;
    }
  }
  apply();

  const save = () => {
    apply();
    markCurrentFonts();
    const values: Record<string, string | number> = { 'title-size-version': titleSizeVersion };
    for (const { id, select, size } of fields) {
      values[id] = select.value;
      if (size) values[id + '-size'] = size.input.valueAsNumber;
    }
    try { localStorage.setItem(storageKey, JSON.stringify(values)); } catch {}
  };
  panel.addEventListener('change', (event) => {
    if (event.target === filter) markCurrentFonts();
    else if (event.target instanceof HTMLSelectElement || (event.target instanceof HTMLInputElement && event.target.type === 'range')) save();
  }, options);
  panel.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.type === 'range') apply();
  }, options);
  panel.querySelector('#reset-font-design')?.addEventListener('click', () => {
    for (const { select, defaultFamily, size } of fields) {
      select.value = defaultFamily;
      if (size) size.input.valueAsNumber = size.value;
    }
    save();
  }, options);
  document.querySelector('#open-font-design')?.addEventListener('click', () => {
    settings.close();
    panel.show();
    markCurrentFonts();
    observer.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['inert', 'hidden', 'open', 'aria-hidden', 'data-view', 'data-sidebar'],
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
