import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { APIContext, APIRoute } from 'astro';
import { assetMimeType, normalizeHubProjectId, resolveHubRoots, safeResolveInRoot, type HubRoots } from './experiment-hub';

export const prerender = false;

const VALID_ROOTS = new Set<keyof HubRoots>(['hrl', 'sc2baLab', 'sc2baOrig', 'sc2baSe', 'paperDir']);
const SAFE_TOKEN = /^[a-z0-9][a-z0-9-]{0,99}$/;

function local({ request, url, clientAddress }: APIContext) {
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(clientAddress)
    && (!origin || origin === url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function injectTsneThemeAdapter(html: string): string {
  const adapter = `
<style id="wnc-tsne-theme-adapter">
:root[data-panel-theme='dark'] {
  color-scheme: dark;
  --page: #0a1117;
  --paper: #101b24;
  --surface-sub: #152430;
  --text: #dde6ea;
  --muted: #93a6b2;
  --line: #283c49;
  --grid: #1b2c37;
  --fixed: #efb072;
  --mixed: #64d8c0;
  --shared: #c2a0f4;
  --ally: #78bcfc;
  --enemy: #f28a99;
  --win: #6bd7a0;
  --loss: #f08896;
  --draw: #8ea1b0;
  --best-bg: rgba(107, 215, 160, 0.16);
  --best-ink: #8ce5b7;
  --warn-bg: rgba(240, 136, 150, 0.16);
  --warn-ink: #f6a6b1;
  --accent: #69cfe2;
  --accent-soft: rgba(105, 207, 226, 0.17);
  --focus-glow: rgba(105, 207, 226, 0.28);
  --c-hash: #efb072;
  --c-medoid: #c2a0f4;
  --c-unitset: #64d8c0;
  --c-cnn: #69cfe2;
}
:root[data-panel-theme='dark'] button,
:root[data-panel-theme='dark'] select,
:root[data-panel-theme='dark'] .jump {
  border-color: #355061;
  background: #13222d;
  color: #e2ecef;
}
:root[data-panel-theme='dark'] .pill-group button {
  background: transparent;
  border-color: transparent;
  color: #93a6b2;
}
:root[data-panel-theme='dark'] .pill-group button[aria-pressed='true'] {
  background: #101b24;
  border-color: #69cfe2;
  color: #e8f2f6;
}
:root[data-panel-theme='dark'] .plot-border { stroke: #334c5c; }
body { transition: background-color .18s ease, color .18s ease; }
.number, .pane { transition: background-color .18s ease, border-color .18s ease; }
</style>
<script>
(function(){
  function applyTheme(theme) {
    if (theme !== 'dark' && theme !== 'light') return;
    document.documentElement.dataset.panelTheme = theme;
  }
  var q = new URLSearchParams(location.search).get('theme');
  if (q === 'dark' || q === 'light') applyTheme(q);
  window.addEventListener('message', function(ev) {
    if (ev.origin !== location.origin || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'wnc-panel-theme') applyTheme(ev.data.theme);
  });
  window.addEventListener('keydown', function(ev) {
    if (ev.key === 'Escape' && window.parent !== window) {
      window.parent.postMessage({ type: 'wnc-panel-exit-fullscreen' }, location.origin);
    }
  });
})();
</script>`;
  return html.includes('</body>') ? html.replace('</body>', `${adapter}\n</body>`) : html + adapter;
}

function renderLayersPaper(roots: HubRoots, params: URLSearchParams): Promise<{ bytes: Buffer; mime: string; filename: string }> {
  const batch = params.get('batch') ?? '';
  const version = params.get('version') ?? '';
  const format = params.get('format') === 'pdf' ? 'pdf' : 'png';
  if (!SAFE_TOKEN.test(batch) || !SAFE_TOKEN.test(version)) {
    return Promise.reject(new Error('Invalid batch or version.'));
  }
  const pyExe = join(roots.hrl, '.venv1', 'Scripts', 'python.exe');
  if (!existsSync(pyExe)) return Promise.reject(new Error('HRL-IMCBS Python environment is unavailable.'));
  const layersPath = safeResolveInRoot(join(roots.hrl, 'state_runs', batch), `reports/${version}/layers.json`);
  if (!layersPath) return Promise.reject(new Error('Layers data not found.'));

  const num = (key: string, fallback: number, min: number, max: number) => {
    const v = Number(params.get(key));
    return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  };
  const payload = JSON.stringify({
    layers_path: layersPath,
    azimuth: num('azimuth', 34, -180, 180),
    elevation: num('elevation', 26, 16, 52),
    spacing: num('spacing', 15, 4, 44),
    unit: (params.get('unit') ?? '').slice(0, 16),
    format,
    palettes: {
      units: (params.get('units_palette') ?? 'blue-orange').slice(0, 32),
      influence: (params.get('influence_palette') ?? 'rd-bu').slice(0, 32),
      contact: (params.get('contact_palette') ?? 'magma').slice(0, 32),
    },
  });

  const script = `
import json, sys
from pathlib import Path
from state_encoding.mm4_layers_paper import render_paper
cfg = json.loads(sys.stdin.read())
data = json.loads(Path(cfg['layers_path']).read_text(encoding='utf-8'))
out = render_paper(data, azimuth=cfg['azimuth'], elevation=cfg['elevation'], spacing=cfg['spacing'],
                   unit=cfg['unit'], fmt=cfg['format'], palettes=cfg['palettes'])
sys.stdout.buffer.write(out)
`;
  return new Promise((resolve, reject) => {
    const child = execFile(pyExe, ['-c', script], {
      cwd: roots.hrl,
      encoding: 'buffer',
      maxBuffer: 24 * 1024 * 1024,
      timeout: 20000,
      windowsHide: true,
    }, (error, stdout) => {
      if (error) reject(new Error('Could not render paper figure.'));
      else resolve({
        bytes: stdout,
        mime: format === 'pdf' ? 'application/pdf' : 'image/png',
        filename: `${batch}-${version}-paper.${format}`,
      });
    });
    child.stdin?.end(payload);
  });
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return new Response('Forbidden', { status: 403 });
  const params = context.url.searchParams;
  const project = normalizeHubProjectId(params.get('project'));
  if (!project) return new Response('Invalid project', { status: 400 });
  const roots = resolveHubRoots();

  if (params.get('action') === 'layers-paper') {
    try {
      const rendered = await renderLayersPaper(roots, params);
      return new Response(new Uint8Array(rendered.bytes), {
        status: 200,
        headers: {
          'Content-Type': rendered.mime,
          'Content-Disposition': `attachment; filename="${rendered.filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (error) {
      return new Response(error instanceof Error ? error.message : 'Render failed', { status: 500 });
    }
  }

  const rootKey = params.get('root') as keyof HubRoots | null;
  const relFile = params.get('file');
  if (!rootKey || !VALID_ROOTS.has(rootKey) || !relFile) {
    return new Response('Invalid asset parameters', { status: 400 });
  }

  const fullPath = safeResolveInRoot(roots[rootKey], relFile);
  if (!fullPath) return new Response('Asset not found', { status: 404 });
  const mime = assetMimeType(fullPath);
  if (!mime) return new Response('Unsupported asset type', { status: 415 });

  const download = params.get('download') === '1';
  const headers: Record<string, string> = {
    'Content-Type': mime,
    'Cache-Control': mime.startsWith('image/') ? 'no-cache' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (download) {
    const cleanName = basename(fullPath).replace(/["\r\n]/g, '_');
    headers['Content-Disposition'] = `attachment; filename="${cleanName}"`;
  }

  if (!download && (
    (rootKey === 'sc2baSe' && fullPath.endsWith('probe-coverage.html'))
    || (rootKey === 'hrl' && fullPath.endsWith('mm-clustering-workbench.html'))
    || (rootKey === 'paperDir' && fullPath.endsWith('paper-gallery.html'))
  )) {
    const html = readFileSync(fullPath, 'utf8');
    return new Response(injectTsneThemeAdapter(html), { status: 200, headers });
  }

  const bytes = readFileSync(fullPath);
  return new Response(new Uint8Array(bytes), { status: 200, headers });
};
