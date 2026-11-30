import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { inspectYawcamInstall, readStoredCameraSettings } from './camera-service.ts';

export const CAMERA_EMBED_PREFIX = '/studio/camera-embed';

const YAWCAM_EXACT_PATHS = new Set([
  '/app-env.js',
  '/logo.png',
  '/manifest.webmanifest',
]);

const YAWCAM_PREFIXES = [
  '/api/',
  '/ws/',
  '/stream/',
  '/actuator/',
  '/assets/',
];

export function isYawcamProxyPath(pathname: string): boolean {
  if (pathname === CAMERA_EMBED_PREFIX || pathname.startsWith(CAMERA_EMBED_PREFIX + '/')) return true;
  if (pathname === '/api' || pathname === '/ws' || pathname === '/stream') return true;
  if (YAWCAM_EXACT_PATHS.has(pathname)) return true;
  return YAWCAM_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isYawcamWsPath(pathname: string): boolean {
  return pathname === '/ws'
    || pathname.startsWith('/ws/')
    || pathname.startsWith(CAMERA_EMBED_PREFIX + '/ws/');
}

export function resolveActiveYawcamPort(): number {
  const settings = readStoredCameraSettings();
  const install = inspectYawcamInstall(settings.installDir);
  return install.configPort ?? settings.port;
}

export function transformEmbedHtml(html: string): string {
  // Remove Yawcam's PWA service worker registration so it never claims White Night City's root scope (/)
  const withoutSw = html.replace(
    /<script\b[^>]*\bid=["']vite-plugin-pwa:register-sw["'][^>]*>[\s\S]*?<\/script>/gi,
    '',
  );
  // Normalize iframe initial pathname from /studio/camera-embed/* to /* before React Router boots
  const shim = `<script>(function(){try{var p=location.pathname;if(p.indexOf('${CAMERA_EMBED_PREFIX}')===0){var next=p.slice(${CAMERA_EMBED_PREFIX.length})||'/';history.replaceState(null,'',next+location.search+location.hash);}}catch(e){}})();</script>`;
  if (/<head\b[^>]*>/i.test(withoutSw)) {
    return withoutSw.replace(/<head\b[^>]*>/i, (m) => `${m}\n    ${shim}`);
  }
  return shim + withoutSw;
}

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  return remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
}

function sanitizeResponseHeaders(
  upstreamHeaders: http.IncomingHttpHeaders,
  upstreamPort: number,
  isEmbedHtml: boolean,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [rawKey, val] of Object.entries(upstreamHeaders)) {
    if (val === undefined) continue;
    const key = rawKey.toLowerCase();
    // Strip framing restrictions and hop-by-hop headers (we serve strictly on localhost same-origin)
    if (key === 'x-frame-options' || key === 'content-security-policy' || key === 'transfer-encoding' || key === 'connection' || key === 'keep-alive') {
      continue;
    }
    if (isEmbedHtml && (key === 'content-length' || key === 'content-encoding')) {
      continue;
    }
    if (key === 'location' && typeof val === 'string') {
      const rewritten = val.replace(new RegExp(`^https?://(?:127\\.0\\.0\\.1|localhost):${upstreamPort}`, 'i'), '');
      out[rawKey] = rewritten || `${CAMERA_EMBED_PREFIX}/`;
      continue;
    }
    if (key === 'set-cookie') {
      const list = Array.isArray(val) ? val : [val];
      out[rawKey] = list.map((cookie) =>
        cookie
          .replace(/;\s*Secure/gi, '')
          .replace(/;\s*Domain=[^;]+/gi, '')
          .replace(/;\s*SameSite=None/gi, '; SameSite=Lax'),
      );
      continue;
    }
    out[rawKey] = val;
  }
  out['X-Frame-Options'] = 'SAMEORIGIN';
  return out;
}

function buildUpstreamPath(reqUrl: string): { upstreamPath: string; isEmbedEntry: boolean } {
  const qIdx = reqUrl.indexOf('?');
  const pathname = qIdx >= 0 ? reqUrl.slice(0, qIdx) : reqUrl;
  const search = qIdx >= 0 ? reqUrl.slice(qIdx) : '';

  if (pathname === CAMERA_EMBED_PREFIX || pathname.startsWith(CAMERA_EMBED_PREFIX + '/')) {
    const rest = pathname.slice(CAMERA_EMBED_PREFIX.length) || '/';
    return { upstreamPath: rest + search, isEmbedEntry: true };
  }
  return { upstreamPath: reqUrl, isEmbedEntry: false };
}

function proxyHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
) {
  const rawUrl = req.url || '/';
  const { upstreamPath, isEmbedEntry } = buildUpstreamPath(rawUrl);
  const port = resolveActiveYawcamPort();

  const headers: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    const lower = k.toLowerCase();
    if (lower === 'host') continue;
    if (isEmbedEntry && lower === 'accept-encoding') continue; // Request uncompressed HTML so we can inject shim cleanly
    if (lower === 'origin' && typeof v === 'string') {
      headers[k] = `http://127.0.0.1:${port}`;
      continue;
    }
    if (lower === 'referer' && typeof v === 'string') {
      headers[k] = v
        .replace(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/studio\/camera-embed/i, `http://127.0.0.1:${port}`)
        .replace(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i, `http://127.0.0.1:${port}`);
      continue;
    }
    headers[k] = v;
  }
  headers.host = `127.0.0.1:${port}`;

  const upstreamReq = http.request(
    {
      hostname: '127.0.0.1',
      port,
      path: upstreamPath,
      method: req.method || 'GET',
      headers,
    },
    (upstreamRes) => {
      const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
      const transformHtml = isEmbedEntry && contentType.includes('text/html');
      const outHeaders = sanitizeResponseHeaders(upstreamRes.headers, port, transformHtml);

      if (transformHtml) {
        const chunks: Buffer[] = [];
        upstreamRes.on('data', (chunk: Buffer) => chunks.push(chunk));
        upstreamRes.on('end', () => {
          const transformed = transformEmbedHtml(Buffer.concat(chunks).toString('utf8'));
          const buf = Buffer.from(transformed, 'utf8');
          outHeaders['content-length'] = String(buf.length);
          res.writeHead(upstreamRes.statusCode ?? 200, outHeaders);
          res.end(buf);
        });
        return;
      }

      res.writeHead(upstreamRes.statusCode ?? 200, outHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on('error', () => {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      '<!doctype html><meta charset="utf-8"><body style="margin:0;padding:24px;background:#0a1217;color:#d6e4e0;font-family:sans-serif">'
      + `<h3>Yawcam Ai 本地服务未响应 (127.0.0.1:${port})</h3>`
      + '<p>请确认 Yawcam Ai 已启动并完成初始化后刷新画面。</p></body>',
    );
  });

  res.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy();
  });

  if (req.method === 'GET' || req.method === 'HEAD') {
    upstreamReq.end();
  } else {
    req.pipe(upstreamReq);
  }
}

function proxyWsUpgrade(req: http.IncomingMessage, clientSocket: Duplex, head: Buffer) {
  const rawUrl = req.url || '/';
  const upstreamPath = rawUrl.startsWith(CAMERA_EMBED_PREFIX + '/')
    ? rawUrl.slice(CAMERA_EMBED_PREFIX.length)
    : rawUrl;
  const port = resolveActiveYawcamPort();

  const upstreamSocket = net.connect(port, '127.0.0.1', () => {
    const lines: string[] = [`${req.method || 'GET'} ${upstreamPath} HTTP/${req.httpVersion || '1.1'}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const v = req.rawHeaders[i + 1];
      const lower = k.toLowerCase();
      if (lower === 'host') {
        lines.push(`Host: 127.0.0.1:${port}`);
      } else if (lower === 'origin') {
        lines.push(`Origin: http://127.0.0.1:${port}`);
      } else {
        lines.push(`${k}: ${v}`);
      }
    }
    lines.push('', '');
    upstreamSocket.write(lines.join('\r\n'));
    if (head && head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  const teardown = () => {
    upstreamSocket.destroy();
    clientSocket.destroy();
  };
  upstreamSocket.on('error', teardown);
  clientSocket.on('error', teardown);
  upstreamSocket.on('close', () => clientSocket.end());
  clientSocket.on('close', () => upstreamSocket.end());
}

export function handleCameraProxyHttp(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const rawUrl = req.url || '';
  const qIdx = rawUrl.indexOf('?');
  const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  if (!isYawcamProxyPath(pathname)) return false;
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }
  proxyHttpRequest(req, res);
  return true;
}

export function handleCameraProxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
  const rawUrl = req.url || '';
  const qIdx = rawUrl.indexOf('?');
  const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  if (!isYawcamWsPath(pathname)) return false;
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    socket.destroy();
    return true;
  }
  proxyWsUpgrade(req, socket, head);
  return true;
}

const INSTALLED_KEY = '__wncCameraProxyInstalled';
const MW_INSTALLED_KEY = '__wncCameraProxyMwInstalled';

type ConnectHandler = (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;

export function installCameraReverseProxy(server: {
  middlewares: {
    use: (fn: ConnectHandler) => void;
    stack?: { route: string; handle: ConnectHandler }[];
  } & Record<string, unknown>;
  httpServer?: http.Server | { prependListener?: (event: string, listener: (...args: unknown[]) => void) => void } | null;
}) {
  if (!server.middlewares[MW_INSTALLED_KEY]) {
    server.middlewares[MW_INSTALLED_KEY] = true;
    const handle: ConnectHandler = (req, res, next) => {
      if (!handleCameraProxyHttp(req, res)) next();
    };
    if (Array.isArray(server.middlewares.stack)) {
      server.middlewares.stack.unshift({ route: '', handle });
    } else {
      server.middlewares.use(handle);
    }
  }

  const httpServer = server.httpServer as (http.Server & Record<string, unknown>) | null | undefined;
  if (httpServer && !httpServer[INSTALLED_KEY] && typeof httpServer.prependListener === 'function') {
    httpServer[INSTALLED_KEY] = true;
    httpServer.prependListener('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      handleCameraProxyUpgrade(req, socket, head);
    });
  }
}
