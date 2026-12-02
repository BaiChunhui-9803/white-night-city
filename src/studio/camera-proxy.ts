import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { inspectYawcamInstall, readStoredCameraSettings } from './camera-service.ts';

export const CAMERA_EMBED_PREFIX = '/studio/camera-embed';

const YAWCAM_EXACT_PATHS = new Set([
  '/app-env.js',
  '/logo.png',
  '/logo192.png',
  '/logo512.png',
  '/notification-logo.png',
  '/manifest.webmanifest',
]);

const YAWCAM_PREFIXES = [
  '/api/',
  '/ws/',
  '/stream/',
  '/vod/',
  '/images/',
  '/actuator/',
  '/assets/',
];

export function isYawcamProxyPath(pathname: string): boolean {
  if (pathname === CAMERA_EMBED_PREFIX || pathname.startsWith(CAMERA_EMBED_PREFIX + '/')) return true;
  if (pathname === '/api' || pathname === '/ws' || pathname === '/stream' || pathname === '/vod') return true;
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

const VOD_CACHE_MAX_ENTRIES = 16;
const VOD_MAX_REPAIR_BYTES = 32 * 1024 * 1024;

interface VodCacheEntry {
  buffer: Buffer;
  upstreamSize: number;
  lastModified: string;
  contentType: string;
  repaired: boolean;
}

const vodCache = new Map<string, VodCacheEntry>();
const vodRepairInflight = new Map<string, Promise<{ buffer: Buffer; repaired: boolean }>>();
let cachedFfmpegPath: string | null | undefined;

function findBundledFfmpeg(): string | null {
  if (process.env.WNC_DISABLE_VOD_REPAIR === '1') return null;
  if (typeof process.env.WNC_FFMPEG_PATH === 'string' && process.env.WNC_FFMPEG_PATH.trim()) {
    return existsSync(process.env.WNC_FFMPEG_PATH.trim()) ? process.env.WNC_FFMPEG_PATH.trim() : null;
  }
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;
  try {
    const cacheDir = join(homedir(), '.javacpp', 'cache');
    if (existsSync(cacheDir)) {
      const dirs = readdirSync(cacheDir)
        .filter((d) => d.startsWith('ffmpeg-') && d.includes('windows-x86_64'))
        .sort()
        .reverse();
      for (const dir of dirs) {
        const candidate = join(cacheDir, dir, 'org', 'bytedeco', 'ffmpeg', 'windows-x86_64', 'ffmpeg.exe');
        if (existsSync(candidate)) {
          cachedFfmpegPath = candidate;
          return candidate;
        }
      }
    }
  } catch {
    // Fallback below
  }
  cachedFfmpegPath = null;
  return null;
}

export async function repairWebmColorRange(raw: Buffer): Promise<{ buffer: Buffer; repaired: boolean }> {
  const ffmpeg = findBundledFfmpeg();
  if (!ffmpeg) return { buffer: raw, repaired: false };
  const token = randomBytes(6).toString('hex');
  const inFile = join(tmpdir(), `wnc-vod-${token}.in.webm`);
  const outFile = join(tmpdir(), `wnc-vod-${token}.out.webm`);
  try {
    await writeFile(inFile, raw);
    await new Promise<void>((resolve, reject) => {
      execFile(
        ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          inFile,
          '-c:v',
          'copy',
          '-bsf:v',
          'vp9_metadata=color_range=tv',
          '-f',
          'webm',
          outFile,
        ],
        { timeout: 10_000, windowsHide: true },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    const repaired = await readFile(outFile);
    return repaired.length > 0 ? { buffer: repaired, repaired: true } : { buffer: raw, repaired: false };
  } catch (error) {
    console.warn('[wnc-camera-proxy] WebM color_range repair failed:', error instanceof Error ? error.message : String(error));
    return { buffer: raw, repaired: false };
  } finally {
    void unlink(inFile).catch(() => {});
    void unlink(outFile).catch(() => {});
  }
}

export async function readRepairedWebmFile(absPath: string, size: number, mtimeMs: number): Promise<{ buffer: Buffer; repaired: boolean }> {
  const cacheKey = `file:${absPath}`;
  const cached = vodCache.get(cacheKey);
  const stamp = `${size}:${Math.floor(mtimeMs)}`;
  if (cached && cached.upstreamSize === size && cached.lastModified === stamp) {
    putVodCache(cacheKey, cached);
    return { buffer: cached.buffer, repaired: cached.repaired };
  }
  const repairKey = `${cacheKey}|${stamp}`;
  let job = vodRepairInflight.get(repairKey);
  if (!job) {
    job = readFile(absPath)
      .then((raw) => repairWebmColorRange(raw))
      .finally(() => {
        vodRepairInflight.delete(repairKey);
      });
    vodRepairInflight.set(repairKey, job);
  }
  const result = await job;
  putVodCache(cacheKey, {
    buffer: result.buffer,
    upstreamSize: size,
    lastModified: stamp,
    contentType: 'video/webm',
    repaired: result.repaired,
  });
  return result;
}

export function serveBufferWithRange(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  buffer: Buffer,
  contentType: string,
  extraHeaders: Record<string, string | string[]> = {},
  repaired = false,
) {
  const total = buffer.length;
  const baseHeaders: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(extraHeaders)) {
    const lower = k.toLowerCase();
    if (
      lower === 'content-type'
      || lower === 'content-length'
      || lower === 'content-range'
      || lower === 'content-encoding'
      || lower === 'accept-ranges'
      || lower === 'cache-control'
      || lower === 'etag'
      || lower === 'last-modified'
      || lower === 'x-frame-options'
    ) {
      continue;
    }
    baseHeaders[k] = v;
  }
  baseHeaders['Content-Type'] = contentType;
  baseHeaders['Accept-Ranges'] = 'bytes';
  baseHeaders['Cache-Control'] = 'no-store';
  baseHeaders['X-Frame-Options'] = 'SAMEORIGIN';
  baseHeaders['X-WNC-Vod-Repair'] = repaired ? 'tv-range' : 'passthrough';

  const isHead = (req.method || 'GET').toUpperCase() === 'HEAD';
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';

  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}`, 'Content-Length': '0' });
      res.end();
      return;
    }
    let start: number;
    let end: number;
    if (!m[1]) {
      const suffix = Number.parseInt(m[2], 10);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number.parseInt(m[1], 10);
      end = m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}`, 'Content-Length': '0' });
      res.end();
      return;
    }
    const slice = buffer.subarray(start, end + 1);
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(slice.length),
    });
    res.end(isHead ? undefined : slice);
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': String(total) });
  res.end(isHead ? undefined : buffer);
}

