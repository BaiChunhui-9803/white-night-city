import { roadmapExportThemes, type RoadmapExportTheme } from '../data/roadmap-appearance';
import type { RoadmapDiagram } from '../data/roadmaps';
import { element } from '../scripts/render-record';
import type { readRoadmapFonts } from './roadmap-fonts';

const storageKey = 'wnight-roadmap-export-theme';
export function themeOptions() {
  return Object.entries(roadmapExportThemes).map(([id, title]) => new Option(title, id));
}

export function readExportTheme(control: HTMLSelectElement): RoadmapExportTheme {
  return Object.hasOwn(roadmapExportThemes, control.value) ? control.value as RoadmapExportTheme : 'paper';
}

export function mountRoadmapThemePreview(host: HTMLElement, choice: HTMLSelectElement, button: HTMLButtonElement,
  read: () => { diagram: RoadmapDiagram; fonts: ReturnType<typeof readRoadmapFonts> } | undefined, signal: AbortSignal) {
  const dialog = element('dialog', 'roadmap-theme-preview');
  dialog.setAttribute('aria-label', 'Canvas theme preview');
  const header = element('header');
  const label = element('label', '', 'Theme');
  const themes = element('select');
  themes.append(...themeOptions());
  label.append(themes);
  const close = element('button', '', 'Done');
  close.type = 'button';
  header.append(element('h3', '', 'Canvas preview'), label, close);
  const status = element('p', 'roadmap-quiet');
  status.setAttribute('role', 'status');
  const image = element('img');
  image.alt = 'Selected canvas in the export theme';
  image.hidden = true;
  dialog.append(header, status, image);
  host.append(dialog);
  choice.append(...themeOptions());
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && Object.hasOwn(roadmapExportThemes, saved)) choice.value = saved;
  } catch {}

  const options = { signal };
  let serial = 0, imageUrl: string | undefined;
  function save() {
    try { localStorage.setItem(storageKey, readExportTheme(choice)); } catch {}
  }
  function clearImage() {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = undefined;
    image.removeAttribute('src');
    image.hidden = true;
  }
  async function draw() {
    const ticket = ++serial, source = read(), theme = readExportTheme(choice);
    if (!source) { clearImage(); status.textContent = 'Add a node to preview this canvas.'; return; }
    status.textContent = 'Rendering ' + roadmapExportThemes[theme] + ' preview…';
    try {
      const { previewRoadmapTheme } = await import('./roadmap-export');
      const blob = await previewRoadmapTheme(source.diagram, source.fonts, theme);
      if (ticket !== serial || !dialog.open || signal.aborted) return;
      clearImage();
      imageUrl = URL.createObjectURL(blob);
      image.src = imageUrl;
      image.hidden = false;
      status.textContent = '';
    } catch (error) {
      if (ticket === serial && dialog.open) status.textContent = (error as Error).message;
    }
  }
  choice.addEventListener('change', save, options);
  button.addEventListener('click', () => {
    themes.value = readExportTheme(choice);
    dialog.showModal();
    void draw();
  }, options);
  themes.addEventListener('change', () => { choice.value = themes.value; save(); void draw(); }, options);
  close.addEventListener('click', () => dialog.close(), options);
  dialog.addEventListener('close', () => { serial++; clearImage(); }, options);
  signal.addEventListener('abort', () => { serial++; clearImage(); dialog.close(); }, { once: true });
}
