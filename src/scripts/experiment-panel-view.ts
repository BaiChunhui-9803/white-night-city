const visual = document.querySelector<HTMLElement>('.experiment-visual');
const tooltip = visual?.querySelector<HTMLElement>('.experiment-tooltip');

window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || !event.data || typeof event.data !== 'object') return;
  const msg = event.data as { type?: string; theme?: unknown };
  if (msg.type === 'wnc-panel-theme' && (msg.theme === 'dark' || msg.theme === 'light')) {
    document.documentElement.dataset.panelTheme = msg.theme;
  }
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && window.parent !== window) {
    window.parent.postMessage({ type: 'wnc-panel-exit-fullscreen' }, location.origin);
  }
});

if (visual && tooltip) {
  let current: Element | null = null;
  const trigger = (target: EventTarget | null) => target instanceof Element ? target.closest('[data-tooltip]') : null;
  const hide = () => {
    current = null;
    tooltip.hidden = true;
  };

  visual.addEventListener('pointerover', (event) => {
    const next = trigger(event.target);
    if (!next || next === current) return;
    current = next;
    tooltip.textContent = current.getAttribute('data-tooltip');
    tooltip.hidden = false;
    const anchor = current.getBoundingClientRect();
    const padding = 8;
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    tooltip.style.left = Math.max(padding, Math.min(anchor.left, innerWidth - width - padding)) + 'px';
    const below = anchor.bottom + padding;
    tooltip.style.top = (below + height <= innerHeight - padding ? below : Math.max(padding, anchor.top - height - padding)) + 'px';
  });
  visual.addEventListener('pointerout', (event) => {
    if (trigger(event.relatedTarget) !== current) hide();
  });
  visual.addEventListener('pointerleave', hide);
  window.addEventListener('scroll', hide, { passive: true });
}