function putVodCache(key: string, entry: VodCacheEntry) {
  if (vodCache.has(key)) vodCache.delete(key);
  vodCache.set(key, entry);
  while (vodCache.size > VOD_CACHE_MAX_ENTRIES) {
    const oldest = vodCache.keys().next().value;
    if (oldest !== undefined) vodCache.delete(oldest);
    else break;
  }
}

function proxyWebmVodRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  upstreamPath: string,
  port: number,
  baseForwardHeaders: http.OutgoingHttpHeaders,
) {
  const upstreamHeaders: http.OutgoingHttpHeaders = { ...baseForwardHeaders };
  delete upstreamHeaders.range;
  delete upstreamHeaders['if-range'];
  delete upstreamHeaders['if-modified-since'];
  delete upstreamHeaders['if-none-match'];
  delete upstreamHeaders['accept-encoding'];

  const cached = vodCache.get(upstreamPath);
  if (cached) {
    // Always validate session cookies and file existence against Yawcam Ai before serving cached bytes.
    const headReq = http.request(
      { hostname: '127.0.0.1', port, path: upstreamPath, method: 'HEAD', headers: upstreamHeaders },
      (headRes) => {
        headRes.resume();
        const status = headRes.statusCode ?? 500;
        const upSize = Number.parseInt(String(headRes.headers['content-length'] ?? '0'), 10) || 0;
        const upLm = String(headRes.headers['last-modified'] ?? '');
        if (status === 200 && (upSize === 0 || upSize === cached.upstreamSize) && (!upLm || upLm === cached.lastModified)) {
          putVodCache(upstreamPath, cached);
          const outHeaders = sanitizeResponseHeaders(headRes.headers, port, false);
          serveBufferWithRange(req, res, cached.buffer, cached.contentType, outHeaders, cached.repaired);
          return;
        }
        if (status !== 200) {
          const outHeaders = sanitizeResponseHeaders(headRes.headers, port, false);
          res.writeHead(status, outHeaders);
          res.end();
          return;
        }
        vodCache.delete(upstreamPath);
        proxyWebmVodRequest(req, res, upstreamPath, port, baseForwardHeaders);
      },
    );
    headReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Upstream Yawcam Ai unreachable');
      }
    });
    headReq.end();
    return;
  }

  const upstreamReq = http.request(
    { hostname: '127.0.0.1', port, path: upstreamPath, method: 'GET', headers: upstreamHeaders },
    (upstreamRes) => {
      const status = upstreamRes.statusCode ?? 200;
      const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
      const isTextOrJson = contentType.includes('text/') || contentType.includes('json') || contentType.includes('html');
      const declaredSize = Number.parseInt(String(upstreamRes.headers['content-length'] ?? '0'), 10) || 0;
      const outHeaders = sanitizeResponseHeaders(upstreamRes.headers, port, false);

      // Yawcam Ai VodController returns FileSystemResource which may emit application/octet-stream instead of video/webm;
      // repair any non-text 200 OK .webm body so Chrome GPU decode never hits PIPELINE_ERROR_DECODE.
      if (status !== 200 || isTextOrJson || declaredSize > VOD_MAX_REPAIR_BYTES) {
        res.writeHead(status, outHeaders);
        upstreamRes.pipe(res);
        return;
      }

      const chunks: Buffer[] = [];
      let received = 0;
      let overflow = false;
      upstreamRes.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received <= VOD_MAX_REPAIR_BYTES) {
          chunks.push(chunk);
        } else {
          overflow = true;
        }
      });
      upstreamRes.on('end', () => {
        if (overflow) {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('VOD segment exceeds repair buffer limit');
          }
          return;
        }
        const raw = Buffer.concat(chunks);
        const lastModified = String(upstreamRes.headers['last-modified'] ?? '');
        const repairKey = `${upstreamPath}|${raw.length}|${lastModified}`;
        let job = vodRepairInflight.get(repairKey);
        if (!job) {
          job = repairWebmColorRange(raw).finally(() => {
            vodRepairInflight.delete(repairKey);
          });
          vodRepairInflight.set(repairKey, job);
        }
        void job.then((result) => {
          putVodCache(upstreamPath, {
            buffer: result.buffer,
            upstreamSize: raw.length,
            lastModified,
            contentType: 'video/webm',
            repaired: result.repaired,
          });
          if (!res.writableEnded) {
            serveBufferWithRange(req, res, result.buffer, 'video/webm', outHeaders, result.repaired);
          }
        });
      });
    },
  );

  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Upstream Yawcam Ai unreachable');
    }
  });
  res.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy();
  });
  upstreamReq.end();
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

  // Yawcam Ai writes full-range (pc) VP9 WebM for USB MJPEG webcams, which crashes Windows Chrome D3D11 GPU decode
  // with PIPELINE_ERROR_DECODE; transparently normalize color_range=tv (lossless BSF) and serve with HTTP 206 Range.
  const methodUpper = (req.method || 'GET').toUpperCase();
  const cleanPath = upstreamPath.split('?')[0].toLowerCase();
  if ((methodUpper === 'GET' || methodUpper === 'HEAD') && cleanPath.startsWith('/vod/') && cleanPath.endsWith('.webm')) {
    proxyWebmVodRequest(req, res, upstreamPath, port, headers);
    return;
  }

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
