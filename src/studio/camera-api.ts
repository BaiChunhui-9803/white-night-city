import type { APIContext, APIRoute } from 'astro';
import {
  buildCameraServiceSnapshot,
  CameraInputError,
  restartYawcamService,
  saveCameraSettings,
  setWindowsLogonAutostart,
  startYawcamService,
  stopYawcamService,
} from './camera-service.ts';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin) && (!site || site === 'same-origin' || site === 'none');
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const GET: APIRoute = async (context) => {
  if (!local(context)) return json({ error: 'Camera service console is available on the local preview.' }, 403);
  try {
    const force = context.url.searchParams.get('refresh') === '1';
    const snapshot = await buildCameraServiceSnapshot({ forceProbe: force });
    return json({ snapshot });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Failed to inspect local camera service.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Camera Service room for this action.' }, 403);
  }
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 32_000) return json({ error: 'The request is too large.' }, 413);

  try {
    const body = await request.json() as Record<string, unknown> | null;
    switch (body?.action) {
      case 'refresh': {
        const snapshot = await buildCameraServiceSnapshot({ forceProbe: true });
        return json({ snapshot });
      }
      case 'start': {
        const result = await startYawcamService();
        const snapshot = await buildCameraServiceSnapshot({ forceProbe: true });
        return json({ ...result, snapshot });
      }
      case 'stop': {
        const result = await stopYawcamService();
        const snapshot = await buildCameraServiceSnapshot({ forceProbe: true });
        return json({ ...result, snapshot });
      }
      case 'restart': {
        const result = await restartYawcamService();
        const snapshot = await buildCameraServiceSnapshot({ forceProbe: true });
        return json({ ...result, snapshot });
      }
      case 'save-settings': {
        saveCameraSettings({
          installDir: body.installDir,
          port: body.port,
          customRemoteUrl: body.customRemoteUrl,
          preferredLanIp: body.preferredLanIp,
          autoStart: body.autoStart,
        });
        const snapshot = await buildCameraServiceSnapshot({ forceProbe: true });
        return json({ message: '摄像头服务路径与远程访问设置已保存。', snapshot });
      }
      case 'set-autostart': {
        const messages: string[] = [];
        if (typeof body.autoStart === 'boolean') {
          saveCameraSettings({ autoStart: body.autoStart });
          messages.push(body.autoStart ? '已开启随平台自动后台拉起守护' : '已关闭随平台自动后台拉起');
        }
        if (typeof body.windowsLogonAutostart === 'boolean') {
          const res = await setWindowsLogonAutostart(body.windowsLogonAutostart);
          messages.push(res.message);
        }
        const snapshot = await buildCameraServiceSnapshot({ forceProbe: true });
        return json({ message: messages.join('；') || '自启设置已更新。', snapshot });
      }
      default:
        return json({ error: 'Unsupported camera service action.' }, 400);
    }
  } catch (error) {
    if (error instanceof CameraInputError) return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request body.' }, 400);
    return json({ error: error instanceof Error ? error.message : 'Camera service request failed.' }, 500);
  }
};
