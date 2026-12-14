import assert from 'node:assert/strict';
import { buildWorkflows } from '../src/data/mail-workflow.ts';
import { readMailWorkflowSource } from '../src/studio/mail-workflow-source.ts';
import { enrichMailWorkflow, readMailWorkflowPrompt } from '../src/studio/mail-workflow-activity.ts';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendServiceEvent,
  buildUnifiedHistory,
  MailBridgeInputError,
  parseAuditLog,
  parseSentHistory,
  parseServiceEvents,
  parseThreadRegistry,
  readSanitizedAuthMetadata,
  readServiceSettings,
  validateAttachmentPaths,
  validateFolderName,
  writeServiceSettings,
} from '../src/studio/mail-bridge-service.ts';

const sandbox = mkdtempSync(join(tmpdir(), 'wnc-mail-bridge-test-'));
try {
  // 1. Secret metadata sanitization: auth_code must NEVER leak into returned object or JSON.
  const secretPath = join(sandbox, 'netease_163_smtp.json');
  const fakeSecret = 'TOP_SECRET_AUTH_CODE_DO_NOT_LEAK_9999';
  writeFileSync(secretPath, JSON.stringify({
    address: 'tester@163.com',
    smtp_host: 'smtp.163.com',
    smtp_port: 465,
    imap_host: 'imap.163.com',
    imap_port: 993,
    auth_code: fakeSecret,
  }), 'utf8');

  const sanitized = readSanitizedAuthMetadata(secretPath);
  assert.equal(sanitized.address, 'tester@163.com');
  assert.equal(sanitized.secretConfigured, true);
  assert.equal(JSON.stringify(sanitized).includes(fakeSecret), false, 'auth_code must never leak');
  assert.equal('auth_code' in sanitized, false);

  // 2. Attachment guard: rejects sensitive filenames & missing files, allows normal files.
  const okFile = join(sandbox, 'figure.png');
  writeFileSync(okFile, Buffer.from([137, 80, 78, 71]));
  assert.deepEqual(validateAttachmentPaths([okFile]), [okFile]);
  assert.throws(
    () => validateAttachmentPaths([secretPath]),
    (err) => err instanceof MailBridgeInputError && err.status === 403,
  );
  assert.throws(
    () => validateAttachmentPaths([join(sandbox, 'missing-file.pdf')]),
    (err) => err instanceof MailBridgeInputError && err.status === 400,
  );

  // 3. Folder validation
  assert.equal(validateFolderName(''), 'Antigravity');
  assert.equal(validateFolderName('Antigravity/Paper'), 'Antigravity/Paper');
  assert.throws(() => validateFolderName('Antigravity"bad'), MailBridgeInputError);
  assert.throws(() => validateFolderName('Antigravity\\bad'), MailBridgeInputError);

  // 4. Persistent service settings validation & round-trip
  const settingsPath = join(sandbox, 'service_settings.json');
  const saved = writeServiceSettings({
    pollSeconds: 45,
    archiveFolder: 'Antigravity/Paper',
    autoFileInbound: false,
    autoStart: true,
    model: 'flash',
  }, settingsPath);
  assert.equal(saved.pollSeconds, 45);
  assert.equal(saved.archiveFolder, 'Antigravity/Paper');
  assert.equal(saved.autoFileInbound, false);
  assert.equal(saved.autoStart, true);
  assert.equal(saved.model, 'flash');
  assert.ok(saved.updatedAt);

  const reloaded = readServiceSettings(settingsPath);
  assert.equal(reloaded.pollSeconds, 45);
  assert.equal(reloaded.autoStart, true);
  assert.equal(reloaded.model, 'flash');

  assert.throws(() => writeServiceSettings({ pollSeconds: 5 }, settingsPath), MailBridgeInputError);
  assert.throws(() => writeServiceSettings({ pollSeconds: 9999 }, settingsPath), MailBridgeInputError);
  assert.throws(() => writeServiceSettings({ model: 'unknown-tier' }, settingsPath), MailBridgeInputError);

  // 5. Thread registry + sent history hydration (deduplicates by message_id & keeps legacy records)
  const regPath = join(sandbox, 'thread_registry.json');
  writeFileSync(regPath, JSON.stringify({
    by_message_id: {
      '<old@163.com>': {
        conversation_id: '11111111-1111-1111-1111-111111111111',
        subject: 'Older subject',
        sent_at: '2026-12-10T01:00:00+00:00',
      },
      '<new@163.com>': {
        conversation_id: '0554b078-f9c8-42ba-b113-c17bbba89346',
        short_id: '0554b078',
        subject: 'DyIM-CHRL 论文图5',
        folder: 'Antigravity/Paper',
        sent_at: '2026-12-11T08:44:51+00:00',
        attachments: ['fig5.png'],
      },
    },
  }), 'utf8');
  const threads = parseThreadRegistry(regPath);
  assert.equal(threads.length, 2);
  assert.equal(threads[0].shortId, '0554b078');
  assert.equal(threads[0].folder, 'Antigravity/Paper');
  assert.equal(threads[1].shortId, '11111111');
  assert.equal(threads[1].folder, 'Antigravity');

  const sentPath = join(sandbox, 'sent_history.jsonl');
  writeFileSync(sentPath, JSON.stringify({
    ts: '2026-12-11T08:44:51+00:00',
    source: 'wnc-ui',
    from: 'tester@163.com',
    to: ['tester@163.com'],
    subject: 'DyIM-CHRL 论文图5',
    body_preview: '附上修改好的图5',
    message_id: '<new@163.com>',
    conversation_id: '0554b078-f9c8-42ba-b113-c17bbba89346',
    short_id: '0554b078',
    folder: 'Antigravity/Paper',
    verified: true,
    filed: true,
    flagged: true,
    attachments: [{ filename: 'fig5.png', bytes: 12345, mime: 'image/png' }],
    ok: true,
  }) + '\n', 'utf8');

  const sent = parseSentHistory(sentPath, threads, 20);
  assert.equal(sent.length, 2, 'Should keep sent_history row and hydrate legacy <old@163.com> without duplicating <new@163.com>');
  assert.equal(sent[0].messageId, '<new@163.com>');
  assert.equal(sent[0].flagged, true);
  assert.equal(sent[0].bodyPreview, '附上修改好的图5');
  assert.equal(sent[1].messageId, '<old@163.com>');

  // 6. Audit JSONL + Service events + Unified history aggregation
  const auditDir = join(sandbox, 'state');
  mkdirSync(auditDir, { recursive: true });
  const auditPath = join(auditDir, 'dispatch_audit.jsonl');
  writeFileSync(auditPath, [
    JSON.stringify({
      ts: '2026-12-11T09:00:00Z',
      folder: 'INBOX',
      uid: 101,
      from: 'tester@163.com',
      message_id: '<reply1@163.com>',
      in_reply_to: '<new@163.com>',
      subject: 'Re: DyIM-CHRL 论文图5',
      body_preview: '请把字体调大',
      attachments: ['notes.txt'],
      route: { tier: 'tier2_rfc_header', mode: 'send_message', conversation_id: '0554b078-f9c8-42ba-b113-c17bbba89346' },
      dispatch: { ok: true, event: 'sent_to_agy', mode: 'send_message_as_user', tier: 'tier2_rfc_header', conversation_id: '0554b078-f9c8-42ba-b113-c17bbba89346', target_folder: 'Antigravity' },
      filed_to: 'Antigravity',
    }),
    '{corrupt json line',
    JSON.stringify({
      ts: '2026-12-11T09:05:00Z',
      folder: 'INBOX',
      uid: 102,
      message_id: '<cmd@163.com>',
      subject: '[AGY] 检查 v27 进度',
      dispatch: { ok: false, mode: 'new_conversation', tier: 'tier4_standalone_command', error: 'agentapi timeout' },
      filed_to: 'Antigravity',
    }),
  ].join('\n'), 'utf8');

  const audits = parseAuditLog(auditPath, 10);
  assert.equal(audits.length, 2);
  assert.equal(audits[0].ok, false);
  assert.equal(audits[1].bodyPreview, '请把字体调大');
  assert.equal(audits[1].inReplyTo, '<new@163.com>');
  assert.equal(audits[1].event, 'sent_to_agy');
  assert.deepEqual(audits[1].attachments, ['notes.txt']);

  const eventsPath = join(auditDir, 'service_events.jsonl');
  appendServiceEvent({ action: 'start', ok: true, summary: '启动回信守护成功', detail: 'poll=30s', pid: 4321 }, eventsPath);
  const events = parseServiceEvents(eventsPath, 10);
  assert.equal(events.length, 1);
  assert.equal(events[0].pid, 4321);

  const unified = buildUnifiedHistory(sent, audits, events, threads, 50);
  assert.equal(unified.stats.totalOutbound, 2);
  assert.equal(unified.stats.totalInbound, 2);
  assert.equal(unified.stats.totalServiceEvents, 1);
  assert.equal(unified.stats.totalErrors, 1);
  assert.equal(unified.stats.activeThreads, 2);
  assert.equal(unified.history.length, 5);
  assert.equal(unified.history[0].kind, 'service', 'Most recent event appears first');

  // One shared pair of conversations can carry several overlapping review steps.
  const agy = '11111111-1111-1111-1111-111111111111';
  const codex = '22222222-2222-2222-2222-222222222222';
  const start = Date.parse('2026-01-01T09:00:00Z');
  const at = minute => start + minute * 60000;
  const iso = minute => new Date(at(minute)).toISOString();
  const state = join(sandbox, '.gemini', 'config', 'sidecars', 'email-163-reply-bridge', 'state');
  mkdirSync(state, { recursive: true });
  const writeState = (name, value) => writeFileSync(join(state, name + '.json'), JSON.stringify(value));
  writeState('dyim_review', {
    phase: 'waiting', step: 2, pending: false,
    sent: [
      { mid: '<one>', step: 1, subject: 'First task', action: 'start', at: iso(0) },
      { mid: '<two>', step: 2, subject: 'Second task', action: 'done', at: iso(30) },
    ],
  });
  writeState('dyim_handoff', { first: { step: 1, kind: 'done', status: 'needs_resume', time: iso(33), marker: 'review-first' } });
  writeState('dyim_handoff_status', {
    step: 2, event: 'first', decision: 'await_receipt', phase: 'waiting', pending: false, at: iso(34),
  });
  const priorHome = process.env.WNC_MAIL_HOME;
  const priorContent = process.env.WNC_CONTENT_DIR;
  process.env.WNC_MAIL_HOME = sandbox;
  process.env.WNC_CONTENT_DIR = sandbox;
  const { source, handoffMarkers } = readMailWorkflowSource();
  if (priorHome === undefined) delete process.env.WNC_MAIL_HOME;
  else process.env.WNC_MAIL_HOME = priorHome;
  if (priorContent === undefined) delete process.env.WNC_CONTENT_DIR;
  else process.env.WNC_CONTENT_DIR = priorContent;
  const review = source.reviews[0];
  assert.equal(review.state.handoffStep, 1);
  Object.assign(review, { codexId: codex, agyId: agy });
  const turn = (agent, minute) => ({ agent, taskId: agent === 'codex' ? codex : agy, turnId: String(minute),
    title: agent + ' chat', directionId: 'shared', direction: 'Tests', start: at(minute), end: at(minute + 1),
    exchange: true, observed: at(55) });
  source.turns = [turn('codex', -100), turn('codex', 4), turn('antigravity', 12), turn('codex', 50)];
  source.markers = [
    { messageId: '<reply>', at: at(10) - 1500, kind: 'received' },
    { messageId: '<reply>', at: at(11), kind: 'working' },
    { messageId: '<failed>', at: at(32), kind: 'response' },
  ];
  const inbound = { ...audits[1], messageId: '<reply>', conversationId: agy, inReplyTo: null,
    subject: '回复：Re: First task', ts: iso(10) };
  const snapshot = {
    workflow: source,
    threads: [{ ...threads[0], messageId: '<reply>', inReplyTo: '<reply>', conversationId: agy }],
    sentHistory: [{ ...sent[0], messageId: '<two>', subject: 'Second task', conversationId: agy,
      ts: iso(30), inReplyTo: '<reply>' }],
    audits: [inbound, { ...inbound, ts: iso(9), ok: false },
      { ...inbound, from: 'other@example.org', messageId: '<failed>', inReplyTo: '<two>', subject: 'Different subject', ts: iso(31), ok: false }],
  };
  const flows = buildWorkflows(snapshot);
  const first = flows.find(t => t.id === 'review:dyim:1');
  const second = flows.find(t => t.id === 'review:dyim:2');
  const combined = flows[0];
  assert.equal(combined.kind, 'all');
  assert.equal(combined.events.filter(e => e.mail).length, 4);
  assert.equal(new Set(combined.events.map(e => e.id)).size, combined.events.length);
  assert.ok(combined.events.every((e, i, list) => !i || list[i - 1].at <= e.at));
  assert.ok(combined.events.every(e => e.at >= start), 'late observations do not shift an old turn into a new task');
  assert.deepEqual(first.events.filter(e => e.mail).map(e => e.mail.messageId), ['<one>', '<reply>']);
  assert.equal(first.events.find(e => e.kind === 'inbound').at, at(10) - 1500);
  assert.equal(first.events.filter(e => e.kind === 'activity').length, 1);
  assert.equal(first.status, '等待交接服务回执');
  assert.equal(second.status, '等待回信');
  assert.equal(second.events.find(e => e.kind === 'outbound').follows, first.id);
  assert.ok(second.events.some(e => e.kind === 'inbound' && e.failed));
  assert.ok(!second.events.some(e => e.kind === 'activity' || e.kind === 'handoff'));
  assert.equal(flows.find(t => t.kind === 'direction').events.filter(e => e.mail).length, 4);
  assert.ok(!flows.find(t => t.id === 'session:' + agy).events.some(e => e.agent === 'codex'));
  // Verify both agent log parsers with an isolated rollout and a matching system-delivered email.
  const savedCodex = process.env.WNC_CODEX_HOME;
  const savedAgy = process.env.WNC_ANTIGRAVITY_HOME;
  const logDir = join(sandbox, 'brain', agy, '.system_generated', 'logs');
  mkdirSync(join(sandbox, 'sessions'));
  mkdirSync(logDir, { recursive: true });
  const writeLog = (path, entries) => writeFileSync(path, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  const tid = '33333333-3333-3333-3333-333333333333';
  source.turns[1].turnId = tid;
  writeLog(join(sandbox, 'sessions', 'rollout-2026-01-01-' + codex + '.jsonl'), [
    { timestamp: iso(4), type: 'event_msg', payload: { type: 'task_started', turn_id: tid } },
    { timestamp: iso(4), type: 'event_msg', payload: { type: 'item_completed', item: {
      type: 'UserMessage', content: [{ type: 'text', text: '【论文邮件交接 review-first】\n请接收第一轮修改' }],
    } } },
    { timestamp: iso(5), type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Acknowledged' } },
  ]);
  writeLog(join(logDir, 'transcript.jsonl'), [
    { type: 'SYSTEM_MESSAGE', content: 'Mail <reply>', created_at: iso(10) },
    { type: 'GENERIC', created_at: iso(11) },
    { type: 'PLANNER_RESPONSE', created_at: iso(12), content: 'Answer', status: 'DONE' },
    { type: 'ERROR_MESSAGE', created_at: iso(13) },
  ]);
  try {
    process.env.WNC_CODEX_HOME = sandbox;
    process.env.WNC_ANTIGRAVITY_HOME = sandbox;
    await enrichMailWorkflow(source, snapshot.audits, handoffMarkers);
  } finally {
    if (savedCodex === undefined) delete process.env.WNC_CODEX_HOME;
    else process.env.WNC_CODEX_HOME = savedCodex;
    if (savedAgy === undefined) delete process.env.WNC_ANTIGRAVITY_HOME;
    else process.env.WNC_ANTIGRAVITY_HOME = savedAgy;
  }
  assert.deepEqual(source.markers.map(m => m.kind), ['received', 'working', 'response']);
  assert.deepEqual(source.turns[1].handoff, { key: 'dyim', step: 1, at: at(4) });
  assert.equal(source.turns[1].summary, 'Acknowledged');
  assert.ok(!JSON.stringify(source).includes('review-first'));
  const matched = buildWorkflows(snapshot);
  assert.equal(matched[0].events.filter(e => e.kind === 'delivery').length, 1);
  const delivered = matched[0].events.find(e => e.kind === 'delivery');
  assert.equal(await readMailWorkflowPrompt(delivered.promptRef), '请接收第一轮修改');
  assert.ok(!JSON.stringify(snapshot.workflow).includes('请接收第一轮修改'));
  assert.ok(matched.find(t => t.id === first.id).events.some(e => e.kind === 'delivery'));
  assert.equal(matched.find(t => t.id === first.id).status, 'Codex 已接收交接');
  assert.equal(matched[0].events.find(e => e.kind === 'delivery').mode, 'auto');
  assert.ok(!matched[0].events.some(e => e.label === '等待恢复 Codex 会话'));
  review.handoffs.push({ step: 1, kind: 'done', status: 'queued', at: at(60) });
  assert.equal(buildWorkflows(snapshot).find(t => t.id === first.id).status, '已排入 Codex 队列',
    'an older receipt cannot clear a later pending delivery of the same step');
  review.handoffs.pop();
  assert.ok(!matched.find(t => t.id === second.id).events.some(e => e.kind === 'delivery'));
  delete source.turns[1].handoff;
  const noMail = buildWorkflows({ workflow: { ...source, reviews: [] }, sentHistory: [], audits: [], threads: [] });
  assert.equal(noMail[0].kind, 'direction');
  assert.equal(noMail[0].events.length, 4);
  assert.equal(noMail[0].status, '');
  // Direct messages are independent of email windows and a stale dispatch index.
  const now = Date.now() - 3_600_000;
  const instant = second => new Date(now + second * 1000).toISOString();
  const turnKey = n => 'cccccccc-1111-4444-aaaa-' + String(n).padStart(12, '0');
  const begin = (n, trigger) => ({ type: 'event_msg', timestamp: instant(n),
    payload: { type: 'task_started', turn_id: turnKey(n), turn_attribution: { turn_trigger: trigger } } });
  const question = (n, text) => ({ type: 'event_msg', timestamp: instant(n),
    payload: { type: 'item_completed', item: { type: 'UserMessage', id: turnKey(n + 50), content: [{ type: 'text', text }] } } });
  const human = (n, text, author = 'USER_EXPLICIT') => ({ type: 'USER_INPUT', source: author,
    created_at: instant(n), step_index: n, content: '<USER_REQUEST>\n' + text + '\n</USER_REQUEST><ADDITIONAL_METADATA>PRIVATE-META</ADDITIONAL_METADATA>' });
  const system = (n, sender, body) => ({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', step_index: n, created_at: instant(n),
    content: '[Message] timestamp=' + instant(n - 1) + ' sender=' + sender + ' priority=MESSAGE_PRIORITY_HIGH content=' + body });
  const directSource = { turns: [{ ...turn('codex', 4), turnId: turnKey(1) }], unavailable: [], syncedAt: null,
    reviews: [{ ...review, cards: [], handoffs: [], state: null }] };
  const logPath = join(sandbox, 'sessions', 'rollout-2026-01-01-' + codex + '.jsonl');
  const longMessage = '请核对图 5\n' + '跨行的长内容'.repeat(4200) + '\n最后一行';
  const codexLog = [
    begin(1, 'composer'), question(2, longMessage),
    { type: 'event_msg', timestamp: instant(2), payload: { type: 'user_message', message: longMessage } },
    question(3, '加上对照组'), question(3, '加上对照组'),
    begin(4, 'edit_user_message'), question(5, '修改要求'),
    begin(6, 'automation_heartbeat_scheduled'), question(7, 'PRIVATE-CRON-PROMPT'),
    begin(8, 'queue'), question(9, '队列来源不明确'),
    begin(10, 'composer'), question(11, '第一行\n授权码 PRIVATE-CREDENTIAL'),
    { type: 'event_msg', timestamp: instant(12), payload: { type: 'task_complete', last_agent_message: 'PRIVATE-ANSWER' } },
    begin(13, 'composer'), question(14, '# AGENTS.md instructions\nPRIVATE-META'),
    question(15, '【论文邮件交接 review-first】PRIVATE-SPOOF'),
  ];
  writeLog(logPath, codexLog);
  writeLog(join(sandbox, 'sessions', 'rollout-2026-01-02-' + codex + '_' + turnKey(91) + '.jsonl'), codexLog);
  writeLog(join(logDir, 'transcript.jsonl'), [
    human(20, '手动的 AGY 消息\n进一步分析'), human(21, 'PRIVATE-SYSTEM-TEXT', 'SYSTEM'),
    { ...human(21, '同一编号的补充消息'), step_index: 20 },
    { ...human(21, '同一编号的补充消息'), step_index: 20 },
    human(22, '[远端邮件触发指令 · 来自 user@example.com]\nPRIVATE-MAIL-TEXT'),
    system(23, 'system', '【Codex 协作｜分工】PRIVATE-AGENT-PROMPT'),
    { type: 'PLANNER_RESPONSE', created_at: instant(23), status: 'DONE', content: 'PRIVATE-TOOL', tool_calls: [{ name: 'read_file' }] },
    { type: 'PLANNER_RESPONSE', created_at: instant(23), status: 'DONE', content: '已核对实验进度' },
    system(24, agy + '/task-6092', 'PRIVATE-JOB-PROMPT'), system(25, agy + '/task-6092', 'Task id "x" finished'),
    system(26, 'system', 'Unrelated service notice'),
    human(27, '隐藏 user@example.com 和 https://example.org/path'),
  ]);
  try {
    process.env.WNC_CODEX_HOME = sandbox;
    process.env.WNC_ANTIGRAVITY_HOME = sandbox;
    await enrichMailWorkflow(directSource, [], new Map());
    await enrichMailWorkflow(directSource, [], new Map());
  } finally {
    if (savedCodex === undefined) delete process.env.WNC_CODEX_HOME;
    else process.env.WNC_CODEX_HOME = savedCodex;
    if (savedAgy === undefined) delete process.env.WNC_ANTIGRAVITY_HOME;
    else process.env.WNC_ANTIGRAVITY_HOME = savedAgy;
  }
  assert.ok(!JSON.stringify(directSource).match(/PRIVATE-|review-first|example\.(org|com)/));
  const directSnap = { workflow: directSource, audits: [], sentHistory: [], threads: [] };
  const directFlows = buildWorkflows(directSnap);
  const direct = directFlows[0].events;
  assert.equal(directFlows[0].kind, 'all', 'bound sessions still have a timeline with no mail');
  assert.equal(direct.length, 14);
  assert.equal(direct.length, new Set(direct.map(e => e.id)).size);
  assert.deepEqual(direct.filter(e => e.mode === 'manual').map(e => e.input),
    ['direct', 'direct', 'edit', 'direct', 'direct', 'direct', 'direct', 'direct']);
  assert.deepEqual(direct.filter(e => e.mode === 'auto').map(e => e.input), ['scheduled', 'mail', 'agent', 'agentReply', 'scheduled']);
  assert.equal(direct.filter(e => e.mode === 'unknown').length, 1);
  assert.equal(direct[0].at, now + 2000);
  assert.equal(await readMailWorkflowPrompt(direct[0].promptRef), longMessage);
  assert.ok(!JSON.stringify(directSource).includes('最后一行'), 'The timeline only contains a short excerpt.');
  assert.equal(await readMailWorkflowPrompt(direct[1].promptRef), '加上对照组');
  assert.equal(await readMailWorkflowPrompt(direct.find(e => e.at === now + 20000).promptRef), '手动的 AGY 消息\n进一步分析');
  assert.equal(await readMailWorkflowPrompt(direct.find(e => e.at === now + 21000).promptRef), '同一编号的补充消息');
  assert.equal(direct.find(e => e.at === now + 11000).promptRef, undefined, 'Hidden credential messages stay hidden.');
  assert.ok(direct.filter(e => ['scheduled', 'mail', 'agentReply'].includes(e.input)).every(e => !e.promptRef));
  assert.equal(await readMailWorkflowPrompt('not-a-registered-message'), null);
  assert.equal(direct[1].detail, '加上对照组');
  assert.equal(direct.find(e => e.kind === 'delivery').sentAt, now + 22000);
  assert.equal(direct.find(e => e.at === now + 20000).detail, '手动的 AGY 消息 · 进一步分析');
  assert.deepEqual(direct.filter(e => e.at === now + 21000).map(e => e.detail), ['同一编号的补充消息']);
  assert.equal(direct.find(e => e.input === 'agentReply').detail, '已核对实验进度');
  const withMail = buildWorkflows({ ...snapshot, auth: { address: inbound.from },
    workflow: { ...directSource, reviews: [review] } });
  assert.ok(withMail[0].events.some(e => e.at === now + 2000 && !e.origins));
  assert.ok(!withMail.find(t => t.id === first.id).events.some(e => e.at === now + 2000));
  assert.equal(withMail[0].events.find(e => e.kind === 'outbound' && e.mail.messageId === '<two>').mode, 'manual');
  assert.equal(withMail[0].events.find(e => e.kind === 'inbound' && e.mail.messageId === '<reply>').mode, 'manual');
  assert.equal(withMail[0].events.find(e => e.kind === 'inbound' && e.mail.messageId === '<failed>').mode, 'unknown');
  // The AGY inbox is independent of its transcript. Reconcile by validated
  // recipient, body and embedded timestamp, never by title or nearest time.
  const inbox = join(sandbox, 'brain', agy, '.system_generated', 'messages');
  mkdirSync(join(inbox, 'undelivered'), { recursive: true });
  const messageId = turnKey(77);
  const otherId = turnKey(78);
  const receipt = (id, content, recipient = agy) => writeFileSync(join(inbox, id + '.json'), JSON.stringify({
    id, recipient, content, sender: 'system', timestamp: instant(22),
    renderDetails: { messageTitle: 'Codex 复核结果 · MM8' },
  }));
  receipt(messageId, '【Codex 协作｜分工】PRIVATE-AGENT-PROMPT');
  receipt(otherId, '【Codex 协作｜核对】PRIVATE-OTHER');
  receipt(turnKey(79), '【Codex 协作｜分工】PRIVATE-AGENT-PROMPT', codex);
  writeFileSync(join(inbox, 'undelivered', otherId), '');
  writeFileSync(join(inbox, 'read.json'), JSON.stringify({ [messageId]: true }));
  const loadReceipts = async () => {
    const data = { ...directSource, turns: [], markers: [], unavailable: [] };
    await enrichMailWorkflow(data, [], new Map());
    assert.deepEqual(data.unavailable, []);
    assert.ok(!JSON.stringify(data).includes('PRIVATE-'));
    return buildWorkflows({ ...directSnap, workflow: data })[0].events.filter(e => e.input === 'agent');
  };
  try {
    process.env.WNC_CODEX_HOME = sandbox;
    process.env.WNC_ANTIGRAVITY_HOME = sandbox;
    const records = await loadReceipts();
    assert.equal(records.length, 2);
    const readMessage = records.find(e => e.receipt.id === messageId);
    const pending = records.find(e => e.receipt.id === otherId);
    assert.equal(await readMailWorkflowPrompt(readMessage.promptRef), '【Codex 协作｜分工】PRIVATE-AGENT-PROMPT');
    assert.equal(await readMailWorkflowPrompt(pending.promptRef), '【Codex 协作｜核对】PRIVATE-OTHER');
    assert.equal(readMessage.receipt.status, 'read');
    assert.equal(readMessage.receipt.step, 23);
    assert.equal(readMessage.at, now + 23000);
    assert.equal(readMessage.session, agy);
    assert.equal(pending.receipt.status, 'pending');
    assert.equal(pending.kind, 'handoff');
    assert.equal(pending.receipt.receivedAt, undefined);
    assert.equal(pending.at, now + 22000);
    rmSync(join(inbox, 'undelivered', otherId));
    writeFileSync(join(inbox, 'read.json'), JSON.stringify({ [otherId]: true }));
    const changed = await loadReceipts();
    assert.equal(changed.length, 2);
    assert.equal(changed.find(e => e.id === pending.id).receipt.status, 'read');
    assert.equal(changed.find(e => e.id === readMessage.id).receipt.status, 'received');
    assert.equal(changed.find(e => e.id === pending.id).receipt.receivedAt, undefined);
    assert.equal(changed.find(e => e.id === pending.id).promptRef, pending.promptRef);
    receipt(otherId, '【Codex 同步】第一行\n密码：PRIVATE-PASSWORD\n' + 'a'.repeat(7500) + '\n最后一行');
    assert.equal(await readMailWorkflowPrompt(pending.promptRef), null, 'An old reference cannot read a replaced message.');
    const updated = (await loadReceipts()).find(e => e.receipt.id === otherId);
    const prompt = await readMailWorkflowPrompt(updated.promptRef);
    assert.ok(prompt.startsWith('【Codex 同步】第一行\n'));
    assert.ok(prompt.endsWith('最后一行') && !prompt.includes('PRIVATE-PASSWORD'));
    assert.ok(prompt.length > 7500);
    rmSync(join(inbox, otherId + '.json'));
    assert.equal(await readMailWorkflowPrompt(updated.promptRef), null);
  } finally {
    if (savedCodex === undefined) delete process.env.WNC_CODEX_HOME;
    else process.env.WNC_CODEX_HOME = savedCodex;
    if (savedAgy === undefined) delete process.env.WNC_ANTIGRAVITY_HOME;
    else process.env.WNC_ANTIGRAVITY_HOME = savedAgy;
  }
  console.log('Verified the receiving conversation, queued/read transitions and same-second message matching.');
  console.log('Manual and automatic triggers: index lag, independent handoffs, duplicates, privacy and session scope passed.');
  console.log('Mail Bridge tests passed: mail service, task assignment, cross-step receipts, deduplication and interleaved timelines.');
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
