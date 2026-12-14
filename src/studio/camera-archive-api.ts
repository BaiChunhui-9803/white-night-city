import type { APIContext, APIRoute } from 'astro';
import { listCameraArchive, saveYawcamRetentionPolicy } from './camera-archive.ts';
import {
  CameraInputError,
  probeYawcamHttp,
  readStoredCameraSettings,
  inspectYawcamInstall,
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
  if (!local(context)) return json({ error: 'Camera archive is available on the local preview.' }, 403);
  try {
    const deviceId = context.url.searchParams.get('device') ?? '';
    const date = context.url.searchParams.get('date') ?? '';
    const archive = listCameraArchive({ deviceId, date });
    return json({ archive });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Failed to list camera recordings.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context) || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Camera Service room for this action.' }, 403);
  }
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 16_000) return json({ error: 'The request is too large.' }, 413);

  try {
    const body = await request.json() as Record<string, unknown> | null;
    if (body?.action !== 'update-retention') {
      return json({ error: 'Unsupported camera archive action.' }, 400);
    }

    const restartService = body.restartService !== false;
    let shouldRestart = false;
    if (restartService) {
      const settings = readStoredCameraSettings();
      const install = inspectYawcamInstall(settings.installDir);
      const probe = await probeYawcamHttp(install.configPort ?? settings.port);
      if (probe.reachable) {
        if (install.installationError) throw new CameraInputError(install.installationError);
        shouldRestart = true;
        await stopYawcamService();
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    const policy = saveYawcamRetentionPolicy({
      useMaxVideoDays: body.useMaxVideoDays,
      maxVideoDays: body.maxVideoDays,
      useMaxVideoSize: body.useMaxVideoSize,
      maxVideoSizeGb: body.maxVideoSizeGb,
      deleteRelatedEvent: body.deleteRelatedEvent,
    });

    let restartNote = '（配置已写入，重启 Yawcam Ai 后生效）';
    if (shouldRestart) {
      await startYawcamService();
      restartNote = '（已自动安全重启 Yawcam Ai 使策略立即生效）';
    }

    const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
    const date = typeof body.date === 'string' ? body.date : '';
    const archive = listCameraArchive({ deviceId, date });
    const parts: string[] = [];
    if (policy.useMaxVideoDays) parts.push(`最长 ${policy.maxVideoDays} 天`);
    if (policy.useMaxVideoSize) parts.push(`容量上限 ${policy.maxVideoSizeGb} GB`);
    return json({
      policy,
      archive,
      message: `录像存储策略已更新为：${parts.join(' / ') || '无自动清理限制'}${restartNote}`,
    });
  } catch (error) {
    if (error instanceof CameraInputError) return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request body.' }, 400);
    return json({ error: error instanceof Error ? error.message : 'Failed to update retention policy.' }, 500);
  }
};
