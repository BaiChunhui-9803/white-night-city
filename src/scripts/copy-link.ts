export function setPageQuery(values: Record<string, string | null>) {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  if (url.href !== location.href) history.replaceState(history.state, '', url);
}

export function copyLinkButton(href = '') {
  const template = document.querySelector<HTMLTemplateElement>('#copy-link-template')!;
  const button = template.content.firstElementChild!.cloneNode(true) as HTMLButtonElement;
  button.dataset.copyLink = href;
  return button;
}

async function copyAddress(address: string, control: HTMLButtonElement) {
  if (navigator.clipboard) {
    try { await navigator.clipboard.writeText(address); return; }
    catch { /* Embedded previews can deny the asynchronous clipboard API. */ }
  }
  const field = document.createElement('textarea');
  field.value = address;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0';
  (control.closest('dialog') ?? document.body).append(field);
  field.select();
  try { if (!document.execCommand('copy')) throw new Error(); }
  finally { field.remove(); control.focus({ preventScroll: true }); }
}

export function setupCopyLinks(notify: (message: string) => void, signal: AbortSignal) {
  if (document.body.dataset.page !== 'city') {
    const headings = [...document.querySelectorAll<HTMLElement>('.reading-section[id] .section-intro h2')];
    const title = document.querySelector<HTMLElement>('main h1:not(.sr-only)');
    if (title) headings.unshift(title);
    for (const heading of headings) {
      if (heading.querySelector('[data-copy-link]')) continue;
      const section = heading.closest('.reading-section[id]');
      const href = section ? location.pathname + '#' + section.id : '';
      heading.classList.add('copy-title');
      heading.insertBefore(copyLinkButton(href), heading.matches('.reading-welcome h1') ? heading.querySelector(':scope > span') : null);
    }
  }
  document.addEventListener('click', async (event) => {
    const control = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-copy-link]') : null;
    if (!control) return;
    const url = new URL(control.dataset.copyLink || location.href, location.origin);
    if (control.dataset.copyOverlay) url.searchParams.set('overlay', control.dataset.copyOverlay);
    try {
      await copyAddress(url.href, control);
      control.dataset.copied = '';
      control.title = 'Link copied';
      control.setAttribute('aria-label', 'Link copied');
      setTimeout(() => {
        delete control.dataset.copied;
        control.title = 'Copy link';
        control.setAttribute('aria-label', 'Copy link');
      }, 1600);
      notify('Link copied.');
    } catch { notify('Copy the link from the browser address bar.'); }
  }, { signal });
}
