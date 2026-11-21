async function loadStreetFonts(exterior: HTMLElement) {
  const samples = new Map<string, string>();
  const text = document.createTreeWalker(exterior, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const phrase = text.currentNode.textContent?.trim();
    const parent = text.currentNode.parentElement;
    if (!phrase || !parent || parent.closest('[inert], [hidden], .sr-only, title, desc, #city-lettering-english')) continue;
    const style = getComputedStyle(parent);
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    samples.set(font, (samples.get(font) ?? '') + phrase);
  }
  await Promise.allSettled([...samples].map(([font, sample]) => document.fonts.load(font, sample)));
  await document.fonts.ready;
}

export function openCity(city: HTMLElement, exterior: HTMLElement, designReady: Promise<void> | undefined,
  reduced: () => boolean, signal: AbortSignal) {
  const root = document.documentElement;
  let fonts: Promise<void> | undefined;

  async function reveal() {
    if (signal.aborted || root.dataset.cityOpening !== 'waiting' && root.dataset.cityArrival !== 'waiting') return;
    window.dispatchEvent(new Event('city-fonts-started'));
    fonts ??= (async () => {
      await designReady?.catch(() => undefined);
      await loadStreetFonts(exterior).catch(() => undefined);
    })();
    await fonts;
    if (signal.aborted) return;
    delete root.dataset.cityArrival;
    if (root.dataset.cityOpening !== 'waiting') return;
    if (reduced() || document.visibilityState !== 'visible' || location.hash || city.dataset.view !== 'city') {
      delete root.dataset.cityOpening;
      return;
    }
    city.inert = true;
    root.dataset.cityOpening = 'lighting';
    try {
      const animation = city.getAnimations().find((effect) => effect instanceof CSSAnimation && effect.animationName === 'city-opening-scene');
      await animation?.finished;
    } catch { /* Leaving the page can interrupt the opening. */ }
    finally {
      if (root.dataset.cityOpening === 'lighting') delete root.dataset.cityOpening;
      city.inert = false;
    }
  }

  window.addEventListener('city-arrival', () => void reveal(), { signal });
  void reveal();
}
