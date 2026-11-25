export interface ExportChoice {
  label: string;
  href?: string | (() => string);
  run?: () => void;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt('复制文本', text);
    return false;
  }
}

function triggerBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function csvEscape(value: unknown): string {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function tableToCsv(columns: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [columns.map(csvEscape).join(',')];
  for (const row of rows) lines.push(row.map(csvEscape).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function dataChoices(
  filenameBase: string,
  provider: () => { columns: string[]; rows: (string | number | boolean | null | undefined)[][] },
): ExportChoice[] {
  return [
    {
      label: '数据 CSV',
      run: () => {
        const { columns, rows } = provider();
        triggerBlob(`${filenameBase}.csv`, tableToCsv(columns, rows), 'text/csv; charset=utf-8');
      },
    },
    {
      label: '数据 JSON',
      run: () => {
        const { columns, rows } = provider();
        const records = rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));
        triggerBlob(`${filenameBase}.json`, JSON.stringify(records, null, 2), 'application/json; charset=utf-8');
      },
    },
  ];
}

export function canvasPngChoice(canvas: HTMLCanvasElement, filenameBase: string, label = 'PNG 图像'): ExportChoice {
  return {
    label,
    run: () => {
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `${filenameBase}.png`;
      a.click();
    },
  };
}

let openMenuPanel: HTMLElement | null = null;
document.addEventListener('click', (event) => {
  if (!openMenuPanel) return;
  if (!(event.target instanceof Node) || !openMenuPanel.parentElement?.contains(event.target)) {
    openMenuPanel.hidden = true;
    openMenuPanel = null;
  }
});

export function buildActionToolbar(options: {
  linkUrl?: () => string;
  copyLabel?: string;
  downloads?: ExportChoice[];
}): HTMLElement {
  const wrap = el('div', 'hub-toolbar');
  if (options.linkUrl) {
    const btn = el('button', 'hub-btn ghost', options.copyLabel ?? '复制链接');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      await copyText(options.linkUrl!());
      const prev = btn.textContent;
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = prev; }, 1400);
    });
    wrap.append(btn);
  }
  if (options.downloads?.length) {
    const menu = el('div', 'hub-menu');
    const toggle = el('button', 'hub-btn', '下载 ▾');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    const panel = el('div', 'hub-menu-panel');
    panel.hidden = true;
    for (const item of options.downloads) {
      if (item.href) {
        const a = el('a', 'hub-menu-item', item.label);
        a.href = typeof item.href === 'function' ? '#' : item.href;
        a.download = '';
        a.addEventListener('click', (ev) => {
          if (typeof item.href === 'function') {
            ev.preventDefault();
            const url = item.href();
            const tmp = document.createElement('a');
            tmp.href = url;
            tmp.download = '';
            tmp.click();
          }
          panel.hidden = true;
          toggle.setAttribute('aria-expanded', 'false');
        });
        panel.append(a);
      } else if (item.run) {
        const b = el('button', 'hub-menu-item', item.label);
        b.type = 'button';
        b.addEventListener('click', () => {
          item.run!();
          panel.hidden = true;
          toggle.setAttribute('aria-expanded', 'false');
        });
        panel.append(b);
      }
    }
    toggle.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const willOpen = panel.hidden;
      if (openMenuPanel && openMenuPanel !== panel) openMenuPanel.hidden = true;
      panel.hidden = !willOpen;
      toggle.setAttribute('aria-expanded', String(willOpen));
      openMenuPanel = willOpen ? panel : null;
    });
    menu.append(toggle, panel);
    wrap.append(menu);
  }
  return wrap;
}
