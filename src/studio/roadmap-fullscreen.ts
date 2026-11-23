export function setupRoadmapFullscreen(host: HTMLElement, dialog: HTMLDialogElement, toggle: HTMLButtonElement, signal: AbortSignal) {
  const stage = host.firstElementChild as HTMLElement;
  const animations: Animation[] = [];
  let busy = false;

  function insets(rect: DOMRect) {
    const top = Math.max(0, rect.top), left = Math.max(0, rect.left);
    const right = Math.max(0, innerWidth - rect.right), bottom = Math.max(0, innerHeight - rect.bottom);
    return { top: top + 'px', right: right + 'px', bottom: bottom + 'px', left: left + 'px' };
  }

  function restore() {
    if (stage.parentElement !== host) host.append(stage);
    if (dialog.open) dialog.close();
    host.style.removeProperty('min-block-size');
    toggle.textContent = 'Fullscreen';
    toggle.setAttribute('aria-pressed', 'false');
  }

  function cancelAnimations() {
    for (const animation of animations.splice(0)) animation.cancel();
  }

  async function change() {
    if (busy || signal.aborted) return;
    busy = true;
    const opening = !dialog.open;
    try {
      if (opening) {
        host.style.minBlockSize = stage.offsetHeight + 'px';
        dialog.append(stage);
        dialog.showModal();
        toggle.textContent = 'Exit fullscreen';
        toggle.setAttribute('aria-pressed', 'true');
      }
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced';
      if (!reduced) {
        const normal = insets(host.getBoundingClientRect()), full = { top: '0px', right: '0px', bottom: '0px', left: '0px' };
        const timing = { duration: 240, easing: 'cubic-bezier(.22,.72,.22,1)', fill: 'both' } as const;
        // Resize the viewport around the unchanged drawing scale.
        animations.push(dialog.animate(opening ? [normal, full] : [full, normal], timing));
        if ('pseudoElement' in KeyframeEffect.prototype) {
          animations.push(dialog.animate({ opacity: opening ? [0, 1] : [1, 0] }, { ...timing, pseudoElement: '::backdrop' }));
        }
        await Promise.all(animations.map(({ finished }) => finished));
      }
    } catch {
      if (!signal.aborted && opening) restore();
    } finally {
      if (!opening || signal.aborted) restore();
      cancelAnimations();
      if (!signal.aborted) toggle.focus({ preventScroll: true });
      busy = false;
    }
  }
  toggle.addEventListener('click', () => void change(), { signal });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); void change(); }, { signal });
  signal.addEventListener('abort', () => { cancelAnimations(); restore(); }, { once: true });
}
