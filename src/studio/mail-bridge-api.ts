import type { APIContext, APIRoute } from 'astro';
import { readMailWorkflowPrompt } from './mail-workflow-activity.ts';
import {
  buildMailBridgeSnapshot,
  clearMailBridgeDaemonLog,
  fetchFolderView,
  MailBridgeInputError,
  restartMailBridgeService,
  runAuthCheck,
  saveAndApplyMailBridgeSettings,
  sendMailViaBridge,
  startMailBridgeService,
  stopMailBridgeService,
  triggerPollOnce,
} from './mail-bridge-service.ts';

export const prerender = false;

function local(context: APIContext) {
  const site = context.request.headers.get('sec-fetch-site');
  const origin = context.request.headers.get('origin');
  return import.meta.env.DEV
    && ['localhost', '127.0.0.1', '[::1]'].includes(context.url.hostname)
    && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(context.clientAddress)
    && (!origin || origin === context.url.origin)
    && (!site || site === 'same-origin' || site === 'none');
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
  if (!local(context)) {
    return json({ error: '163 Mail Bridge console is available on the local preview.' }, 403);
  }
  try {
    if (context.url.searchParams.get('view') === 'prompt') {
      const ref = context.url.searchParams.get('ref') ?? '';
      if (!/^[a-f0-9]{64}$/.test(ref)) return json({ error: '无效的消息引用。' }, 400);
      const prompt = await readMailWorkflowPrompt(ref);
      return prompt ? json({ prompt }) : json({ error: '找不到这条消息的原文，请刷新时间轴后重试。' }, 404);
    }
    const probeAuth = context.url.searchParams.get('probe') === '1';
    const syncParam = context.url.searchParams.get('sync');
    const folderParam = context.url.searchParams.get('folder') || 'Antigravity';
    const snapshot = await buildMailBridgeSnapshot({
      probeAuth,
      syncFolder: syncParam === '1' ? folderParam : null,
      forceProc: context.url.searchParams.get('refresh') === '1',
    });
    return json({ snapshot });
  } catch (error) {
    if (error instanceof MailBridgeInputError) return json({ error: error.message }, error.status);
    return json({ error: error instanceof Error ? error.message : 'Failed to inspect 163 Mail Bridge.' }, 500);
  }
};

export const POST: APIRoute = async (context) => {
  const { request, url } = context;
  if (!local(context)
    || request.headers.get('origin') !== url.origin
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Use the local Observer Mail Bridge room for this action.' }, 403);
  }
  const size = Number(request.headers.get('content-length'));
  if (!size || size > 64_000) return json({ error: 'The request is too large.' }, 413);

  try {
    const body = await request.json() as Record<string, unknown> | null;
    switch (body?.action) {
      case 'refresh': {
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        return json({ snapshot });
      }
      case 'start-service': {
        const res = await startMailBridgeService();
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        return json({ ...res, snapshot });
      }
      case 'stop-service': {
        const res = await stopMailBridgeService();
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        return json({ ...res, snapshot });
      }
      case 'restart-service': {
        const res = await restartMailBridgeService();
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        return json({ ...res, snapshot });
      }
      case 'save-settings': {
        const res = await saveAndApplyMailBridgeSettings({
          pollSeconds: body.pollSeconds,
          archiveFolder: body.archiveFolder,
          autoFileInbound: body.autoFileInbound,
          autoStart: body.autoStart,
          model: body.model,
          restartIfRunning: body.restartIfRunning,
        });
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        return json({ ...res, snapshot });
      }
      case 'clear-log': {
        const res = clearMailBridgeDaemonLog();
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        return json({ ...res, snapshot });
      }
      case 'check-auth': {
        const auth = await runAuthCheck();
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        const message = auth.smtpOk && auth.imapOk
          ? `SMTP SSL (${auth.smtpHost}:${auth.smtpPort}) 与 IMAP SSL (${auth.imapHost}:${auth.imapPort}) 连通正常。`
          : `连通检查异常：SMTP=${auth.smtpOk ? 'OK' : (auth.smtpDetail ?? 'FAIL')}，IMAP=${auth.imapOk ? 'OK' : (auth.imapDetail ?? 'FAIL')}`;
        return json({ ok: Boolean(auth.smtpOk && auth.imapOk), message, snapshot });
      }
      case 'list-folder': {
        const folder = typeof body.folder === 'string' && body.folder.trim() ? body.folder.trim() : 'Antigravity';
        const limit = typeof body.limit === 'number' ? body.limit : 20;
        const folderView = await fetchFolderView(folder, limit);
        const snapshot = await buildMailBridgeSnapshot();
        const message = folderView.error
          ? `同步文件夹 ${folder} 失败：${folderView.error}`
          : `已只读同步云端文件夹 ${folderView.folder}（共 ${folderView.total} 封，未读 ${folderView.unread} 封）。`;
        return json({ ok: !folderView.error, message, folderView, snapshot });
      }
      case 'poll-now': {
        const dryRun = Boolean(body.dryRun);
        const poll = await triggerPollOnce({ dryRun });
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        const message = !poll.ok
          ? `拉取回信失败：${poll.error ?? '未知错误'}`
          : poll.eventsCount > 0
            ? `${dryRun ? '[演练] ' : ''}检测到 ${poll.eventsCount} 条匹配邮件事件（监听：${poll.watchedFolders.join(', ')}）。`
            : `${dryRun ? '[演练] ' : ''}已完成一轮 IMAP 巡检，暂无新的远端回信（监听：${poll.watchedFolders.join(', ')}）。`;
        return json({ ok: poll.ok, message, poll, snapshot });
      }
      case 'send-mail': {
        const result = await sendMailViaBridge({
          to: body.to,
          subject: body.subject,
          body: body.body,
          folder: body.folder,
          flag: body.flag,
          inReplyTo: body.inReplyTo,
          conversationId: body.conversationId,
          attachments: body.attachments,
        });
        if (result.ok && result.targetFolder) {
          await fetchFolderView(result.targetFolder, 20);
        }
        const snapshot = await buildMailBridgeSnapshot({ forceProc: true });
        const folderNote = result.filed
          ? `并已自动归档至 ${result.targetFolder}${result.flagged ? '（红旗标星）' : ''}`
          : (result.verified ? `（已送达 ${result.targetFolder ?? 'INBOX'}）` : '');
        const message = result.ok
          ? `邮件已发送至 ${result.to.join(', ')}${folderNote}。`
          : `发信未成功：${result.error ?? '请检查 SMTP 状态'}`;
        return json({ ok: result.ok, message, result, snapshot });
      }
      default:
        return json({ error: 'Unsupported mail bridge action.' }, 400);
    }
  } catch (error) {
    if (error instanceof MailBridgeInputError) return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON request body.' }, 400);
    return json({ error: error instanceof Error ? error.message : 'Mail bridge request failed.' }, 500);
  }
};
