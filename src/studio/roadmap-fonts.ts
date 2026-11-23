import { chineseSystemFonts, designFontFamilies } from '../data/typography';

const storageKey = 'wnc-roadmap-fonts';
const latinGroups = designFontFamilies.filter(({ label }) => label !== chineseSystemFonts.label);
const latinFonts = new Map<string, string>(latinGroups.flatMap(({ fonts }) => fonts.map(([id, family]) => [id, family] as const)));
const hanFonts = new Map<string, string>(chineseSystemFonts.fonts);
const hanRange = 'U+2E80-2FFF, U+3000-303F, U+31C0-31EF, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FE10-FE1F, U+FE30-FE4F, U+FF00-FFEF, U+20000-2FA1F, U+30000-323AF';
const hanFamily = (id: string) => '"Roadmap Han ' + id + '"';
const hanFace = (id: string) => {
  const family = hanFonts.get(id);
  return family ? `@font-face { font-family: ${hanFamily(id)}; src: local("${family}"); unicode-range: ${hanRange}; }` : '';
};

export function readRoadmapFonts(view: HTMLElement) {
  const style = getComputedStyle(view);
  const prefix = style.getPropertyValue('--roadmap-font-prefix');
  const family = (role: string) => prefix + (style.getPropertyValue('--font-' + role).trim() || 'sans-serif');
  return { title: family('panel-heading'), kind: family('label'), notes: family('card-text'), edge: family('table-text') };
}

export function setupRoadmapFonts(panel: HTMLElement, redraw: () => void, signal: AbortSignal) {
  const english = panel.querySelector<HTMLSelectElement>('[data-roadmap-latin]')!;
  const chinese = panel.querySelector<HTMLSelectElement>('[data-roadmap-han]')!;
  for (const { label, fonts } of latinGroups) {
    const group = document.createElement('optgroup');
    group.label = label;
    group.append(...fonts.map(([id, family]) => new Option(family, id)));
    english.append(group);
  }
  chinese.append(...chineseSystemFonts.fonts.map(([id, family]) => new Option(family, id)));
  const faces = document.createElement('style');
  faces.textContent = [...hanFonts.keys()].map(hanFace).join('\n');
  panel.append(faces);

  function apply() {
    const latin = latinFonts.get(english.value);
    const prefix = [chinese.value ? hanFamily(chinese.value) : '', latin ? '"' + latin + '"' : ''].filter(Boolean);
    if (prefix.length) panel.style.setProperty('--roadmap-font-prefix', prefix.join(', ') + ',');
    else panel.style.removeProperty('--roadmap-font-prefix');
    redraw();
  }

  function restore() {
    let saved: { latin?: string; han?: string } | null = null;
    try { saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch {}
    english.value = saved?.latin && latinFonts.has(saved.latin) ? saved.latin : '';
    chinese.value = saved?.han && hanFonts.has(saved.han) ? saved.han : '';
    apply();
  }

  function save() {
    apply();
    const selected = { latin: english.value, han: chinese.value };
    try { localStorage.setItem(storageKey, JSON.stringify(selected)); } catch {}
  }

  restore();
  english.addEventListener('change', save, { signal });
  chinese.addEventListener('change', save, { signal });
  window.addEventListener('storage', ({ key }) => { if (key === storageKey || key === null) restore(); }, { signal });
  document.fonts.addEventListener('loadingdone', redraw, { signal });
  return () => hanFace(chinese.value);
}
