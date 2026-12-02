import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contentDirectory } from '../db/content.ts';
import {
  isInspectionExemptProcess,
  type DirectOptimizationCandidate,
  type ExpectedRoute,
  type ExpectationTargetKind,
  type ModeOverrideKind,
  type NetworkControllerMode,
  type NetworkRouteKind,
  type NetworkRuntimeRuleAudit,
  type NetworkSettings,
  type NetworkTotals,
  type PeriodStatsBundle,
  type PeriodTrafficSummary,
  type ProcessTrafficSummary,
  type ProxyGroupInfo,
  type ProxyNodeShare,
  type RoutingExpectation,
  type TrafficBucket,
  type TrafficConnectionRow,
  type TrendBucket,
  type TrendGranularity,
  type UsageLogPage,
  type UsageLogRouteFilter,
  type UsageLogSort,
} from '../data/network-types.ts';
import {
  isLocalOrLanAddress,
  type MihomoRawConnection,
  type ParsedClashVergeConfig,
} from './network-mihomo.ts';

const NETWORK_SCHEMA_VERSION = 7;
const CST_OFFSET_MS = 8 * 3600_000;
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const COMPACT_SLOT_MS = 10 * 60_000; // 10-minute compaction buckets for noisy heartbeats
let lastCompactAtMs = 0;

export class NetworkInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface DefaultExpectationSeed {
  targetKind: ExpectationTargetKind;
  pattern: string;
  expectedRoute: ExpectedRoute;
  targetGroup: string;
  label: string;
}

const DEFAULT_EXPECTATIONS: readonly DefaultExpectationSeed[] = [
  // Domestic messaging (from session 462ec447: WeChat / QQ / TIM -> DIRECT)
  { targetKind: 'process', pattern: 'WeChat.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '微信 3.x' },
  { targetKind: 'process', pattern: 'Weixin.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '微信 4.0' },
  { targetKind: 'process', pattern: 'WeChatAppEx.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '微信小程序 / 内置浏览器' },
  { targetKind: 'process', pattern: 'WeChatUtility.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '微信辅助进程' },
  { targetKind: 'process', pattern: 'QQ.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'QQ' },
  { targetKind: 'process', pattern: 'QQNT.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'QQ NT' },
  { targetKind: 'process', pattern: 'TIM.exe', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'TIM' },
  { targetKind: 'domain', pattern: 'weixin.qq.com', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '微信域名' },
  { targetKind: 'domain', pattern: 'wechat.com', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'WeChat 域名' },
  { targetKind: 'domain', pattern: 'qq.com', expectedRoute: 'direct', targetGroup: 'DIRECT', label: 'QQ / 腾讯主域' },
  { targetKind: 'domain', pattern: 'qpic.cn', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '腾讯图片 CDN' },
  { targetKind: 'domain', pattern: 'tencent.com', expectedRoute: 'direct', targetGroup: 'DIRECT', label: '腾讯服务' },

  // AI Dev Tools (from session 462ec447: Codex & Antigravity -> OpenAI / non-HK AI group)
  { targetKind: 'process', pattern: 'codex.exe', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Codex CLI' },
  { targetKind: 'process', pattern: 'Antigravity.exe', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Antigravity IDE' },
  { targetKind: 'process', pattern: 'language_server_windows_x64.exe', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Antigravity Language Server' },
  { targetKind: 'process', pattern: 'agy.exe', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'AGY CLI' },
  { targetKind: 'domain', pattern: 'openai.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'OpenAI API' },
  { targetKind: 'domain', pattern: 'chatgpt.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'ChatGPT / Codex Auth' },
  { targetKind: 'domain', pattern: 'oaistatic.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'OpenAI Static' },
  { targetKind: 'domain', pattern: 'oaiusercontent.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'OpenAI Assets' },
  { targetKind: 'domain', pattern: 'auth0.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'OpenAI Auth0' },
  { targetKind: 'domain', pattern: 'antigravity.google', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Antigravity Google' },
  { targetKind: 'domain', pattern: 'googleapis.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Google APIs' },
  { targetKind: 'domain', pattern: 'googleusercontent.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Google Content' },
  { targetKind: 'domain', pattern: 'gvt1.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Google Update/Assets' },
  { targetKind: 'domain', pattern: 'codeium.com', expectedRoute: 'proxy', targetGroup: 'OpenAI', label: 'Codeium / Antigravity' },
];

const PREFERRED_AI_GROUP_ORDER = [
  'AI',
  'OpenAI',
  '🤖 OpenAI',
  '节点选择',
  '🚀 节点选择',
  'PROXY',
  'Proxy',
];

const DOMESTIC_OR_SYSTEM_DIRECT_PROCESS_RE = /^(ctfmon|qqmusic|cloudmusic|kugou|kuwo|bilibili|baidunetdisk|feishu|lark|dingtalk|wps|wpp|et|wework|wxwork|douyin|toutiao|iqiyi|youku|thunder|xunlei|ali|taobao|jd|xiaomi|huawei|searchhost|searchapp|widgets|tiworker|trustedinstaller|svchost|musnotification|wuauclt|msedgewebview2|onedrive|netkeeper)/i;
const DOMESTIC_OR_CDN_HOST_RE = /(\.cn$|\.qq\.com$|\.163\.com$|\.126\.net$|\.netease\.com$|\.alicdn\.com$|\.aliyun\.com$|\.baidu\.com$|\.bdstatic\.com$|\.bilivideo\.com$|\.bilibili\.com$|\.bytedance\.com$|\.douyin\.com$|\.feishu\.cn$|\.dingtalk\.com$|\.wps\.cn$|\.windowsupdate\.com$|\.msftconnecttest\.com$)/i;

function networkDbPath() {
  return join(contentDirectory(), 'network.sqlite');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function cstParts(ms: number) {
  const d = new Date(ms + CST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    dayOfWeek: d.getUTCDay(), // 0=Sun..6=Sat
  };
}

export function cstCalendarBoundaries(now = Date.now()) {
  const p = cstParts(now);
  const todayStartMs = Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0, 0) - CST_OFFSET_MS;
  const daysSinceMonday = (p.dayOfWeek + 6) % 7;
  const weekStartMs = todayStartMs - daysSinceMonday * DAY_MS;
  const monthStartMs = Date.UTC(p.year, p.month - 1, 1, 0, 0, 0, 0) - CST_OFFSET_MS;
  return { todayStartMs, weekStartMs, monthStartMs };
}

function formatCstDate(ms: number): string {
  const p = cstParts(ms);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

function formatCstMonthDay(ms: number): string {
  const p = cstParts(ms);
  return `${pad2(p.month)}-${pad2(p.day)}`;
}

function formatCstDateTime(ms: number): string {
  const p = cstParts(ms);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

function upgradeToV2(db: DatabaseSync) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_network_conns_first_seen ON network_connections(first_seen_ms DESC);

    CREATE TABLE IF NOT EXISTS network_hourly_stats (
      hour_ms INTEGER PRIMARY KEY,
      upload_bytes INTEGER NOT NULL DEFAULT 0,
      download_bytes INTEGER NOT NULL DEFAULT 0,
      direct_bytes INTEGER NOT NULL DEFAULT 0,
      proxy_bytes INTEGER NOT NULL DEFAULT 0,
      reject_bytes INTEGER NOT NULL DEFAULT 0,
      conn_count INTEGER NOT NULL DEFAULT 0,
      active_conns INTEGER NOT NULL DEFAULT 0,
      anomaly_conns INTEGER NOT NULL DEFAULT 0
    ) STRICT;

    CREATE TABLE IF NOT EXISTS network_node_traffic (
      hour_ms INTEGER NOT NULL,
      exit_node TEXT NOT NULL,
      proxy_group TEXT NOT NULL DEFAULT '',
      upload_bytes INTEGER NOT NULL DEFAULT 0,
      download_bytes INTEGER NOT NULL DEFAULT 0,
      conn_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (hour_ms, exit_node, proxy_group)
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_network_node_hour ON network_node_traffic(hour_ms DESC);
  `);

  // Extend default retention from 72h (3d) to 720h (30d) so weekly/monthly log queries retain full history
  db.prepare("UPDATE network_settings SET value = '720' WHERE key = 'retention_hours' AND value = '72'").run();

  // Lossless backfill of hourly stats & per-node proxy traffic from any already-captured v1 connections
  const existingHourlyCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM network_hourly_stats').get()?.cnt ?? 0);
  if (existingHourlyCount === 0) {
    db.exec(`
      INSERT INTO network_hourly_stats
        (hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, reject_bytes, conn_count, active_conns, anomaly_conns)
      SELECT
        (last_seen_ms / 3600000) * 3600000 AS hour_ms,
        SUM(upload_bytes) AS upload_bytes,
        SUM(download_bytes) AS download_bytes,
        SUM(CASE WHEN route_kind = 'direct' THEN upload_bytes + download_bytes ELSE 0 END) AS direct_bytes,
        SUM(CASE WHEN route_kind = 'proxy' THEN upload_bytes + download_bytes ELSE 0 END) AS proxy_bytes,
        SUM(CASE WHEN route_kind = 'reject' THEN upload_bytes + download_bytes ELSE 0 END) AS reject_bytes,
        COUNT(*) AS conn_count,
        SUM(active) AS active_conns,
        SUM(anomaly) AS anomaly_conns
      FROM network_connections
      GROUP BY (last_seen_ms / 3600000) * 3600000;
    `);
  }

  const existingNodeCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM network_node_traffic').get()?.cnt ?? 0);
  if (existingNodeCount === 0) {
    db.exec(`
      INSERT INTO network_node_traffic
        (hour_ms, exit_node, proxy_group, upload_bytes, download_bytes, conn_count)
      SELECT
        (last_seen_ms / 3600000) * 3600000 AS hour_ms,
        CASE WHEN exit_node <> '' THEN exit_node ELSE 'PROXY' END AS exit_node,
        proxy_group,
        SUM(upload_bytes) AS upload_bytes,
        SUM(download_bytes) AS download_bytes,
        COUNT(*) AS conn_count
      FROM network_connections
      WHERE route_kind = 'proxy'
      GROUP BY (last_seen_ms / 3600000) * 3600000, CASE WHEN exit_node <> '' THEN exit_node ELSE 'PROXY' END, proxy_group;
    `);
  }
}

function upgradeToV3(db: DatabaseSync) {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(network_connections)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!cols.has('rolled_upload_bytes')) {
    db.exec('ALTER TABLE network_connections ADD COLUMN rolled_upload_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.has('rolled_download_bytes')) {
    db.exec('ALTER TABLE network_connections ADD COLUMN rolled_download_bytes INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.has('rolled_counted')) {
    db.exec('ALTER TABLE network_connections ADD COLUMN rolled_counted INTEGER NOT NULL DEFAULT 0');
  }

  // Rebuild rollups cleanly for every hour present in network_connections (preserving any older archived hours)
  db.exec(`
    DELETE FROM network_hourly_stats
    WHERE hour_ms IN (SELECT DISTINCT (last_seen_ms / 3600000) * 3600000 FROM network_connections);

    INSERT INTO network_hourly_stats
      (hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, reject_bytes, conn_count, active_conns, anomaly_conns)
    SELECT
      (last_seen_ms / 3600000) * 3600000 AS hour_ms,
      SUM(upload_bytes) AS upload_bytes,
      SUM(download_bytes) AS download_bytes,
      SUM(CASE WHEN route_kind = 'direct' THEN upload_bytes + download_bytes ELSE 0 END) AS direct_bytes,
      SUM(CASE WHEN route_kind = 'proxy' THEN upload_bytes + download_bytes ELSE 0 END) AS proxy_bytes,
      SUM(CASE WHEN route_kind = 'reject' THEN upload_bytes + download_bytes ELSE 0 END) AS reject_bytes,
      COUNT(*) AS conn_count,
      SUM(active) AS active_conns,
      SUM(anomaly) AS anomaly_conns
    FROM network_connections
    GROUP BY (last_seen_ms / 3600000) * 3600000;

    DELETE FROM network_node_traffic
    WHERE hour_ms IN (SELECT DISTINCT (last_seen_ms / 3600000) * 3600000 FROM network_connections);

    INSERT INTO network_node_traffic
      (hour_ms, exit_node, proxy_group, upload_bytes, download_bytes, conn_count)
    SELECT
      (last_seen_ms / 3600000) * 3600000 AS hour_ms,
      CASE WHEN exit_node <> '' THEN exit_node ELSE 'PROXY' END AS exit_node,
      proxy_group,
      SUM(upload_bytes) AS upload_bytes,
      SUM(download_bytes) AS download_bytes,
      COUNT(*) AS conn_count
    FROM network_connections
    WHERE route_kind = 'proxy'
    GROUP BY (last_seen_ms / 3600000) * 3600000, CASE WHEN exit_node <> '' THEN exit_node ELSE 'PROXY' END, proxy_group;

    UPDATE network_connections
    SET rolled_upload_bytes = upload_bytes,
        rolled_download_bytes = download_bytes,
        rolled_counted = 1;
  `);
}

function upgradeToV4(db: DatabaseSync) {
  const cols = db.prepare('PRAGMA table_info(network_connections)').all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('mode_override')) {
    db.exec(`ALTER TABLE network_connections ADD COLUMN mode_override TEXT NOT NULL DEFAULT 'none' CHECK (mode_override IN ('none', 'global', 'direct'))`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_network_conns_override ON network_connections(mode_override, last_seen_ms DESC);`);

  // Reclassify existing rows (e.g. GLOBAL chains with empty rule -> mode_override = 'global', anomaly = 0)
  reevaluateStoredConnections(db);

  // Scrub false anomaly_conns counts on recent minute/hour buckets that only held GLOBAL overrides
  db.exec(`
    UPDATE network_traffic_samples
    SET anomaly_conns = COALESCE((
      SELECT COUNT(*) FROM network_connections c
      WHERE c.anomaly = 1
        AND (c.last_seen_ms / 60000) * 60000 = network_traffic_samples.bucket_ms
    ), 0)
    WHERE bucket_ms >= COALESCE((SELECT MIN((first_seen_ms / 60000) * 60000) FROM network_connections), 0);

    UPDATE network_hourly_stats
    SET anomaly_conns = COALESCE((
      SELECT COUNT(*) FROM network_connections c
      WHERE c.anomaly = 1
        AND (c.last_seen_ms / 3600000) * 3600000 = network_hourly_stats.hour_ms
    ), 0)
    WHERE hour_ms IN (SELECT DISTINCT (last_seen_ms / 3600000) * 3600000 FROM network_connections);
  `);
}

export function compactClosedHeartbeatConnections(db: DatabaseSync, now = Date.now()): { groupsCompacted: number; rowsRemoved: number } {
  const safeBeforeMs = now - 120_000; // Keep last 2 minutes uncompacted for fresh inspection
  const buckets = db.prepare(`
    SELECT
      CAST(first_seen_ms / ${COMPACT_SLOT_MS} AS INTEGER) AS slot,
      LOWER(process) AS proc_l,
      LOWER(host_app) AS app_l,
      LOWER(host) AS host_l,
      dst_port,
      route_kind,
      proxy_group,
      exit_node,
      rule,
      rule_payload,
      COUNT(*) AS row_cnt,
      SUM(hit_count) AS total_hits,
      MIN(first_seen_ms) AS min_first,
      MAX(last_seen_ms) AS max_last,
      MAX(closed_ms) AS max_closed,
      MAX(process) AS process_name,
      MAX(process_path) AS process_path,
      MAX(host_app) AS host_app_name,
      MAX(host) AS host_name,
      MAX(dst_ip) AS dst_ip,
      MAX(src_ip) AS src_ip,
      MAX(src_port) AS src_port,
      MAX(network) AS network,
      MAX(conn_type) AS conn_type,
      MAX(chains_json) AS chains_json,
      SUM(upload_bytes) AS sum_up,
      SUM(download_bytes) AS sum_down,
      SUM(rolled_upload_bytes) AS sum_rup,
      SUM(rolled_download_bytes) AS sum_rdown,
      MAX(expected_route) AS expected_route,
      MAX(expectation_label) AS expectation_label
    FROM network_connections
    WHERE active = 0
      AND anomaly = 0
      AND mode_override = 'none'
      AND last_seen_ms < ?
      AND (id LIKE 'cmp:%' OR (upload_bytes + download_bytes) < 16384)
    GROUP BY slot, proc_l, app_l, host_l, dst_port, route_kind, proxy_group, exit_node, rule, rule_payload
    HAVING COUNT(*) >= 4
  `).all(safeBeforeMs) as {
    slot: number; proc_l: string; app_l: string; host_l: string; dst_port: string;
    route_kind: NetworkRouteKind; proxy_group: string; exit_node: string; rule: string; rule_payload: string;
    row_cnt: number; total_hits: number; min_first: number; max_last: number; max_closed: number | null;
    process_name: string; process_path: string; host_app_name: string; host_name: string;
    dst_ip: string; src_ip: string; src_port: string; network: string; conn_type: string; chains_json: string;
    sum_up: number; sum_down: number; sum_rup: number; sum_rdown: number;
    expected_route: ExpectedRoute | null; expectation_label: string;
  }[];

  if (buckets.length === 0) return { groupsCompacted: 0, rowsRemoved: 0 };

  const delBucket = db.prepare(`
    DELETE FROM network_connections
    WHERE active = 0
      AND anomaly = 0
      AND mode_override = 'none'
      AND last_seen_ms < ?
      AND (id LIKE 'cmp:%' OR (upload_bytes + download_bytes) < 16384)
      AND CAST(first_seen_ms / ${COMPACT_SLOT_MS} AS INTEGER) = ?
      AND LOWER(process) = ?
      AND LOWER(host_app) = ?
      AND LOWER(host) = ?
      AND dst_port = ?
      AND route_kind = ?
      AND proxy_group = ?
      AND exit_node = ?
      AND rule = ?
      AND rule_payload = ?
  `);

  const insCompact = db.prepare(`
    INSERT OR REPLACE INTO network_connections (
      id, first_seen_ms, last_seen_ms, closed_ms, active,
      process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
      network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
      upload_bytes, download_bytes, rolled_upload_bytes, rolled_download_bytes, rolled_counted,
      expected_route, expectation_label, anomaly, mode_override, anomaly_reason, hit_count
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, 'none', '', ?)
  `);

  let rowsRemoved = 0;
  for (const b of buckets) {
    const sig = [b.slot, b.proc_l, b.app_l, b.host_l, b.dst_port, b.route_kind, b.proxy_group, b.exit_node, b.rule, b.rule_payload].join('|');
    const hash = createHash('sha1').update(sig).digest('hex').slice(0, 16);
    const compactId = `cmp:${b.slot}:${hash}`;
    const delRes = delBucket.run(
      safeBeforeMs,
      b.slot,
      b.proc_l,
      b.app_l,
      b.host_l,
      b.dst_port,
      b.route_kind,
      b.proxy_group,
      b.exit_node,
      b.rule,
      b.rule_payload,
    );
    const removed = Number(delRes.changes ?? 0);
    if (removed <= 0) continue;
    insCompact.run(
      compactId,
      b.min_first,
      b.max_last,
      b.max_closed ?? b.max_last,
      b.process_name,
      b.process_path,
      b.host_app_name,
      b.host_name,
      b.dst_ip,
      b.dst_port,
      b.src_ip,
      b.src_port,
      b.network,
      b.conn_type,
      b.rule,
      b.rule_payload,
      b.chains_json,
      b.route_kind,
      b.proxy_group,
      b.exit_node,
      b.sum_up,
      b.sum_down,
      b.sum_rup,
      b.sum_rdown,
      b.expected_route,
      b.expectation_label,
      Math.max(1, Number(b.total_hits ?? b.row_cnt)),
    );
    rowsRemoved += Math.max(0, removed - 1);
  }
  return { groupsCompacted: buckets.length, rowsRemoved };
}

function upgradeToV7(db: DatabaseSync): number {
  const cols = db.prepare('PRAGMA table_info(network_connections)').all() as { name: string }[];
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('hit_count')) {
    db.exec('ALTER TABLE network_connections ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 1');
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_network_conns_host
      ON network_connections(LOWER(host), active DESC, last_seen_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_network_conns_dirty
      ON network_connections(id)
      WHERE rolled_counted = 0 OR upload_bytes > rolled_upload_bytes OR download_bytes > rolled_download_bytes;
    CREATE INDEX IF NOT EXISTS idx_network_conns_compact
      ON network_connections(active, anomaly, mode_override, last_seen_ms);
  `);
  const compacted = compactClosedHeartbeatConnections(db, Date.now());
  return compacted.rowsRemoved;
}

export function reconcileNetworkRollups(db: DatabaseSync): number {
  const dirty = db.prepare(`
    SELECT id, last_seen_ms, route_kind, exit_node, proxy_group, active, anomaly,
           upload_bytes, download_bytes, rolled_upload_bytes, rolled_download_bytes, rolled_counted
    FROM network_connections
    WHERE rolled_counted = 0 OR upload_bytes > rolled_upload_bytes OR download_bytes > rolled_download_bytes
  `).all() as {
    id: string; last_seen_ms: number; route_kind: NetworkRouteKind; exit_node: string; proxy_group: string;
    active: number; anomaly: number; upload_bytes: number; download_bytes: number;
    rolled_upload_bytes: number; rolled_download_bytes: number; rolled_counted: number;
  }[];
  if (dirty.length === 0) return 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    const upsertHourly = db.prepare(`
      INSERT INTO network_hourly_stats
        (hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, reject_bytes, conn_count, active_conns, anomaly_conns)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(hour_ms) DO UPDATE SET
        upload_bytes = network_hourly_stats.upload_bytes + excluded.upload_bytes,
        download_bytes = network_hourly_stats.download_bytes + excluded.download_bytes,
        direct_bytes = network_hourly_stats.direct_bytes + excluded.direct_bytes,
        proxy_bytes = network_hourly_stats.proxy_bytes + excluded.proxy_bytes,
        reject_bytes = network_hourly_stats.reject_bytes + excluded.reject_bytes,
        conn_count = network_hourly_stats.conn_count + excluded.conn_count,
        active_conns = MAX(network_hourly_stats.active_conns, excluded.active_conns),
        anomaly_conns = MAX(network_hourly_stats.anomaly_conns, excluded.anomaly_conns)
    `);
    const upsertNode = db.prepare(`
      INSERT INTO network_node_traffic
        (hour_ms, exit_node, proxy_group, upload_bytes, download_bytes, conn_count)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(hour_ms, exit_node, proxy_group) DO UPDATE SET
        upload_bytes = network_node_traffic.upload_bytes + excluded.upload_bytes,
        download_bytes = network_node_traffic.download_bytes + excluded.download_bytes,
        conn_count = network_node_traffic.conn_count + excluded.conn_count
    `);
    const markRolled = db.prepare(`
      UPDATE network_connections
      SET rolled_upload_bytes = MAX(rolled_upload_bytes, ?),
          rolled_download_bytes = MAX(rolled_download_bytes, ?),
          rolled_counted = 1
      WHERE id = ?
    `);

    for (const r of dirty) {
      const hourMs = Math.floor(r.last_seen_ms / HOUR_MS) * HOUR_MS;
      const dUp = Math.max(0, r.upload_bytes - r.rolled_upload_bytes);
      const dDown = Math.max(0, r.download_bytes - r.rolled_download_bytes);
      const dConn = r.rolled_counted === 0 ? 1 : 0;
      const dirDelta = r.route_kind === 'direct' ? dUp + dDown : 0;
      const prxDelta = r.route_kind === 'proxy' ? dUp + dDown : 0;
      const rejDelta = r.route_kind === 'reject' ? dUp + dDown : 0;
      if (dUp > 0 || dDown > 0 || dConn > 0) {
        upsertHourly.run(hourMs, dUp, dDown, dirDelta, prxDelta, rejDelta, dConn, r.active, r.anomaly);
        if (r.route_kind === 'proxy') {
          upsertNode.run(hourMs, r.exit_node || 'PROXY', r.proxy_group, dUp, dDown, dConn);
        }
      }
      markRolled.run(r.upload_bytes, r.download_bytes, r.id);
    }
    db.exec('COMMIT');
    return dirty.length;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openNetworkDatabase(): DatabaseSync {
  const dir = contentDirectory();
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(networkDbPath());
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version !== NETWORK_SCHEMA_VERSION) {
      db.exec('BEGIN IMMEDIATE');
      if (version === 0) {
        db.exec(`
          CREATE TABLE network_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          ) STRICT;

          CREATE TABLE network_expectations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            target_kind TEXT NOT NULL CHECK (target_kind IN ('process', 'domain')),
            pattern TEXT NOT NULL,
            pattern_lower TEXT NOT NULL,
            expected_route TEXT NOT NULL CHECK (expected_route IN ('direct', 'proxy')),
            target_group TEXT NOT NULL DEFAULT '',
            label TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
            created_ms INTEGER NOT NULL,
            UNIQUE (target_kind, pattern_lower)
          ) STRICT;

          CREATE TABLE network_connections (
            id TEXT PRIMARY KEY,
            first_seen_ms INTEGER NOT NULL,
            last_seen_ms INTEGER NOT NULL,
            closed_ms INTEGER,
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
            process TEXT NOT NULL DEFAULT '',
            process_path TEXT NOT NULL DEFAULT '',
            host_app TEXT NOT NULL DEFAULT '',
            host TEXT NOT NULL DEFAULT '',
            dst_ip TEXT NOT NULL DEFAULT '',
            dst_port TEXT NOT NULL DEFAULT '',
            src_ip TEXT NOT NULL DEFAULT '',
            src_port TEXT NOT NULL DEFAULT '',
            network TEXT NOT NULL DEFAULT 'tcp',
            conn_type TEXT NOT NULL DEFAULT '',
            rule TEXT NOT NULL DEFAULT '',
            rule_payload TEXT NOT NULL DEFAULT '',
            chains_json TEXT NOT NULL DEFAULT '[]',
            route_kind TEXT NOT NULL CHECK (route_kind IN ('direct', 'proxy', 'reject', 'other')),
            proxy_group TEXT NOT NULL DEFAULT '',
            exit_node TEXT NOT NULL DEFAULT '',
            upload_bytes INTEGER NOT NULL DEFAULT 0,
            download_bytes INTEGER NOT NULL DEFAULT 0,
            expected_route TEXT CHECK (expected_route IS NULL OR expected_route IN ('direct', 'proxy')),
            expectation_label TEXT NOT NULL DEFAULT '',
            anomaly INTEGER NOT NULL DEFAULT 0 CHECK (anomaly IN (0, 1)),
            anomaly_reason TEXT NOT NULL DEFAULT ''
          ) STRICT;

          CREATE INDEX idx_network_conns_last_seen ON network_connections(last_seen_ms DESC);
          CREATE INDEX idx_network_conns_first_seen ON network_connections(first_seen_ms DESC);
          CREATE INDEX idx_network_conns_active ON network_connections(active, last_seen_ms DESC);
          CREATE INDEX idx_network_conns_process ON network_connections(process);
          CREATE INDEX idx_network_conns_anomaly ON network_connections(anomaly, last_seen_ms DESC);

          CREATE TABLE network_traffic_samples (
            bucket_ms INTEGER PRIMARY KEY,
            upload_delta INTEGER NOT NULL DEFAULT 0,
            download_delta INTEGER NOT NULL DEFAULT 0,
            direct_bytes INTEGER NOT NULL DEFAULT 0,
            proxy_bytes INTEGER NOT NULL DEFAULT 0,
            active_conns INTEGER NOT NULL DEFAULT 0,
            anomaly_conns INTEGER NOT NULL DEFAULT 0
          ) STRICT;
        `);
        const insertSetting = db.prepare('INSERT OR IGNORE INTO network_settings (key, value) VALUES (?, ?)');
        insertSetting.run('controller_mode', 'auto');
        insertSetting.run('controller_url', '');
        insertSetting.run('controller_secret', '');
        insertSetting.run('preferred_ai_group', 'OpenAI');
        insertSetting.run('poll_enabled', '1');
        insertSetting.run('poll_interval_ms', '2500');
        insertSetting.run('retention_hours', '720');

        const insertExp = db.prepare(`
          INSERT OR IGNORE INTO network_expectations
            (target_kind, pattern, pattern_lower, expected_route, target_group, label, enabled, created_ms)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?)
        `);
        for (const seed of DEFAULT_EXPECTATIONS) {
          insertExp.run(
            seed.targetKind,
            seed.pattern,
            seed.pattern.toLowerCase(),
            seed.expectedRoute,
            seed.targetGroup,
            seed.label,
            0,
          );
        }
      }
      if (version < 2) {
        upgradeToV2(db);
      }
      if (version < 3) {
        upgradeToV3(db);
      }
      if (version < 4) {
        upgradeToV4(db);
      }
      if (version < 5) {
        reevaluateStoredConnections(db);
      }
      if (version < 6) {
        reevaluateStoredConnections(db);
      }
      let vacuumAfterUpgrade = false;
      if (version < 7) {
        const removed = upgradeToV7(db);
        if (removed >= 100) vacuumAfterUpgrade = true;
      }
      db.exec(`PRAGMA user_version = ${NETWORK_SCHEMA_VERSION}`);
      db.exec('COMMIT');
      if (vacuumAfterUpgrade) {
        try {
          db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
        } catch { /* ignore if busy */ }
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface StoredNetworkSettings extends NetworkSettings {
  controllerSecret: string;
}

export function readStoredNetworkSettings(db?: DatabaseSync): StoredNetworkSettings {
  const owned = !db;
  const conn = db ?? openNetworkDatabase();
  try {
    const rows = conn.prepare('SELECT key, value FROM network_settings').all() as { key: string; value: string }[];
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const modeRaw = map.get('controller_mode') ?? 'auto';
    const controllerMode: NetworkControllerMode = modeRaw === 'http' || modeRaw === 'pipe' ? modeRaw : 'auto';
    const controllerUrl = (map.get('controller_url') ?? '').trim();
    const controllerSecret = (map.get('controller_secret') ?? '').trim();
    const preferredAiGroup = (map.get('preferred_ai_group') ?? 'OpenAI').trim() || 'OpenAI';
    const pollEnabled = map.get('poll_enabled') !== '0';
    const pollIntervalMs = Math.max(1500, Math.min(30_000, Number.parseInt(map.get('poll_interval_ms') ?? '2500', 10) || 2500));
    const retentionHours = Math.max(1, Math.min(2160, Number.parseInt(map.get('retention_hours') ?? '720', 10) || 720));
    return {
      controllerMode,
      controllerUrl,
      controllerSecret,
      hasSecret: Boolean(controllerSecret),
      secretHint: controllerSecret ? '••••' + controllerSecret.slice(-4) : '',
      preferredAiGroup,
      pollEnabled,
      pollIntervalMs,
      retentionHours,
    };
  } finally {
    if (owned) conn.close();
  }
}

export function readLockedProcesses(db?: DatabaseSync): string[] {
  const owned = !db;
  const conn = db ?? openNetworkDatabase();
  try {
    const row = conn.prepare("SELECT value FROM network_settings WHERE key = 'locked_processes_json'").get() as { value?: string } | undefined;
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean))].sort();
  } catch {
    return [];
  } finally {
    if (owned) conn.close();
  }
}

export function setProcessLock(processKey: string, locked: boolean): string[] {
  const normalized = processKey.trim().toLowerCase();
  if (!normalized || normalized.length > 160) {
    throw new NetworkInputError('请输入合法的应用/进程标识。');
  }
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const current = new Set(readLockedProcesses(db));
    if (locked) current.add(normalized);
    else current.delete(normalized);
    const next = [...current].sort();
    db.prepare(`
      INSERT INTO network_settings (key, value) VALUES ('locked_processes_json', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify(next));
    db.exec('COMMIT');
    return next;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    db.close();
  }
}

export function sanitizeNetworkSettings(stored: StoredNetworkSettings): NetworkSettings {
  const { controllerSecret: _secret, ...publicSettings } = stored;
  return publicSettings;
}

export function saveNetworkSettings(input: {
  controllerMode?: unknown;
  controllerUrl?: unknown;
  controllerSecret?: unknown;
  clearSecret?: unknown;
  preferredAiGroup?: unknown;
  pollEnabled?: unknown;
  pollIntervalMs?: unknown;
  retentionHours?: unknown;
}): StoredNetworkSettings {
  const db = openNetworkDatabase();
  try {
    const current = readStoredNetworkSettings(db);
    const mode = input.controllerMode === 'http' || input.controllerMode === 'pipe' || input.controllerMode === 'auto'
      ? input.controllerMode
      : current.controllerMode;
    const url = typeof input.controllerUrl === 'string' ? input.controllerUrl.trim() : current.controllerUrl;
    if (url && !/^https?:\/\/[a-zA-Z0-9.:[\]-]+(?::\d{1,5})?\/?$/.test(url) && !/^[a-zA-Z0-9.:[\]-]+:\d{1,5}$/.test(url)) {
      throw new NetworkInputError('Enter a valid localhost/LAN External Controller address (e.g. http://127.0.0.1:9097).');
    }
    let secret = current.controllerSecret;
    if (input.clearSecret === true) {
      secret = '';
    } else if (typeof input.controllerSecret === 'string' && input.controllerSecret.trim() !== '') {
      secret = input.controllerSecret.trim().slice(0, 256);
    }
    const preferredAiGroup = typeof input.preferredAiGroup === 'string' && input.preferredAiGroup.trim()
      ? input.preferredAiGroup.trim().slice(0, 64)
      : current.preferredAiGroup;
    const pollEnabled = typeof input.pollEnabled === 'boolean' ? input.pollEnabled : current.pollEnabled;
    const pollIntervalMs = typeof input.pollIntervalMs === 'number' && Number.isFinite(input.pollIntervalMs)
      ? Math.max(1500, Math.min(30_000, Math.round(input.pollIntervalMs)))
      : current.pollIntervalMs;
    const retentionHours = typeof input.retentionHours === 'number' && Number.isFinite(input.retentionHours)
      ? Math.max(1, Math.min(2160, Math.round(input.retentionHours)))
      : current.retentionHours;

    db.exec('BEGIN IMMEDIATE');
    const upsert = db.prepare('INSERT INTO network_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    upsert.run('controller_mode', mode);
    upsert.run('controller_url', url);
    upsert.run('controller_secret', secret);
    upsert.run('preferred_ai_group', preferredAiGroup);
    upsert.run('poll_enabled', pollEnabled ? '1' : '0');
    upsert.run('poll_interval_ms', String(pollIntervalMs));
    upsert.run('retention_hours', String(retentionHours));
    db.exec('COMMIT');
    return readStoredNetworkSettings(db);
  } finally {
    db.close();
  }
}

export function listExpectations(db?: DatabaseSync): RoutingExpectation[] {
  const owned = !db;
  const conn = db ?? openNetworkDatabase();
  try {
    const rows = conn.prepare(`
      SELECT id, target_kind, pattern, expected_route, target_group, label, enabled, created_ms
      FROM network_expectations
      ORDER BY expected_route ASC, target_kind DESC, pattern_lower ASC
    `).all() as {
      id: number; target_kind: ExpectationTargetKind; pattern: string; expected_route: ExpectedRoute;
      target_group: string; label: string; enabled: number; created_ms: number;
    }[];
    return rows.map((row) => ({
      id: row.id,
      targetKind: row.target_kind,
      pattern: row.pattern,
      expectedRoute: row.expected_route,
      targetGroup: row.target_group,
      label: row.label,
      enabled: row.enabled === 1,
      createdMs: row.created_ms,
    }));
  } finally {
    if (owned) conn.close();
  }
}

export function classifyChains(chains: string[]): {
  routeKind: NetworkRouteKind;
  proxyGroup: string;
  exitNode: string;
} {
  const cleaned = chains.map((c) => String(c || '').trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return { routeKind: 'other', proxyGroup: '', exitNode: '' };
  }
  const upper = cleaned.map((c) => c.toUpperCase());
  if (upper.some((c) => c === 'REJECT' || c === 'REJECT-DROP' || c.startsWith('REJECT'))) {
    return { routeKind: 'reject', proxyGroup: cleaned.at(-1) ?? 'REJECT', exitNode: cleaned[0] };
  }
  if (upper[0] === 'DIRECT' || upper[0] === 'PASS' || upper[0] === 'COMPATIBLE') {
    return {
      routeKind: 'direct',
      proxyGroup: cleaned.length > 1 ? cleaned[cleaned.length - 1] : 'DIRECT',
      exitNode: 'DIRECT',
    };
  }
  return {
    routeKind: 'proxy',
    proxyGroup: cleaned.length > 1 ? cleaned[cleaned.length - 1] : cleaned[0],
    exitNode: cleaned[0],
  };
}

export function findAllMatchingExpectations(
  expectations: readonly RoutingExpectation[],
  processName: string,
  hostApp: string,
  host: string,
): RoutingExpectation[] {
  const procLower = processName.trim().toLowerCase();
  if (procLower && isInspectionExemptProcess(procLower)) return [];
  const appLower = hostApp.trim().toLowerCase();
  const hostLower = host.trim().toLowerCase();
  const matches: RoutingExpectation[] = [];
  const seen = new Set<number>();
  const push = (exp: RoutingExpectation) => {
    if (seen.has(exp.id)) return;
    seen.add(exp.id);
    matches.push(exp);
  };

  // Match priority aligns with Clash Verge Script.js execution order:
  // explicit domain rules (wnc_direct / wnc_proxy) take precedence over process-wide rules.
  if (hostLower) {
    const domainMatches: RoutingExpectation[] = [];
    for (const exp of expectations) {
      if (!exp.enabled || exp.targetKind !== 'domain') continue;
      const pat = exp.pattern.toLowerCase().replace(/^\*\./, '');
      if (hostLower === pat || hostLower.endsWith('.' + pat)) {
        domainMatches.push(exp);
      }
    }
    domainMatches.sort((a, b) => b.pattern.length - a.pattern.length);
    for (const exp of domainMatches) push(exp);
  }
  if (procLower) {
    for (const exp of expectations) {
      if (!exp.enabled || exp.targetKind !== 'process') continue;
      if (procLower === exp.pattern.toLowerCase()) push(exp);
    }
  }
  if (appLower) {
    for (const exp of expectations) {
      if (!exp.enabled || exp.targetKind !== 'process') continue;
      const patBase = exp.pattern.toLowerCase().replace(/\.exe$/, '');
      if (appLower === patBase || appLower === exp.pattern.toLowerCase()) push(exp);
    }
  }
  return matches;
}

export function matchExpectation(
  expectations: readonly RoutingExpectation[],
  processName: string,
  hostApp: string,
  host: string,
): RoutingExpectation | null {
  return findAllMatchingExpectations(expectations, processName, hostApp, host)[0] ?? null;
}

export function evaluateRoutingAnomaly(input: {
  expectations: readonly RoutingExpectation[];
  process: string;
  hostApp: string;
  host: string;
  dstIp: string;
  routeKind: NetworkRouteKind;
  exitNode: string;
  rule: string;
  proxyGroup?: string;
  chains?: readonly string[];
  proxyMode?: string | null;
  active?: boolean;
  firstSeenMs?: number;
  lastSeenMs?: number;
  latestCompliantMs?: number;
}): {
  expectedRoute: ExpectedRoute | null;
  expectationLabel: string;
  anomaly: boolean;
  modeOverride: ModeOverrideKind;
  anomalyReason: string;
} {
  if (isInspectionExemptProcess(input.process)) {
    return { expectedRoute: null, expectationLabel: '', anomaly: false, modeOverride: 'none', anomalyReason: '' };
  }
  const allMatches = findAllMatchingExpectations(input.expectations, input.process, input.hostApp, input.host);
  const exp = allMatches[0] ?? null;
  if (!exp) {
    return { expectedRoute: null, expectationLabel: '', anomaly: false, modeOverride: 'none', anomalyReason: '' };
  }
  const label = exp.label || exp.pattern;
  // Expire historical closed violations whose connection STARTED before any newer matching rule
  // (a TCP/UDP route is decided at handshake time `firstSeenMs`, even if the socket closes seconds later),
  // OR before a subsequent compliant connection on the same (process, host).
  if (input.active === false) {
    const connStartMs = (typeof input.firstSeenMs === 'number' && input.firstSeenMs > 0)
      ? input.firstSeenMs
      : (typeof input.lastSeenMs === 'number' && input.lastSeenMs > 0 ? input.lastSeenMs : 0);
    const connEndMs = (typeof input.lastSeenMs === 'number' && input.lastSeenMs > 0)
      ? input.lastSeenMs
      : connStartMs;
    const latestSameRouteRuleMs = allMatches
      .filter((m) => m.expectedRoute === exp.expectedRoute)
      .reduce((max, m) => Math.max(max, m.createdMs || 0), 0);
    if (latestSameRouteRuleMs > 0 && connStartMs > 0 && connStartMs < latestSameRouteRuleMs) {
      return { expectedRoute: exp.expectedRoute, expectationLabel: label, anomaly: false, modeOverride: 'none', anomalyReason: '' };
    }
    if (typeof input.latestCompliantMs === 'number' && connEndMs > 0 && input.latestCompliantMs > connEndMs) {
      return { expectedRoute: exp.expectedRoute, expectationLabel: label, anomaly: false, modeOverride: 'none', anomalyReason: '' };
    }
  }
  const isLocalDest = isLocalOrLanAddress(input.host) || isLocalOrLanAddress(input.dstIp);
  const chainsUpper = (input.chains ?? []).map((c) => c.toUpperCase());
  const modeLower = (input.proxyMode ?? '').toLowerCase();
  const isGlobalOverride =
    (input.proxyGroup ?? '').toUpperCase() === 'GLOBAL'
    || chainsUpper.includes('GLOBAL')
    || (modeLower === 'global' && !input.rule);
  const isDirectModeOverride =
    (modeLower === 'direct' && !input.rule)
    || (!input.rule && input.routeKind === 'direct' && chainsUpper.length === 1 && chainsUpper[0] === 'DIRECT');

  if (exp.expectedRoute === 'direct' && input.routeKind === 'proxy') {
    if (isGlobalOverride) {
      return {
        expectedRoute: 'direct',
        expectationLabel: label,
        anomaly: false,
        modeOverride: 'global',
        anomalyReason: `全局模式 (GLOBAL) 接管：原期望直连 (${label})，当前经由 ${input.exitNode || 'GLOBAL'} 转发`,
      };
    }
    return {
      expectedRoute: 'direct',
      expectationLabel: label,
      anomaly: true,
      modeOverride: 'none',
      anomalyReason: `期望直连 (${label})，实际走了代理节点 ${input.exitNode || 'Proxy'}`,
    };
  }
  if (exp.expectedRoute === 'proxy' && input.routeKind === 'direct' && !isLocalDest) {
    if (isDirectModeOverride) {
      return {
        expectedRoute: 'proxy',
        expectationLabel: label,
        anomaly: false,
        modeOverride: 'direct',
        anomalyReason: `直连模式 (DIRECT) 接管：原期望代理 (${label})，当前直接出网`,
      };
    }
    return {
      expectedRoute: 'proxy',
      expectationLabel: label,
      anomaly: true,
      modeOverride: 'none',
      anomalyReason: `期望走代理 (${label})，实际命中直连 (${input.rule || 'DIRECT'})`,
    };
  }
  return { expectedRoute: exp.expectedRoute, expectationLabel: label, anomaly: false, modeOverride: 'none', anomalyReason: '' };
}

function reevaluateStoredConnections(db: DatabaseSync) {
  const expectations = listExpectations(db);
  const rows = db.prepare(`
    SELECT id, active, first_seen_ms, last_seen_ms, process, host_app, host, dst_ip, route_kind, proxy_group, exit_node, rule, chains_json
    FROM network_connections
  `).all() as {
    id: string; active: number; first_seen_ms: number; last_seen_ms: number; process: string; host_app: string; host: string; dst_ip: string;
    route_kind: NetworkRouteKind; proxy_group: string; exit_node: string; rule: string; chains_json: string;
  }[];
  const latestByTargetRoute = new Map<string, number>();
  for (const row of rows) {
    if (row.route_kind !== 'direct' && row.route_kind !== 'proxy') continue;
    const key = `${row.process.toLowerCase()}|${row.host.toLowerCase()}|${row.route_kind}`;
    const prev = latestByTargetRoute.get(key) ?? 0;
    if (row.last_seen_ms > prev) latestByTargetRoute.set(key, row.last_seen_ms);
  }
  const update = db.prepare(`
    UPDATE network_connections
    SET expected_route = ?, expectation_label = ?, anomaly = ?, mode_override = ?, anomaly_reason = ?
    WHERE id = ?
  `);
  for (const row of rows) {
    let chains: string[] = [];
    try {
      const parsed = JSON.parse(row.chains_json);
      if (Array.isArray(parsed)) chains = parsed.map(String);
    } catch {
      chains = [];
    }
    const primaryExp = matchExpectation(expectations, row.process, row.host_app, row.host);
    const latestCompliantMs = primaryExp
      ? latestByTargetRoute.get(`${row.process.toLowerCase()}|${row.host.toLowerCase()}|${primaryExp.expectedRoute}`)
      : undefined;
    const evalRes = evaluateRoutingAnomaly({
      expectations,
      process: row.process,
      hostApp: row.host_app,
      host: row.host,
      dstIp: row.dst_ip,
      routeKind: row.route_kind,
      proxyGroup: row.proxy_group,
      exitNode: row.exit_node,
      rule: row.rule,
      chains,
      active: row.active === 1,
      firstSeenMs: row.first_seen_ms,
      lastSeenMs: row.last_seen_ms,
      latestCompliantMs,
    });
    update.run(
      evalRes.expectedRoute,
      evalRes.expectationLabel,
      evalRes.anomaly ? 1 : 0,
      evalRes.modeOverride,
      evalRes.anomalyReason,
      row.id,
    );
  }
}

export function upsertExpectation(input: {
  targetKind: unknown;
  pattern: unknown;
  expectedRoute: unknown;
  targetGroup?: unknown;
  label?: unknown;
  enabled?: unknown;
}): RoutingExpectation[] {
  const targetKind: ExpectationTargetKind = input.targetKind === 'domain' ? 'domain' : input.targetKind === 'process' ? 'process' : (() => {
    throw new NetworkInputError('Choose process or domain as target kind.');
  })();
  const pattern = typeof input.pattern === 'string' ? input.pattern.trim().replace(/^\*\./, '') : '';
  if (!pattern || pattern.length > 160 || /[,\r\n]/.test(pattern)) {
    throw new NetworkInputError('Enter a valid process name (e.g. Weixin.exe) or domain suffix (e.g. openai.com).');
  }
  if (targetKind === 'process' && pattern.toLowerCase() === 'unknown') {
    throw new NetworkInputError('unknown 是未识别进程占位符（包含多个应用的混合域名），不能按进程名统一设置分流，请按具体域名配置规则。');
  }
  if (targetKind === 'process' && isInspectionExemptProcess(pattern)) {
    throw new NetworkInputError(`${pattern}（网易邮箱大师）已配置为免检进程：邮件内访问外部链接统一跳过策略检查，不再做进程级分流区分与限制。`);
  }
  const expectedRoute: ExpectedRoute = input.expectedRoute === 'direct' ? 'direct' : input.expectedRoute === 'proxy' ? 'proxy' : (() => {
    throw new NetworkInputError('Choose direct or proxy as expected route.');
  })();
  const targetGroup = expectedRoute === 'direct'
    ? 'DIRECT'
    : (typeof input.targetGroup === 'string' && input.targetGroup.trim() ? input.targetGroup.trim().slice(0, 64) : 'OpenAI');
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : '';
  const enabled = input.enabled === false ? 0 : 1;

  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare(`
      INSERT INTO network_expectations
        (target_kind, pattern, pattern_lower, expected_route, target_group, label, enabled, created_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(target_kind, pattern_lower) DO UPDATE SET
        pattern = excluded.pattern,
        expected_route = excluded.expected_route,
        target_group = excluded.target_group,
        label = CASE WHEN excluded.label <> '' THEN excluded.label ELSE network_expectations.label END,
        enabled = excluded.enabled,
        created_ms = CASE
          WHEN network_expectations.expected_route <> excluded.expected_route OR network_expectations.enabled <> excluded.enabled
          THEN excluded.created_ms
          ELSE network_expectations.created_ms
        END
    `).run(targetKind, pattern, pattern.toLowerCase(), expectedRoute, targetGroup, label, enabled, Date.now());
    reevaluateStoredConnections(db);
    db.exec('COMMIT');
    return listExpectations(db);
  } finally {
    db.close();
  }
}

export function toggleExpectation(id: number, enabled: boolean): RoutingExpectation[] {
  if (!Number.isInteger(id) || id <= 0) throw new NetworkInputError('Invalid expectation id.');
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('UPDATE network_expectations SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
    reevaluateStoredConnections(db);
    db.exec('COMMIT');
    return listExpectations(db);
  } finally {
    db.close();
  }
}

export function deleteExpectation(id: number): RoutingExpectation[] {
  if (!Number.isInteger(id) || id <= 0) throw new NetworkInputError('Invalid expectation id.');
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('DELETE FROM network_expectations WHERE id = ?').run(id);
    reevaluateStoredConnections(db);
    db.exec('COMMIT');
    return listExpectations(db);
  } finally {
    db.close();
  }
}

export function deleteDomainExpectationByPattern(pattern: string): { removed: boolean; expectations: RoutingExpectation[] } {
  const normalized = pattern.trim().toLowerCase().replace(/^\*\./, '');
  if (!normalized) return { removed: false, expectations: listExpectations() };
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const res = db.prepare("DELETE FROM network_expectations WHERE target_kind = 'domain' AND pattern_lower = ?").run(normalized);
    if (Number(res.changes ?? 0) > 0) reevaluateStoredConnections(db);
    db.exec('COMMIT');
    return { removed: Number(res.changes ?? 0) > 0, expectations: listExpectations(db) };
  } finally {
    db.close();
  }
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  'com.cn', 'edu.cn', 'gov.cn', 'org.cn', 'net.cn', 'ac.cn',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.hk', 'edu.hk', 'gov.hk', 'org.hk',
  'com.tw', 'edu.tw', 'gov.tw', 'org.tw',
  'com.au', 'edu.au', 'gov.au', 'org.au',
  'com.sg', 'edu.sg', 'gov.sg',
  'co.kr', 'or.kr', 'ac.kr',
]);

export function extractSuggestedRootDomain(hostname: string): string {
  const clean = hostname.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  if (!clean || /^[\d.]+$/.test(clean) || clean.includes(':')) return clean;
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

export function renderDomainRuleSetYaml(
  expectations: readonly RoutingExpectation[],
  route: ExpectedRoute,
): string {
  const domains = [...new Set(
    expectations
      .filter((e) => e.enabled && e.targetKind === 'domain' && e.expectedRoute === route)
      .map((e) => e.pattern.trim().toLowerCase().replace(/^\*\./, ''))
      .filter(Boolean),
  )].sort((a, b) => a.localeCompare(b));

  const lines: string[] = [
    `# White Night City · Dynamic Clash Domain Rule-Set (${route.toUpperCase()})`,
    `# Rules: ${domains.length}`,
    'payload:',
  ];
  if (domains.length === 0) {
    lines.push('  - "+.wnc-placeholder.invalid"');
  } else {
    for (const domain of domains) {
      lines.push(`  - "+.${domain}"`);
    }
  }
  return lines.join('\n') + '\n';
}

export function renderProcessRuleSetYaml(
  expectations: readonly RoutingExpectation[],
  route: ExpectedRoute,
): string {
  const seen = new Set<string>();
  const processes: string[] = [];
  for (const exp of expectations) {
    if (!exp.enabled || exp.targetKind !== 'process' || exp.expectedRoute !== route) continue;
    const raw = exp.pattern.trim();
    const key = raw.toLowerCase();
    if (!raw || key === 'unknown' || isInspectionExemptProcess(key) || seen.has(key)) continue;
    seen.add(key);
    processes.push(raw);
  }
  processes.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

  const lines: string[] = [
    `# White Night City · Dynamic Clash Classical Process Rule-Set (${route.toUpperCase()})`,
    `# Rules: ${processes.length}`,
    'payload:',
  ];
  if (processes.length === 0) {
    lines.push('  - "PROCESS-NAME,__wnc_placeholder__.invalid"');
  } else {
    for (const proc of processes) {
      lines.push(`  - "PROCESS-NAME,${proc}"`);
    }
  }
  return lines.join('\n') + '\n';
}

export function findRecentConnectionForHost(host: string): TrafficConnectionRow | null {
  const needle = host.trim().toLowerCase().replace(/^\*\./, '');
  if (!needle) return null;
  const isIpOrLocal = /^(\d{1,3}\.){3}\d{1,3}$/.test(needle)
    || needle.includes(':')
    || needle === 'localhost'
    || needle.endsWith('.local');
  const root = isIpOrLocal ? '' : extractSuggestedRootDomain(needle);
  const db = openNetworkDatabase();
  try {
    const exact = db.prepare(`
      SELECT id, first_seen_ms, last_seen_ms, closed_ms, active,
             process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
             network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
             upload_bytes, download_bytes, expected_route, expectation_label, anomaly, mode_override, anomaly_reason, hit_count
      FROM network_connections
      WHERE LOWER(host) = ?
      ORDER BY active DESC, last_seen_ms DESC
      LIMIT 1
    `).get(needle) as unknown as RawConnSqlRow | undefined;
    if (exact) return mapSqlConnRow(exact);
    if (isIpOrLocal || !root) return null;

    if (root !== needle) {
      const rootExact = db.prepare(`
        SELECT id, first_seen_ms, last_seen_ms, closed_ms, active,
               process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
               network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
               upload_bytes, download_bytes, expected_route, expectation_label, anomaly, mode_override, anomaly_reason, hit_count
        FROM network_connections
        WHERE LOWER(host) = ?
        ORDER BY active DESC, last_seen_ms DESC
        LIMIT 1
      `).get(root) as unknown as RawConnSqlRow | undefined;
      if (rootExact) return mapSqlConnRow(rootExact);
    }

    const recentCutoff = Date.now() - 24 * HOUR_MS;
    const suffix = db.prepare(`
      SELECT id, first_seen_ms, last_seen_ms, closed_ms, active,
             process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
             network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
             upload_bytes, download_bytes, expected_route, expectation_label, anomaly, mode_override, anomaly_reason, hit_count
      FROM network_connections
      WHERE last_seen_ms >= ? AND LOWER(host) LIKE ?
      ORDER BY active DESC, last_seen_ms DESC
      LIMIT 1
    `).get(recentCutoff, `%.${root}`) as unknown as RawConnSqlRow | undefined;
    return suffix ? mapSqlConnRow(suffix) : null;
  } finally {
    db.close();
  }
}

export function ingestMihomoConnections(
  rawConnections: readonly MihomoRawConnection[],
  hostAppsByPort: ReadonlyMap<string, string> = new Map(),
  now = Date.now(),
  proxyMode: string | null = null,
): { activeCount: number; anomalyCount: number; modeOverrideCount: number; uploadDelta: number; downloadDelta: number } {
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const settings = readStoredNetworkSettings(db);
    const expectations = listExpectations(db);

    const existingActiveRows = db.prepare(`
      SELECT id, upload_bytes, download_bytes, rolled_upload_bytes, rolled_download_bytes, rolled_counted, host_app
      FROM network_connections WHERE active = 1
    `).all() as {
      id: string; upload_bytes: number; download_bytes: number;
      rolled_upload_bytes: number; rolled_download_bytes: number; rolled_counted: number; host_app: string;
    }[];
    const existingMap = new Map(existingActiveRows.map((r) => [r.id, r]));

    const selectAny = db.prepare('SELECT upload_bytes, download_bytes, rolled_upload_bytes, rolled_download_bytes, rolled_counted, host_app FROM network_connections WHERE id = ?');
    const upsertConn = db.prepare(`
      INSERT INTO network_connections (
        id, first_seen_ms, last_seen_ms, closed_ms, active,
        process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
        network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
        upload_bytes, download_bytes, rolled_upload_bytes, rolled_download_bytes, rolled_counted,
        expected_route, expectation_label, anomaly, mode_override, anomaly_reason
      ) VALUES (
        ?, ?, ?, NULL, 1,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, 1,
        ?, ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        last_seen_ms = excluded.last_seen_ms,
        closed_ms = NULL,
        active = 1,
        process = CASE WHEN excluded.process <> '' THEN excluded.process ELSE network_connections.process END,
        process_path = CASE WHEN excluded.process_path <> '' THEN excluded.process_path ELSE network_connections.process_path END,
        host_app = CASE WHEN excluded.host_app <> '' THEN excluded.host_app ELSE network_connections.host_app END,
        host = CASE WHEN excluded.host <> '' THEN excluded.host ELSE network_connections.host END,
        dst_ip = CASE WHEN excluded.dst_ip <> '' THEN excluded.dst_ip ELSE network_connections.dst_ip END,
        rule = excluded.rule,
        rule_payload = excluded.rule_payload,
        chains_json = excluded.chains_json,
        route_kind = excluded.route_kind,
        proxy_group = excluded.proxy_group,
        exit_node = excluded.exit_node,
        upload_bytes = MAX(network_connections.upload_bytes, excluded.upload_bytes),
        download_bytes = MAX(network_connections.download_bytes, excluded.download_bytes),
        rolled_upload_bytes = MAX(network_connections.rolled_upload_bytes, excluded.upload_bytes),
        rolled_download_bytes = MAX(network_connections.rolled_download_bytes, excluded.download_bytes),
        rolled_counted = 1,
        expected_route = excluded.expected_route,
        expectation_label = excluded.expectation_label,
        anomaly = excluded.anomaly,
        mode_override = excluded.mode_override,
        anomaly_reason = excluded.anomaly_reason
    `);

    const upsertNodeTraffic = db.prepare(`
      INSERT INTO network_node_traffic
        (hour_ms, exit_node, proxy_group, upload_bytes, download_bytes, conn_count)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(hour_ms, exit_node, proxy_group) DO UPDATE SET
        upload_bytes = network_node_traffic.upload_bytes + excluded.upload_bytes,
        download_bytes = network_node_traffic.download_bytes + excluded.download_bytes,
        conn_count = network_node_traffic.conn_count + excluded.conn_count
    `);

    const seenIds = new Set<string>();
    const hourMs = Math.floor(now / HOUR_MS) * HOUR_MS;
    let uploadDelta = 0;
    let downloadDelta = 0;
    let directDelta = 0;
    let proxyDelta = 0;
    let rejectDelta = 0;
    let newConnCount = 0;
    let anomalyCount = 0;
    let modeOverrideCount = 0;

    for (const raw of rawConnections) {
      if (!raw || !raw.id) continue;
      seenIds.add(raw.id);
      const meta = raw.metadata ?? {};
      const processPath = String(meta.processPath ?? '').trim();
      const processName = String(meta.process ?? '').trim() || (processPath ? basename(processPath) : 'unknown');
      const srcPort = String(meta.sourcePort ?? '').trim();
      const prev = existingMap.get(raw.id) ?? (selectAny.get(raw.id) as {
        upload_bytes: number; download_bytes: number; rolled_upload_bytes: number; rolled_download_bytes: number; rolled_counted: number; host_app: string;
      } | undefined);
      const isNewConn = !prev || prev.rolled_counted === 0;
      if (isNewConn) newConnCount++;
      const hostApp = hostAppsByPort.get(srcPort) || prev?.host_app || '';
      const host = String(meta.host || meta.sniffHost || '').trim();
      const dstIp = String(meta.destinationIP ?? '').trim();
      const dstPort = String(meta.destinationPort ?? '').trim();
      const srcIp = String(meta.sourceIP ?? '').trim();
      const network = String(meta.network ?? 'tcp').toLowerCase();
      const connType = String(meta.type ?? '').trim();
      const rule = String(raw.rule ?? '').trim();
      const rulePayload = String(raw.rulePayload ?? '').trim();
      const chains = Array.isArray(raw.chains) ? raw.chains.map((c) => String(c)) : [];
      const { routeKind, proxyGroup, exitNode } = classifyChains(chains);
      const uploadBytes = Math.max(0, Math.round(Number(raw.upload ?? 0)));
      const downloadBytes = Math.max(0, Math.round(Number(raw.download ?? 0)));
      const parsedStart = raw.start ? Date.parse(raw.start) : NaN;
      const firstSeenMs = Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : now;

      const dUp = Math.max(0, uploadBytes - (prev?.rolled_upload_bytes ?? 0));
      const dDown = Math.max(0, downloadBytes - (prev?.rolled_download_bytes ?? 0));
      uploadDelta += dUp;
      downloadDelta += dDown;
      if (routeKind === 'direct') directDelta += dUp + dDown;
      else if (routeKind === 'proxy') {
        proxyDelta += dUp + dDown;
        if (dUp > 0 || dDown > 0 || isNewConn) {
          upsertNodeTraffic.run(hourMs, exitNode || 'PROXY', proxyGroup, dUp, dDown, isNewConn ? 1 : 0);
        }
      } else if (routeKind === 'reject') {
        rejectDelta += dUp + dDown;
      }

      const evalRes = evaluateRoutingAnomaly({
        expectations,
        process: processName,
        hostApp,
        host,
        dstIp,
        routeKind,
        proxyGroup,
        exitNode,
        rule,
        chains,
        proxyMode,
        active: true,
        firstSeenMs,
        lastSeenMs: now,
      });
      if (evalRes.anomaly) anomalyCount++;
      if (evalRes.modeOverride !== 'none') modeOverrideCount++;
      if (!evalRes.anomaly && evalRes.expectedRoute === routeKind && host) {
        db.prepare(`
          UPDATE network_connections
          SET anomaly = 0, anomaly_reason = ''
          WHERE active = 0 AND anomaly = 1 AND LOWER(process) = ? AND LOWER(host) = ? AND last_seen_ms < ?
        `).run(processName.toLowerCase(), host.toLowerCase(), now);
      }

      upsertConn.run(
        raw.id,
        firstSeenMs,
        now,
        processName,
        processPath,
        hostApp,
        host,
        dstIp,
        dstPort,
        srcIp,
        srcPort,
        network,
        connType,
        rule,
        rulePayload,
        JSON.stringify(chains),
        routeKind,
        proxyGroup,
        exitNode,
        uploadBytes,
        downloadBytes,
        uploadBytes,
        downloadBytes,
        evalRes.expectedRoute,
        evalRes.expectationLabel,
        evalRes.anomaly ? 1 : 0,
        evalRes.modeOverride,
        evalRes.anomalyReason,
      );
    }

    // Mark connections no longer present as closed (preserving all history!)
    const markClosed = db.prepare('UPDATE network_connections SET active = 0, closed_ms = ? WHERE id = ?');
    const closedIds: string[] = [];
    for (const prev of existingActiveRows) {
      if (!seenIds.has(prev.id)) {
        markClosed.run(now, prev.id);
        closedIds.push(prev.id);
      }
    }
    if (closedIds.length > 0) {
      // Only re-evaluate if one of the JUST-CLOSED connections was an active anomaly.
      const placeholders = closedIds.map(() => '?').join(',');
      const closedAnom = db.prepare(
        `SELECT id FROM network_connections WHERE id IN (${placeholders}) AND anomaly = 1 LIMIT 1`,
      ).get(...closedIds);
      if (closedAnom) {
        reevaluateStoredConnections(db);
      }
    }

    // Record minute-level traffic bucket
    const bucketMs = Math.floor(now / 60_000) * 60_000;
    db.prepare(`
      INSERT INTO network_traffic_samples
        (bucket_ms, upload_delta, download_delta, direct_bytes, proxy_bytes, active_conns, anomaly_conns)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(bucket_ms) DO UPDATE SET
        upload_delta = network_traffic_samples.upload_delta + excluded.upload_delta,
        download_delta = network_traffic_samples.download_delta + excluded.download_delta,
        direct_bytes = network_traffic_samples.direct_bytes + excluded.direct_bytes,
        proxy_bytes = network_traffic_samples.proxy_bytes + excluded.proxy_bytes,
        active_conns = MAX(network_traffic_samples.active_conns, excluded.active_conns),
        anomaly_conns = MAX(network_traffic_samples.anomaly_conns, excluded.anomaly_conns)
    `).run(bucketMs, uploadDelta, downloadDelta, directDelta, proxyDelta, seenIds.size, anomalyCount);

    // Record long-term hourly rollup bucket (used for Today / Week / Month & Hour/Day/Week charts)
    db.prepare(`
      INSERT INTO network_hourly_stats
        (hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, reject_bytes, conn_count, active_conns, anomaly_conns)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(hour_ms) DO UPDATE SET
        upload_bytes = network_hourly_stats.upload_bytes + excluded.upload_bytes,
        download_bytes = network_hourly_stats.download_bytes + excluded.download_bytes,
        direct_bytes = network_hourly_stats.direct_bytes + excluded.direct_bytes,
        proxy_bytes = network_hourly_stats.proxy_bytes + excluded.proxy_bytes,
        reject_bytes = network_hourly_stats.reject_bytes + excluded.reject_bytes,
        conn_count = network_hourly_stats.conn_count + excluded.conn_count,
        active_conns = MAX(network_hourly_stats.active_conns, excluded.active_conns),
        anomaly_conns = MAX(network_hourly_stats.anomaly_conns, excluded.anomaly_conns)
    `).run(hourMs, uploadDelta, downloadDelta, directDelta, proxyDelta, rejectDelta, newConnCount, seenIds.size, anomalyCount);

    // Periodically compact noisy repeated closed heartbeat rows (every 3 minutes)
    if (now - lastCompactAtMs >= 180_000) {
      lastCompactAtMs = now;
      compactClosedHeartbeatConnections(db, now);
    }

    // Retention pruning: raw connection rows capped at <= 72h (3 days) so network.sqlite stays compact & fast;
    // Today / Week / Month & Hour / Day / Week trends use network_hourly_stats & network_node_traffic (retained 365 days).
    const rawConnRetentionHours = Math.min(settings.retentionHours, 72);
    const connCutoffMs = now - rawConnRetentionHours * HOUR_MS;
    const sampleCutoffMs = now - settings.retentionHours * HOUR_MS;
    const yearlyCutoffMs = now - 365 * DAY_MS;
    db.prepare('DELETE FROM network_connections WHERE active = 0 AND last_seen_ms < ?').run(connCutoffMs);
    db.prepare('DELETE FROM network_traffic_samples WHERE bucket_ms < ?').run(sampleCutoffMs);
    db.prepare('DELETE FROM network_hourly_stats WHERE hour_ms < ?').run(yearlyCutoffMs);
    db.prepare('DELETE FROM network_node_traffic WHERE hour_ms < ?').run(yearlyCutoffMs);

    db.exec('COMMIT');
    return { activeCount: seenIds.size, anomalyCount, modeOverrideCount, uploadDelta, downloadDelta };
  } finally {
    db.close();
  }
}

export function clearNetworkHistory(mode: 'closed' | 'all' = 'closed'): number {
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = mode === 'all'
      ? db.prepare('DELETE FROM network_connections').run()
      : db.prepare('DELETE FROM network_connections WHERE active = 0').run();
    if (mode === 'all') {
      db.prepare('DELETE FROM network_traffic_samples').run();
      db.prepare('DELETE FROM network_hourly_stats').run();
      db.prepare('DELETE FROM network_node_traffic').run();
    }
    db.exec('COMMIT');
    return Number(result.changes ?? 0);
  } finally {
    db.close();
  }
}

export function readLatestNetworkTimestamp(): number | null {
  try {
    const db = openNetworkDatabase();
    try {
      const row = db.prepare('SELECT MAX(last_seen_ms) AS latest FROM network_connections').get() as { latest?: number | null } | undefined;
      return typeof row?.latest === 'number' && row.latest > 0 ? row.latest : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export function resolvePreferredAiGroup(
  preferredAiGroup: string,
  liveGroups: readonly ProxyGroupInfo[],
  runtimeGroups: readonly { name: string; type: string }[],
): string {
  const names = new Set<string>();
  for (const g of liveGroups) if (g.name) names.add(g.name);
  for (const g of runtimeGroups) if (g.name) names.add(g.name);
  if (preferredAiGroup && names.has(preferredAiGroup)) return preferredAiGroup;
  for (const candidate of PREFERRED_AI_GROUP_ORDER) {
    if (names.has(candidate)) return candidate;
  }
  const firstSelect = liveGroups.find((g) => g.type === 'Selector')?.name
    ?? runtimeGroups.find((g) => g.type === 'select')?.name;
  return firstSelect || preferredAiGroup || 'Proxy';
}

export function auditRuntimeRules(
  expectations: readonly RoutingExpectation[],
  runtime: ParsedClashVergeConfig,
): NetworkRuntimeRuleAudit[] {
  const topRules = runtime.customTopRules;
  let wncDirectSetIndex = -1;
  let wncDirectSetRule: string | null = null;
  let wncProxySetIndex = -1;
  let wncProxySetRule: string | null = null;
  let wncProcessDirectSetIndex = -1;
  let wncProcessDirectSetRule: string | null = null;
  let wncProcessProxySetIndex = -1;
  let wncProcessProxySetRule: string | null = null;
  for (let i = 0; i < topRules.length; i++) {
    const rule = topRules[i];
    const lower = rule.toLowerCase();
    if (lower.startsWith('rule-set,wnc_direct,')) {
      wncDirectSetIndex = i;
      wncDirectSetRule = rule;
    } else if (lower.startsWith('rule-set,wnc_proxy,')) {
      wncProxySetIndex = i;
      wncProxySetRule = rule;
    } else if (lower.startsWith('rule-set,wnc_process_direct,')) {
      wncProcessDirectSetIndex = i;
      wncProcessDirectSetRule = rule;
    } else if (lower.startsWith('rule-set,wnc_process_proxy,')) {
      wncProcessProxySetIndex = i;
      wncProcessProxySetRule = rule;
    }
  }

  return expectations.map((exp) => {
    if (!exp.enabled) {
      return {
        expectationId: exp.id,
        targetKind: exp.targetKind,
        pattern: exp.pattern,
        expectedRoute: exp.expectedRoute,
        targetGroup: exp.targetGroup,
        label: exp.label,
        enabled: false,
        matchedInRuntime: false,
        matchedRule: null,
        matchedRuleIndex: null,
        status: 'disabled',
        note: '策略已暂停',
      };
    }

    const prefix = exp.targetKind === 'process' ? 'process-name,' : 'domain-suffix,';
    const altPrefix = exp.targetKind === 'domain' ? 'domain,' : '';
    const needle = exp.pattern.toLowerCase();
    let hitIndex = -1;
    let hitRule: string | null = null;

    for (let i = 0; i < topRules.length; i++) {
      const rule = topRules[i];
      const lower = rule.toLowerCase();
      if (!lower.startsWith(prefix) && (!altPrefix || !lower.startsWith(altPrefix))) continue;
      const parts = lower.split(',').map((s) => s.trim());
      if (parts.length >= 3 && parts[1] === needle) {
        hitIndex = i;
        hitRule = rule;
        break;
      }
    }

    if (hitIndex < 0 && exp.targetKind === 'domain') {
      if (exp.expectedRoute === 'direct' && wncDirectSetIndex >= 0 && wncDirectSetRule) {
        return {
          expectationId: exp.id,
          targetKind: exp.targetKind,
          pattern: exp.pattern,
          expectedRoute: exp.expectedRoute,
          targetGroup: exp.targetGroup,
          label: exp.label,
          enabled: true,
          matchedInRuntime: true,
          matchedRule: wncDirectSetRule,
          matchedRuleIndex: wncDirectSetIndex + 1,
          status: 'ok',
          note: `动态规则集 #${wncDirectSetIndex + 1} 实时生效 (wnc_direct → DIRECT)`,
        };
      }
      if (exp.expectedRoute === 'proxy' && wncProxySetIndex >= 0 && wncProxySetRule) {
        const parts = wncProxySetRule.split(',').map((s) => s.trim());
        return {
          expectationId: exp.id,
          targetKind: exp.targetKind,
          pattern: exp.pattern,
          expectedRoute: exp.expectedRoute,
          targetGroup: exp.targetGroup,
          label: exp.label,
          enabled: true,
          matchedInRuntime: true,
          matchedRule: wncProxySetRule,
          matchedRuleIndex: wncProxySetIndex + 1,
          status: 'ok',
          note: `动态规则集 #${wncProxySetIndex + 1} 实时生效 (wnc_proxy → ${parts[2] ?? exp.targetGroup})`,
        };
      }
    }

    if (hitIndex < 0 && exp.targetKind === 'process') {
      if (exp.expectedRoute === 'direct' && wncProcessDirectSetIndex >= 0 && wncProcessDirectSetRule) {
        return {
          expectationId: exp.id,
          targetKind: exp.targetKind,
          pattern: exp.pattern,
          expectedRoute: exp.expectedRoute,
          targetGroup: exp.targetGroup,
          label: exp.label,
          enabled: true,
          matchedInRuntime: true,
          matchedRule: wncProcessDirectSetRule,
          matchedRuleIndex: wncProcessDirectSetIndex + 1,
          status: 'ok',
          note: `动态进程规则集 #${wncProcessDirectSetIndex + 1} 实时生效 (wnc_process_direct → DIRECT)`,
        };
      }
      if (exp.expectedRoute === 'proxy' && wncProcessProxySetIndex >= 0 && wncProcessProxySetRule) {
        const parts = wncProcessProxySetRule.split(',').map((s) => s.trim());
        return {
          expectationId: exp.id,
          targetKind: exp.targetKind,
          pattern: exp.pattern,
          expectedRoute: exp.expectedRoute,
          targetGroup: exp.targetGroup,
          label: exp.label,
          enabled: true,
          matchedInRuntime: true,
          matchedRule: wncProcessProxySetRule,
          matchedRuleIndex: wncProcessProxySetIndex + 1,
          status: 'ok',
          note: `动态进程规则集 #${wncProcessProxySetIndex + 1} 实时生效 (wnc_process_proxy → ${parts[2] ?? exp.targetGroup})`,
        };
      }
    }

    if (hitIndex < 0 || !hitRule) {
      return {
        expectationId: exp.id,
        targetKind: exp.targetKind,
        pattern: exp.pattern,
        expectedRoute: exp.expectedRoute,
        targetGroup: exp.targetGroup,
        label: exp.label,
        enabled: true,
        matchedInRuntime: false,
        matchedRule: null,
        matchedRuleIndex: null,
        status: 'missing',
        note: runtime.runtimeFound ? '当前运行时前 120 条规则未命中该条' : '未读取到 clash-verge.yaml',
      };
    }

    const parts = hitRule.split(',').map((s) => s.trim());
    const action = (parts[2] ?? '').toUpperCase();
    const isDirectRule = action === 'DIRECT';
    const ok = (exp.expectedRoute === 'direct' && isDirectRule) || (exp.expectedRoute === 'proxy' && !isDirectRule && action !== 'REJECT');

    return {
      expectationId: exp.id,
      targetKind: exp.targetKind,
      pattern: exp.pattern,
      expectedRoute: exp.expectedRoute,
      targetGroup: exp.targetGroup,
      label: exp.label,
      enabled: true,
      matchedInRuntime: true,
      matchedRule: hitRule,
      matchedRuleIndex: hitIndex + 1,
      status: ok ? 'ok' : 'mismatch',
      note: ok ? `运行时规则 #${hitIndex + 1} 已生效 (→ ${parts[2]})` : `规则方向冲突：当前为 → ${parts[2]}`,
    };
  });
}

export function generateGlobalExtendScript(
  expectations: readonly RoutingExpectation[],
  resolvedAiGroup: string,
  bridgeOrigin = 'http://127.0.0.1:4321',
): string {
  const enabled = expectations.filter((e) => e.enabled);
  const directProcessRules = enabled.filter((e) => e.expectedRoute === 'direct' && e.targetKind === 'process' && !isInspectionExemptProcess(e.pattern));
  const proxyProcessRules = enabled.filter((e) => e.expectedRoute === 'proxy' && e.targetKind === 'process' && !isInspectionExemptProcess(e.pattern));
  const customGroupDomainRules = enabled.filter(
    (e) => e.expectedRoute === 'proxy' && e.targetKind === 'domain'
      && e.targetGroup && e.targetGroup !== resolvedAiGroup && e.targetGroup !== 'OpenAI' && e.targetGroup !== 'Proxy',
  );
  const dynamicDirectCount = enabled.filter((e) => e.expectedRoute === 'direct' && e.targetKind === 'domain').length;
  const dynamicProxyCount = enabled.filter((e) => e.expectedRoute === 'proxy' && e.targetKind === 'domain').length;

  const preferredList = [
    resolvedAiGroup,
    ...PREFERRED_AI_GROUP_ORDER.filter((g) => g !== resolvedAiGroup),
  ];

  const cleanOrigin = bridgeOrigin.replace(/\/+$/, '');
  const lines: string[] = [
    '// White Night City · Studio Network 自动生成的 Clash Verge 全局扩展脚本（支持 Chrome 插件毫秒级热更新）',
    '// 粘贴至 Clash Verge Rev → 订阅 → 右键「全局扩展脚本」→ 保存并重载订阅一次；',
    '// 此后在 Chrome 扩展或本页增删域名规则，将自动热更新 wnc_direct / wnc_proxy 规则集，无需再次重载订阅。',
    '',
    'const PREFERRED_AI_GROUPS = [',
    ...preferredList.map((g) => `  ${JSON.stringify(g)},`),
    '];',
    '',
    'function resolveTargetGroup(config) {',
    '  const groups = Array.isArray(config["proxy-groups"]) ? config["proxy-groups"] : [];',
    '  const names = new Set(groups.map((g) => g && g.name).filter(Boolean));',
    '  for (const name of PREFERRED_AI_GROUPS) {',
    '    if (names.has(name)) return name;',
    '  }',
    '  const firstSelect = groups.find((g) => g && g.type === "select" && g.name);',
    '  return firstSelect ? firstSelect.name : "DIRECT";',
    '}',
    '',
    'function main(config, profileName) {',
    '  if (!config || typeof config !== "object") return config;',
    '  const aiGroup = resolveTargetGroup(config);',
    '',
    '  // 挂载 White Night City 本地动态域名 + 进程规则集（Mihomo 会自动缓存至 ./ruleset/*.yaml，离线亦可正常工作）',
    '  config["rule-providers"] = Object.assign({}, config["rule-providers"], {',
    '    wnc_direct: {',
    '      type: "http",',
    '      behavior: "domain",',
    '      format: "yaml",',
    `      url: ${JSON.stringify(`${cleanOrigin}/studio/network-rules/direct.yaml`)},`,
    '      path: "./ruleset/wnc-direct.yaml",',
    '      interval: 86400,',
    '      proxy: "DIRECT",',
    '    },',
    '    wnc_proxy: {',
    '      type: "http",',
    '      behavior: "domain",',
    '      format: "yaml",',
    `      url: ${JSON.stringify(`${cleanOrigin}/studio/network-rules/proxy.yaml`)},`,
    '      path: "./ruleset/wnc-proxy.yaml",',
    '      interval: 86400,',
    '      proxy: "DIRECT",',
    '    },',
    '    wnc_process_direct: {',
    '      type: "http",',
    '      behavior: "classical",',
    '      format: "yaml",',
    `      url: ${JSON.stringify(`${cleanOrigin}/studio/network-rules/process-direct.yaml`)},`,
    '      path: "./ruleset/wnc-process-direct.yaml",',
    '      interval: 86400,',
    '      proxy: "DIRECT",',
    '    },',
    '    wnc_process_proxy: {',
    '      type: "http",',
    '      behavior: "classical",',
    '      format: "yaml",',
    `      url: ${JSON.stringify(`${cleanOrigin}/studio/network-rules/process-proxy.yaml`)},`,
    '      path: "./ruleset/wnc-process-proxy.yaml",',
    '      interval: 86400,',
    '      proxy: "DIRECT",',
    '    },',
    '  });',
    '',
    '  const prependRules = [',
    '    // 1. 本地回环与局域网优先直连（保护本地 IDE / Language Server / 本地调试）',
    '    "DOMAIN,localhost,DIRECT",',
    '    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",',
    '    "IP-CIDR6,::1/128,DIRECT,no-resolve",',
    '    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",',
    '    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",',
    '    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",',
    '',
    `    // 2. White Night City & Chrome 插件动态域名规则集（当前直连 ${dynamicDirectCount} 条 / 代理 ${dynamicProxyCount} 条，支持毫秒级热重载）`,
    '    "RULE-SET,wnc_direct,DIRECT",',
    '    "RULE-SET,wnc_proxy," + aiGroup,',
    '',
    `    // 3. 动态进程规则集（当前直连 ${directProcessRules.length} 个 / 代理 ${proxyProcessRules.length} 个，新增进程规则亦可热重载）`,
    '    "RULE-SET,wnc_process_direct,DIRECT",',
    '    "RULE-SET,wnc_process_proxy," + aiGroup,',
    '',
    '    // 4. 期望直连的本地应用进程（离线兜底）',
    ...directProcessRules.map((e) => {
      const comment = e.label ? ` // ${e.label}` : '';
      return `    ${JSON.stringify(`PROCESS-NAME,${e.pattern},DIRECT`)},${comment}`;
    }),
    '',
    '    // 4. 期望走 AI / 代理节点的本地应用进程',
    ...proxyProcessRules.map((e) => {
      const useCustomGroup = e.targetGroup && e.targetGroup !== resolvedAiGroup && e.targetGroup !== 'OpenAI' && e.targetGroup !== 'Proxy';
      const expr = useCustomGroup
        ? JSON.stringify(`PROCESS-NAME,${e.pattern},${e.targetGroup}`)
        : `${JSON.stringify(`PROCESS-NAME,${e.pattern},`)} + aiGroup`;
      const comment = e.label ? ` // ${e.label}` : '';
      return `    ${expr},${comment}`;
    }),
    ...(customGroupDomainRules.length > 0
      ? [
          '',
          '    // 5. 指定独立策略组的自定义域名',
          ...customGroupDomainRules.map((e) => {
            const comment = e.label ? ` // ${e.label}` : '';
            return `    ${JSON.stringify(`DOMAIN-SUFFIX,${e.pattern},${e.targetGroup}`)},${comment}`;
          }),
        ]
      : []),
    '  ];',
    '',
    '  config["find-process-mode"] = "strict";',
    '  const existingRules = Array.isArray(config["rules"]) ? config["rules"] : [];',
    '  config["rules"] = prependRules.concat(existingRules);',
    '  return config;',
    '}',
  ];

  return lines.join('\n');
}

function queryPeriodSummary(
  db: DatabaseSync,
  period: 'today' | 'week' | 'month',
  label: string,
  fromMs: number,
  toMs: number,
): PeriodTrafficSummary {
  const agg = db.prepare(`
    SELECT
      COALESCE(SUM(upload_bytes), 0) AS upload_bytes,
      COALESCE(SUM(download_bytes), 0) AS download_bytes,
      COALESCE(SUM(direct_bytes), 0) AS direct_bytes,
      COALESCE(SUM(proxy_bytes), 0) AS proxy_bytes,
      COALESCE(SUM(reject_bytes), 0) AS reject_bytes,
      COALESCE(SUM(conn_count), 0) AS conn_count
    FROM network_hourly_stats
    WHERE hour_ms >= ?
  `).get(fromMs) as {
    upload_bytes: number; download_bytes: number; direct_bytes: number;
    proxy_bytes: number; reject_bytes: number; conn_count: number;
  };

  const nodeRows = db.prepare(`
    SELECT
      exit_node,
      proxy_group,
      COALESCE(SUM(upload_bytes), 0) AS upload_bytes,
      COALESCE(SUM(download_bytes), 0) AS download_bytes,
      COALESCE(SUM(conn_count), 0) AS conn_count
    FROM network_node_traffic
    WHERE hour_ms >= ?
    GROUP BY exit_node, proxy_group
    ORDER BY (SUM(upload_bytes) + SUM(download_bytes)) DESC, SUM(conn_count) DESC
  `).all(fromMs) as {
    exit_node: string; proxy_group: string; upload_bytes: number; download_bytes: number; conn_count: number;
  }[];

  const directBytes = Number(agg?.direct_bytes ?? 0);
  const proxyBytes = Number(agg?.proxy_bytes ?? 0);
  const rejectBytes = Number(agg?.reject_bytes ?? 0);
  const uploadBytes = Number(agg?.upload_bytes ?? 0);
  const downloadBytes = Number(agg?.download_bytes ?? 0);
  const totalBytes = directBytes + proxyBytes + rejectBytes;
  const dirPrx = directBytes + proxyBytes;
  const directPct = dirPrx > 0 ? Math.round((directBytes / dirPrx) * 100) : 0;
  const proxyPct = dirPrx > 0 ? 100 - directPct : 0;

  const nodeTotalBytes = nodeRows.reduce((sum, r) => sum + Number(r.upload_bytes) + Number(r.download_bytes), 0);
  const nodeTotalConns = nodeRows.reduce((sum, r) => sum + Number(r.conn_count), 0);
  const nodes: ProxyNodeShare[] = nodeRows.map((r) => {
    const up = Number(r.upload_bytes);
    const down = Number(r.download_bytes);
    const total = up + down;
    const sharePct = nodeTotalBytes > 0
      ? Math.round((total / nodeTotalBytes) * 1000) / 10
      : (nodeTotalConns > 0 ? Math.round((Number(r.conn_count) / nodeTotalConns) * 1000) / 10 : 0);
    return {
      exitNode: r.exit_node || 'PROXY',
      proxyGroup: r.proxy_group || 'Proxy',
      uploadBytes: up,
      downloadBytes: down,
      totalBytes: total,
      sharePct,
      connCount: Number(r.conn_count),
    };
  });

  return {
    period,
    label,
    fromMs,
    toMs,
    directBytes,
    proxyBytes,
    rejectBytes,
    uploadBytes,
    downloadBytes,
    totalBytes,
    directPct,
    proxyPct,
    connCount: Number(agg?.conn_count ?? 0),
    nodes,
  };
}

function buildTrendBuckets(
  db: DatabaseSync,
  granularity: TrendGranularity,
  now: number,
): TrendBucket[] {
  if (granularity === 'minute') {
    const slotMs = 60_000;
    const endSlot = Math.floor(now / slotMs) * slotMs;
    const count = 60;
    const startSlot = endSlot - (count - 1) * slotMs;
    const rows = db.prepare(`
      SELECT bucket_ms, upload_delta, download_delta, direct_bytes, proxy_bytes, active_conns, anomaly_conns
      FROM network_traffic_samples
      WHERE bucket_ms >= ?
      ORDER BY bucket_ms ASC
    `).all(startSlot) as {
      bucket_ms: number; upload_delta: number; download_delta: number;
      direct_bytes: number; proxy_bytes: number; active_conns: number; anomaly_conns: number;
    }[];
    const bySlot = new Map(rows.map((r) => [r.bucket_ms, r]));
    const out: TrendBucket[] = [];
    for (let i = 0; i < count; i++) {
      const s = startSlot + i * slotMs;
      const e = s + slotMs;
      const hit = bySlot.get(s);
      const p = cstParts(s);
      const pe = cstParts(e);
      const directBytes = Number(hit?.direct_bytes ?? 0);
      const proxyBytes = Number(hit?.proxy_bytes ?? 0);
      const uploadBytes = Number(hit?.upload_delta ?? 0);
      const downloadBytes = Number(hit?.download_delta ?? 0);
      out.push({
        startMs: s,
        endMs: e,
        label: `${pad2(p.hour)}:${pad2(p.minute)}`,
        rangeLabel: `${formatCstDate(s)} ${pad2(p.hour)}:${pad2(p.minute)} ~ ${pad2(pe.hour)}:${pad2(pe.minute)}`,
        uploadBytes,
        downloadBytes,
        directBytes,
        proxyBytes,
        totalBytes: directBytes + proxyBytes,
        connCount: Number(hit?.active_conns ?? 0),
        activeConns: Number(hit?.active_conns ?? 0),
        anomalyConns: Number(hit?.anomaly_conns ?? 0),
      });
    }
    return out;
  }

  if (granularity === 'hour') {
    const endSlot = Math.floor(now / HOUR_MS) * HOUR_MS;
    const count = 24;
    const startSlot = endSlot - (count - 1) * HOUR_MS;
    const rows = db.prepare(`
      SELECT hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, conn_count, active_conns, anomaly_conns
      FROM network_hourly_stats
      WHERE hour_ms >= ?
      ORDER BY hour_ms ASC
    `).all(startSlot) as {
      hour_ms: number; upload_bytes: number; download_bytes: number; direct_bytes: number;
      proxy_bytes: number; conn_count: number; active_conns: number; anomaly_conns: number;
    }[];
    const bySlot = new Map(rows.map((r) => [r.hour_ms, r]));
    const out: TrendBucket[] = [];
    for (let i = 0; i < count; i++) {
      const s = startSlot + i * HOUR_MS;
      const e = s + HOUR_MS;
      const hit = bySlot.get(s);
      const p = cstParts(s);
      const directBytes = Number(hit?.direct_bytes ?? 0);
      const proxyBytes = Number(hit?.proxy_bytes ?? 0);
      out.push({
        startMs: s,
        endMs: e,
        label: `${pad2(p.hour)}:00`,
        rangeLabel: `${formatCstDate(s)} ${pad2(p.hour)}:00 ~ ${pad2(p.hour)}:59`,
        uploadBytes: Number(hit?.upload_bytes ?? 0),
        downloadBytes: Number(hit?.download_bytes ?? 0),
        directBytes,
        proxyBytes,
        totalBytes: directBytes + proxyBytes,
        connCount: Number(hit?.conn_count ?? 0),
        activeConns: Number(hit?.active_conns ?? 0),
        anomalyConns: Number(hit?.anomaly_conns ?? 0),
      });
    }
    return out;
  }

  const { todayStartMs, weekStartMs } = cstCalendarBoundaries(now);

  if (granularity === 'day') {
    const count = 14;
    const startDay = todayStartMs - (count - 1) * DAY_MS;
    const rows = db.prepare(`
      SELECT hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, conn_count, active_conns, anomaly_conns
      FROM network_hourly_stats
      WHERE hour_ms >= ?
      ORDER BY hour_ms ASC
    `).all(startDay) as {
      hour_ms: number; upload_bytes: number; download_bytes: number; direct_bytes: number;
      proxy_bytes: number; conn_count: number; active_conns: number; anomaly_conns: number;
    }[];

    const byDay = new Map<number, TrendBucket>();
    for (let i = 0; i < count; i++) {
      const s = startDay + i * DAY_MS;
      byDay.set(s, {
        startMs: s,
        endMs: s + DAY_MS,
        label: formatCstMonthDay(s),
        rangeLabel: `${formatCstDate(s)} (全天 CST)`,
        uploadBytes: 0,
        downloadBytes: 0,
        directBytes: 0,
        proxyBytes: 0,
        totalBytes: 0,
        connCount: 0,
        activeConns: 0,
        anomalyConns: 0,
      });
    }
    for (const r of rows) {
      const dayOffset = Math.floor((r.hour_ms - startDay) / DAY_MS);
      const bucket = byDay.get(startDay + dayOffset * DAY_MS);
      if (!bucket) continue;
      bucket.uploadBytes += Number(r.upload_bytes);
      bucket.downloadBytes += Number(r.download_bytes);
      bucket.directBytes += Number(r.direct_bytes);
      bucket.proxyBytes += Number(r.proxy_bytes);
      bucket.totalBytes = bucket.directBytes + bucket.proxyBytes;
      bucket.connCount += Number(r.conn_count);
      bucket.activeConns = Math.max(bucket.activeConns, Number(r.active_conns));
      bucket.anomalyConns = Math.max(bucket.anomalyConns, Number(r.anomaly_conns));
    }
    return [...byDay.values()];
  }

  // Weekly buckets (Monday-start CST weeks, last 8 weeks)
  const count = 8;
  const weekMs = 7 * DAY_MS;
  const startWeek = weekStartMs - (count - 1) * weekMs;
  const rows = db.prepare(`
    SELECT hour_ms, upload_bytes, download_bytes, direct_bytes, proxy_bytes, conn_count, active_conns, anomaly_conns
    FROM network_hourly_stats
    WHERE hour_ms >= ?
    ORDER BY hour_ms ASC
  `).all(startWeek) as {
    hour_ms: number; upload_bytes: number; download_bytes: number; direct_bytes: number;
    proxy_bytes: number; conn_count: number; active_conns: number; anomaly_conns: number;
  }[];

  const byWeek = new Map<number, TrendBucket>();
  for (let i = 0; i < count; i++) {
    const s = startWeek + i * weekMs;
    const e = s + weekMs;
    const endDay = e - DAY_MS;
    byWeek.set(s, {
      startMs: s,
      endMs: e,
      label: formatCstMonthDay(s),
      rangeLabel: `${formatCstDate(s)} ~ ${formatCstDate(endDay)}`,
      uploadBytes: 0,
      downloadBytes: 0,
      directBytes: 0,
      proxyBytes: 0,
      totalBytes: 0,
      connCount: 0,
      activeConns: 0,
      anomalyConns: 0,
    });
  }
  for (const r of rows) {
    const wIdx = Math.floor((r.hour_ms - startWeek) / weekMs);
    const bucket = byWeek.get(startWeek + wIdx * weekMs);
    if (!bucket) continue;
    bucket.uploadBytes += Number(r.upload_bytes);
    bucket.downloadBytes += Number(r.download_bytes);
    bucket.directBytes += Number(r.direct_bytes);
    bucket.proxyBytes += Number(r.proxy_bytes);
    bucket.totalBytes = bucket.directBytes + bucket.proxyBytes;
    bucket.connCount += Number(r.conn_count);
    bucket.activeConns = Math.max(bucket.activeConns, Number(r.active_conns));
    bucket.anomalyConns = Math.max(bucket.anomalyConns, Number(r.anomaly_conns));
  }
  return [...byWeek.values()];
}

export interface ActionableProxyProcessSlice {
  bytes: number;
  connections: number;
  topHosts: string[];
  topRules: string[];
  exitNodes: string[];
}

export function detectDirectOptimizationCandidates(
  processes: readonly ProcessTrafficSummary[],
  actionableByProc?: ReadonlyMap<string, ActionableProxyProcessSlice>,
): DirectOptimizationCandidate[] {
  const candidates: DirectOptimizationCandidate[] = [];
  for (const proc of processes) {
    if (proc.proxyBytes <= 0 && proc.proxyConnections <= 0) continue;
    // Skip apps explicitly configured as expected-proxy (e.g. codex, Antigravity)
    if (proc.expectedRoute === 'proxy') continue;
    // Skip apps manually locked by the user to avoid misclick / unwanted Direct nudges
    if (proc.locked) continue;
    // Skip unknown process placeholder (common under Global mode where Mihomo skips process lookup)
    if (!proc.process || proc.process.toLowerCase() === 'unknown') continue;
    // Skip inspection-exempt processes (e.g. mailmaster.exe opening arbitrary links inside emails)
    if (isInspectionExemptProcess(proc.process)) continue;
    // Skip expected-direct apps that have ZERO active/post-rule anomalies (previous proxy traffic is expired or Global-mode override)
    if (proc.expectedRoute === 'direct' && proc.anomalyConnections === 0) continue;

    const act = actionableByProc?.get(proc.key);
    if (actionableByProc && (!act || (act.bytes <= 0 && act.connections <= 0))) continue;

    const proxyBytes = act ? act.bytes : proc.proxyBytes;
    const proxyConnections = act ? act.connections : proc.proxyConnections;
    const topHosts = act && act.topHosts.length > 0 ? act.topHosts : proc.topHosts;
    const topRules = act && act.topRules.length > 0 ? act.topRules : proc.topRules;
    const exitNodes = (act && act.exitNodes.length > 0 ? act.exitNodes : proc.exitNodes).filter((n) => n !== 'DIRECT');

    const procMatchDomestic = DOMESTIC_OR_SYSTEM_DIRECT_PROCESS_RE.test(proc.process);
    const hostMatchDomestic = topHosts.some((h) => DOMESTIC_OR_CDN_HOST_RE.test(h));
    const hitFallbackMatch = topRules.some((r) => /^(MATCH|FINAL)\b/i.test(r));
    const mixedSplit = proc.directConnections > 0 && proxyConnections > 0;

    let confidence: DirectOptimizationCandidate['confidence'] = 'review';
    let reason = '当前走代理但未配置明确策略，可结合目标域名确认是否改直连省流';

    if (proc.expectedRoute === 'direct') {
      confidence = 'high';
      reason = '已标记为期望直连但仍有新近/进行中代理流量，建议检查进程规则或补充域名直连';
    } else if (procMatchDomestic || hostMatchDomestic) {
      confidence = 'high';
      reason = procMatchDomestic
        ? '识别为国内软件或 Windows 系统组件，强烈建议改为 DIRECT 节省节点流量'
        : '主要访问国内域名或常见 CDN，建议调整为 DIRECT 直连';
    } else if (hitFallbackMatch && mixedSplit) {
      confidence = 'medium';
      reason = '存在直连与代理混跑且部分请求落入 MATCH 兜底走代理，可考虑收归直连';
    } else if (hitFallbackMatch) {
      confidence = 'medium';
      reason = '命中 MATCH 兜底规则走代理，如属国内服务/下载流量建议切直连';
    } else if (mixedSplit) {
      confidence = 'medium';
      reason = '同时存在直连与代理流量，可检查代理连接是否可转直连';
    }

    candidates.push({
      key: proc.key,
      process: proc.process,
      hostApp: proc.hostApp,
      proxyBytes,
      directBytes: proc.directBytes,
      proxyConnections,
      directConnections: proc.directConnections,
      topHosts,
      topRules,
      exitNodes,
      confidence,
      reason,
    });
  }

  const rank = { high: 0, medium: 1, review: 2 } as const;
  candidates.sort((a, b) =>
    rank[a.confidence] - rank[b.confidence]
    || b.proxyBytes - a.proxyBytes
    || b.proxyConnections - a.proxyConnections,
  );
  return candidates.slice(0, 12);
}

export interface NetworkQueryFilters {
  window?: '1h' | '6h' | '24h' | '72h' | 'all';
  granularity?: TrendGranularity;
  route?: 'all' | 'direct' | 'proxy' | 'reject' | 'anomaly' | 'override';
  active?: 'all' | 'active' | 'closed';
  process?: string;
  q?: string;
  limit?: number;
  logFromMs?: number;
  logToMs?: number;
  logProcess?: string;
  logGroup?: string;
  logRoute?: UsageLogRouteFilter;
  logOrder?: UsageLogSort;
  logMerge?: boolean;
  logQ?: string;
  logPage?: number;
  logPageSize?: number;
}

function windowCutoffMs(window: NonNullable<NetworkQueryFilters['window']>, now: number): number {
  switch (window) {
    case '1h': return now - HOUR_MS;
    case '6h': return now - 6 * HOUR_MS;
    case '24h': return now - 24 * HOUR_MS;
    case '72h': return now - 72 * HOUR_MS;
    default: return 0;
  }
}

interface RawConnSqlRow {
  id: string; first_seen_ms: number; last_seen_ms: number; closed_ms: number | null; active: number;
  process: string; process_path: string; host_app: string; host: string; dst_ip: string; dst_port: string;
  src_ip: string; src_port: string; network: string; conn_type: string; rule: string; rule_payload: string;
  chains_json: string; route_kind: NetworkRouteKind; proxy_group: string; exit_node: string;
  upload_bytes: number; download_bytes: number; expected_route: ExpectedRoute | null;
  expectation_label: string; anomaly: number; mode_override: ModeOverrideKind; anomaly_reason: string;
  hit_count?: number;
}

function mapSqlConnRow(r: RawConnSqlRow): TrafficConnectionRow {
  let chains: string[] = [];
  try {
    const parsed = JSON.parse(r.chains_json);
    if (Array.isArray(parsed)) chains = parsed.map(String);
  } catch {
    chains = [];
  }
  return {
    id: r.id,
    firstSeenMs: r.first_seen_ms,
    lastSeenMs: r.last_seen_ms,
    closedMs: r.closed_ms,
    active: r.active === 1,
    process: r.process || 'unknown',
    processPath: r.process_path || '',
    hostApp: r.host_app || '',
    host: r.host || '',
    dstIp: r.dst_ip || '',
    dstPort: r.dst_port || '',
    srcIp: r.src_ip || '',
    srcPort: r.src_port || '',
    network: r.network || 'tcp',
    connType: r.conn_type || '',
    rule: r.rule || '',
    rulePayload: r.rule_payload || '',
    chains,
    routeKind: r.route_kind,
    proxyGroup: r.proxy_group || '',
    exitNode: r.exit_node || '',
    uploadBytes: r.upload_bytes,
    downloadBytes: r.download_bytes,
    expectedRoute: r.expected_route,
    expectationLabel: r.expectation_label || '',
    anomaly: r.anomaly === 1,
    modeOverride: r.mode_override === 'global' || r.mode_override === 'direct' ? r.mode_override : 'none',
    anomalyReason: r.anomaly_reason || '',
    ...(Number(r.hit_count ?? 1) > 1 ? { mergedCount: Number(r.hit_count) } : {}),
  };
}

function buildUsageLogWhere(filters: NetworkQueryFilters, now: number): {
  fromMs: number;
  toMs: number;
  whereSql: string;
  params: (string | number)[];
} {
  const { todayStartMs } = cstCalendarBoundaries(now);
  const fromMs = typeof filters.logFromMs === 'number' && Number.isFinite(filters.logFromMs) && filters.logFromMs >= 0
    ? Math.floor(filters.logFromMs)
    : todayStartMs;
  const toMs = typeof filters.logToMs === 'number' && Number.isFinite(filters.logToMs) && filters.logToMs > 0
    ? Math.floor(filters.logToMs)
    : now;

  const where: string[] = ['first_seen_ms <= ?', 'last_seen_ms >= ?'];
  const params: (string | number)[] = [toMs, fromMs];

  const logRoute = filters.logRoute ?? 'all';
  if (logRoute === 'direct') where.push("route_kind = 'direct'");
  else if (logRoute === 'proxy') where.push("route_kind = 'proxy'");
  else if (logRoute === 'reject') where.push("route_kind = 'reject'");
  else if (logRoute === 'anomaly') where.push('anomaly = 1');
  else if (logRoute === 'override') where.push("mode_override <> 'none'");
  else if (logRoute === 'active') where.push('active = 1');
  else if (logRoute === 'closed') where.push('active = 0');

  const logProcess = (filters.logProcess ?? '').trim().toLowerCase();
  if (logProcess) {
    where.push('(LOWER(process) LIKE ? OR LOWER(host_app) LIKE ?)');
    params.push(`%${logProcess}%`, `%${logProcess}%`);
  }

  const logGroup = (filters.logGroup ?? '').trim();
  if (logGroup && logGroup !== 'all') {
    where.push('(proxy_group = ? OR exit_node = ?)');
    params.push(logGroup, logGroup);
  }

  const logQ = (filters.logQ ?? '').trim().toLowerCase();
  if (logQ) {
    where.push('(LOWER(process) LIKE ? OR LOWER(host_app) LIKE ? OR LOWER(host) LIKE ? OR LOWER(dst_ip) LIKE ? OR LOWER(rule) LIKE ? OR LOWER(rule_payload) LIKE ? OR LOWER(exit_node) LIKE ? OR LOWER(proxy_group) LIKE ?)');
    const like = `%${logQ}%`;
    params.push(like, like, like, like, like, like, like, like);
  }

  return { fromMs, toMs, whereSql: where.join(' AND '), params };
}

export function deleteUsageLogEntries(input: {
  scope: 'ids' | 'group' | 'filtered';
  ids?: readonly string[];
  group?: {
    process?: string;
    hostApp?: string;
    host?: string;
    dstPort?: string;
    routeKind?: string;
    proxyGroup?: string;
    exitNode?: string;
    rule?: string;
    rulePayload?: string;
    modeOverride?: string;
  };
  filters?: NetworkQueryFilters;
}, now = Date.now()): number {
  const db = openNetworkDatabase();
  try {
    db.exec('BEGIN IMMEDIATE');
    let deleted = 0;
    if (input.scope === 'ids') {
      const cleanIds = (input.ids ?? []).map((s) => String(s || '').trim()).filter(Boolean).slice(0, 200);
      const del = db.prepare('DELETE FROM network_connections WHERE id = ? AND active = 0');
      for (const id of cleanIds) {
        const res = del.run(id);
        deleted += Number(res.changes ?? 0);
      }
    } else if (input.scope === 'group' && input.group) {
      const g = input.group;
      const { whereSql, params } = buildUsageLogWhere(input.filters ?? {}, now);
      const procLower = (g.process ?? '').trim().toLowerCase();
      const procCond = procLower === 'unknown' || procLower === ''
        ? "(LOWER(process) = '' OR LOWER(process) = 'unknown')"
        : 'LOWER(process) = ?';
      const extraParams: (string | number)[] = [];
      if (procLower !== 'unknown' && procLower !== '') extraParams.push(procLower);
      extraParams.push(
        (g.hostApp ?? '').trim().toLowerCase(),
        (g.host ?? '').trim().toLowerCase(),
        String(g.dstPort ?? ''),
        String(g.routeKind ?? ''),
        String(g.proxyGroup ?? ''),
        String(g.exitNode ?? ''),
        String(g.rule ?? ''),
        String(g.rulePayload ?? ''),
        String(g.modeOverride ?? 'none'),
      );
      const res = db.prepare(`
        DELETE FROM network_connections
        WHERE active = 0 AND ${whereSql}
          AND ${procCond}
          AND LOWER(host_app) = ?
          AND LOWER(host) = ?
          AND dst_port = ?
          AND route_kind = ?
          AND proxy_group = ?
          AND exit_node = ?
          AND rule = ?
          AND rule_payload = ?
          AND mode_override = ?
      `).run(...params, ...extraParams);
      deleted = Number(res.changes ?? 0);
    } else if (input.scope === 'filtered') {
      const { whereSql, params } = buildUsageLogWhere(input.filters ?? {}, now);
      const res = db.prepare(`DELETE FROM network_connections WHERE active = 0 AND ${whereSql}`).run(...params);
      deleted = Number(res.changes ?? 0);
    }
    db.exec('COMMIT');
    return deleted;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    db.close();
  }
}

function queryUsageLog(db: DatabaseSync, filters: NetworkQueryFilters, now: number): UsageLogPage {
  const { fromMs, toMs, whereSql, params } = buildUsageLogWhere(filters, now);
  const pageSize = Math.max(10, Math.min(100, filters.logPageSize ?? 50));
  const requestedPage = Math.max(1, Math.floor(filters.logPage ?? 1));
  const rawTotalRow = db.prepare(`SELECT COALESCE(SUM(hit_count), 0) AS cnt FROM network_connections WHERE ${whereSql}`).get(...params) as { cnt?: number };
  const rawTotal = Number(rawTotalRow?.cnt ?? 0);
  const merged = Boolean(filters.logMerge);

  let total = rawTotal;
  let totalPages = Math.max(1, Math.ceil(total / pageSize));
  let page = Math.min(requestedPage, totalPages);
  let offset = (page - 1) * pageSize;
  let items: TrafficConnectionRow[] = [];

  if (merged) {
    const groupBySql = 'LOWER(process), LOWER(host_app), LOWER(host), dst_port, route_kind, proxy_group, exit_node, rule, rule_payload, mode_override';
    const groupedTotalRow = db.prepare(`
      SELECT COUNT(*) AS cnt FROM (
        SELECT 1 FROM network_connections WHERE ${whereSql} GROUP BY ${groupBySql}
      )
    `).get(...params) as { cnt?: number };
    total = Number(groupedTotalRow?.cnt ?? 0);
    totalPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(requestedPage, totalPages);
    offset = (page - 1) * pageSize;

    const mergedOrderSql = filters.logOrder === 'live'
      ? 'MAX(active) DESC, MAX(last_seen_ms) DESC, MAX(first_seen_ms) DESC'
      : 'MAX(first_seen_ms) DESC, MAX(last_seen_ms) DESC';

    const groupedRows = db.prepare(`
      SELECT
        MAX(id) AS id,
        MAX(first_seen_ms) AS first_seen_ms,
        MIN(first_seen_ms) AS merged_span_from_ms,
        MAX(last_seen_ms) AS last_seen_ms,
        MAX(closed_ms) AS closed_ms,
        MAX(active) AS active,
        SUM(hit_count) AS merged_count,
        SUM(active) AS merged_active_count,
        SUM(anomaly) AS merged_anomaly_count,
        process,
        MAX(process_path) AS process_path,
        host_app,
        host,
        MAX(dst_ip) AS dst_ip,
        dst_port,
        MAX(src_ip) AS src_ip,
        MAX(src_port) AS src_port,
        MAX(network) AS network,
        MAX(conn_type) AS conn_type,
        rule,
        rule_payload,
        MAX(chains_json) AS chains_json,
        route_kind,
        proxy_group,
        exit_node,
        SUM(upload_bytes) AS upload_bytes,
        SUM(download_bytes) AS download_bytes,
        MAX(expected_route) AS expected_route,
        MAX(expectation_label) AS expectation_label,
        MAX(anomaly) AS anomaly,
        mode_override,
        MAX(anomaly_reason) AS anomaly_reason
      FROM network_connections
      WHERE ${whereSql}
      GROUP BY ${groupBySql}
      ORDER BY ${mergedOrderSql}
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset) as unknown as (RawConnSqlRow & {
      merged_count: number;
      merged_active_count: number;
      merged_anomaly_count: number;
      merged_span_from_ms: number;
    })[];

    items = groupedRows.map((r) => ({
      ...mapSqlConnRow(r),
      mergedCount: Number(r.merged_count ?? 1),
      mergedActiveCount: Number(r.merged_active_count ?? 0),
      mergedAnomalyCount: Number(r.merged_anomaly_count ?? 0),
      mergedSpanFromMs: Number(r.merged_span_from_ms ?? r.first_seen_ms),
    }));
  } else {
    const rowCountRow = db.prepare(`SELECT COUNT(*) AS cnt FROM network_connections WHERE ${whereSql}`).get(...params) as { cnt?: number };
    total = Number(rowCountRow?.cnt ?? 0);
    totalPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(requestedPage, totalPages);
    offset = (page - 1) * pageSize;

    const orderSql = filters.logOrder === 'live'
      ? 'active DESC, last_seen_ms DESC, first_seen_ms DESC'
      : 'first_seen_ms DESC, last_seen_ms DESC';

    const rows = db.prepare(`
      SELECT id, first_seen_ms, last_seen_ms, closed_ms, active,
             process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
             network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
             upload_bytes, download_bytes, expected_route, expectation_label, anomaly, mode_override, anomaly_reason, hit_count
      FROM network_connections
      WHERE ${whereSql}
      ORDER BY ${orderSql}
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset) as unknown as RawConnSqlRow[];
    items = rows.map(mapSqlConnRow);
  }

  const groupRows = db.prepare(`
    SELECT DISTINCT proxy_group FROM network_connections WHERE proxy_group <> '' ORDER BY proxy_group ASC LIMIT 60
  `).all() as { proxy_group: string }[];
  const nodeRows = db.prepare(`
    SELECT DISTINCT exit_node FROM network_connections WHERE exit_node <> '' AND exit_node <> 'DIRECT' ORDER BY exit_node ASC LIMIT 60
  `).all() as { exit_node: string }[];

  return {
    items,
    total,
    rawTotal,
    merged,
    page,
    pageSize,
    totalPages,
    fromMs,
    toMs,
    availableGroups: groupRows.map((g) => g.proxy_group),
    availableNodes: nodeRows.map((n) => n.exit_node),
  };
}

export function queryNetworkStore(filters: NetworkQueryFilters = {}, now = Date.now()): {
  window: '1h' | '6h' | '24h' | '72h' | 'all';
  trendGranularity: TrendGranularity;
  settings: StoredNetworkSettings;
  periodStats: PeriodStatsBundle;
  totals: NetworkTotals;
  processes: ProcessTrafficSummary[];
  directCandidates: DirectOptimizationCandidate[];
  anomalies: TrafficConnectionRow[];
  modeOverrides: TrafficConnectionRow[];
  connections: TrafficConnectionRow[];
  totalFilteredConnections: number;
  usageLog: UsageLogPage;
  buckets: TrafficBucket[];
  trendBuckets: TrendBucket[];
  expectations: RoutingExpectation[];
  lockedProcesses: string[];
} {
  const window = filters.window ?? '24h';
  const trendGranularity: TrendGranularity = filters.granularity ?? 'minute';
  const cutoff = windowCutoffMs(window, now);
  const limit = Math.max(10, Math.min(400, filters.limit ?? 160));
  const db = openNetworkDatabase();
  try {
    // Self-heal any un-rolled byte deltas (e.g. if an older HMR collector wrote directly to network_connections)
    reconcileNetworkRollups(db);
    const settings = readStoredNetworkSettings(db);
    const expectations = listExpectations(db);
    const lockedProcesses = readLockedProcesses(db);
    const lockedSet = new Set(lockedProcesses);

    const { todayStartMs, weekStartMs, monthStartMs } = cstCalendarBoundaries(now);
    const periodStats: PeriodStatsBundle = {
      today: queryPeriodSummary(db, 'today', '今日', todayStartMs, now),
      week: queryPeriodSummary(db, 'week', '本周', weekStartMs, now),
      month: queryPeriodSummary(db, 'month', '本月', monthStartMs, now),
    };

    const rawRows = db.prepare(`
      SELECT id, first_seen_ms, last_seen_ms, closed_ms, active,
             process, process_path, host_app, host, dst_ip, dst_port, src_ip, src_port,
             network, conn_type, rule, rule_payload, chains_json, route_kind, proxy_group, exit_node,
             upload_bytes, download_bytes, expected_route, expectation_label, anomaly, mode_override, anomaly_reason, hit_count
      FROM network_connections
      WHERE active = 1 OR last_seen_ms >= ?
      ORDER BY active DESC, last_seen_ms DESC
    `).all(cutoff) as unknown as RawConnSqlRow[];

    const allRows: TrafficConnectionRow[] = rawRows.map(mapSqlConnRow);

    const totals: NetworkTotals = {
      totalConnections: 0,
      activeConnections: 0,
      directConnections: 0,
      proxyConnections: 0,
      rejectConnections: 0,
      anomalyConnections: 0,
      modeOverrideConnections: 0,
      activeModeOverrideConnections: 0,
      directBytes: 0,
      proxyBytes: 0,
      uploadBytes: 0,
      downloadBytes: 0,
      totalBytes: 0,
      distinctProcesses: 0,
    };

    const procBuckets = new Map<string, {
      summary: ProcessTrafficSummary;
      hostCounts: Map<string, number>;
      ruleCounts: Map<string, number>;
      nodeSet: Set<string>;
      reasonSet: Set<string>;
      actionableProxyBytes: number;
      actionableProxyConns: number;
      actionableProxyHostCounts: Map<string, number>;
      actionableProxyRuleCounts: Map<string, number>;
      actionableProxyNodeSet: Set<string>;
    }>();

    // Track latest DIRECT connection per (process, host) so older closed proxy rows superseded by DIRECT expire cleanly.
    const latestDirectByTarget = new Map<string, number>();
    for (const row of allRows) {
      if (row.routeKind === 'direct' && row.host) {
        const tKey = `${row.process.toLowerCase()}|${row.host.toLowerCase()}`;
        const prev = latestDirectByTarget.get(tKey) ?? 0;
        if (row.lastSeenMs > prev) latestDirectByTarget.set(tKey, row.lastSeenMs);
      }
    }

    const anomalies: TrafficConnectionRow[] = [];
    const modeOverrides: TrafficConnectionRow[] = [];

    for (const row of allRows) {
      const hits = row.mergedCount && row.mergedCount > 1 ? row.mergedCount : 1;
      const bytes = row.uploadBytes + row.downloadBytes;
      totals.totalConnections += hits;
      if (row.active) totals.activeConnections++;
      if (row.routeKind === 'direct') { totals.directConnections += hits; totals.directBytes += bytes; }
      else if (row.routeKind === 'proxy') { totals.proxyConnections += hits; totals.proxyBytes += bytes; }
      else if (row.routeKind === 'reject') { totals.rejectConnections += hits; }
      if (row.anomaly) {
        totals.anomalyConnections++;
        if (anomalies.length < 80) anomalies.push(row);
      }
      if (row.modeOverride !== 'none') {
        totals.modeOverrideConnections++;
        if (row.active) totals.activeModeOverrideConnections++;
        if (modeOverrides.length < 80) modeOverrides.push(row);
      }
      totals.uploadBytes += row.uploadBytes;
      totals.downloadBytes += row.downloadBytes;
      totals.totalBytes += bytes;

      const procKey = row.hostApp ? `${row.process.toLowerCase()}::${row.hostApp.toLowerCase()}` : row.process.toLowerCase();
      let entry = procBuckets.get(procKey);
      if (!entry) {
        const isUnknownProc = !row.process || row.process.toLowerCase() === 'unknown';
        const exp = isUnknownProc ? null : matchExpectation(expectations, row.process, row.hostApp, '');
        entry = {
          summary: {
            key: procKey,
            process: row.process,
            hostApp: row.hostApp,
            processPath: row.processPath,
            activeConnections: 0,
            totalConnections: 0,
            directConnections: 0,
            proxyConnections: 0,
            rejectConnections: 0,
            anomalyConnections: 0,
            modeOverrideConnections: 0,
            directBytes: 0,
            proxyBytes: 0,
            uploadBytes: 0,
            downloadBytes: 0,
            totalBytes: 0,
            lastSeenMs: row.lastSeenMs,
            topHosts: [],
            topRules: [],
            exitNodes: [],
            expectedRoute: exp?.expectedRoute ?? null,
            expectationLabel: isUnknownProc
              ? '未归属进程 · 按域名分流'
              : (exp?.label || exp?.pattern || ''),
            anomalyReasons: [],
            locked: !isUnknownProc && (lockedSet.has(procKey) || lockedSet.has(row.process.toLowerCase())),
          },
          hostCounts: new Map(),
          ruleCounts: new Map(),
          nodeSet: new Set(),
          reasonSet: new Set(),
          actionableProxyBytes: 0,
          actionableProxyConns: 0,
          actionableProxyHostCounts: new Map(),
          actionableProxyRuleCounts: new Map(),
          actionableProxyNodeSet: new Set(),
        };
        procBuckets.set(procKey, entry);
      }
      const s = entry.summary;
      if (!s.processPath && row.processPath) s.processPath = row.processPath;
      if (row.lastSeenMs > s.lastSeenMs) s.lastSeenMs = row.lastSeenMs;
      s.totalConnections += hits;
      if (row.active) s.activeConnections++;
      if (row.routeKind === 'direct') { s.directConnections += hits; s.directBytes += bytes; }
      else if (row.routeKind === 'proxy') { s.proxyConnections += hits; s.proxyBytes += bytes; }
      else if (row.routeKind === 'reject') { s.rejectConnections += hits; }
      if (row.anomaly) {
        s.anomalyConnections++;
        if (row.anomalyReason) entry.reasonSet.add(row.anomalyReason);
      }
      if (row.modeOverride !== 'none') {
        s.modeOverrideConnections++;
      }
      s.uploadBytes += row.uploadBytes;
      s.downloadBytes += row.downloadBytes;
      s.totalBytes += bytes;
      const hostLabel = row.host || row.dstIp;
      if (hostLabel) entry.hostCounts.set(hostLabel, (entry.hostCounts.get(hostLabel) ?? 0) + hits);
      const ruleLabel = row.rulePayload ? `${row.rule}(${row.rulePayload})` : row.rule;
      if (ruleLabel) entry.ruleCounts.set(ruleLabel, (entry.ruleCounts.get(ruleLabel) ?? 0) + hits);
      if (row.exitNode) entry.nodeSet.add(row.exitNode);

      // Actionable proxy traffic slice for Direct Optimization Advisor:
      // excludes Global-mode overrides, closed rows predating a newly added Direct rule,
      // and closed rows superseded by a newer DIRECT connection on the same (process, host).
      if (row.routeKind === 'proxy') {
        const isGlobalConn =
          row.modeOverride === 'global'
          || row.proxyGroup.toUpperCase() === 'GLOBAL'
          || row.chains.some((c) => c.toUpperCase() === 'GLOBAL');
        let expiredByDirect = false;
        if (!row.active && row.lastSeenMs > 0) {
          const allMatches = findAllMatchingExpectations(expectations, row.process, row.hostApp, row.host);
          const latestDirectRuleMs = allMatches
            .filter((m) => m.expectedRoute === 'direct')
            .reduce((max, m) => Math.max(max, m.createdMs || 0), 0);
          if (latestDirectRuleMs > 0 && row.lastSeenMs < latestDirectRuleMs) {
            expiredByDirect = true;
          } else if (row.host) {
            const newerDirectMs = latestDirectByTarget.get(`${row.process.toLowerCase()}|${row.host.toLowerCase()}`) ?? 0;
            if (newerDirectMs > row.lastSeenMs) expiredByDirect = true;
          }
        }
        if (!isGlobalConn && !expiredByDirect) {
          entry.actionableProxyBytes += bytes;
          entry.actionableProxyConns += hits;
          if (hostLabel) entry.actionableProxyHostCounts.set(hostLabel, (entry.actionableProxyHostCounts.get(hostLabel) ?? 0) + hits);
          if (ruleLabel) entry.actionableProxyRuleCounts.set(ruleLabel, (entry.actionableProxyRuleCounts.get(ruleLabel) ?? 0) + hits);
          if (row.exitNode) entry.actionableProxyNodeSet.add(row.exitNode);
        }
      }
    }

    const actionableProxyByProc = new Map<string, ActionableProxyProcessSlice>();
    const processes: ProcessTrafficSummary[] = [...procBuckets.values()].map((b) => {
      const { summary, hostCounts, ruleCounts, nodeSet, reasonSet } = b;
      summary.topHosts = [...hostCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
      summary.topRules = [...ruleCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
      summary.exitNodes = [...nodeSet].slice(0, 4);
      summary.anomalyReasons = [...reasonSet].slice(0, 3);
      actionableProxyByProc.set(summary.key, {
        bytes: b.actionableProxyBytes,
        connections: b.actionableProxyConns,
        topHosts: [...b.actionableProxyHostCounts.entries()].sort((a, x) => x[1] - a[1]).slice(0, 4).map(([k]) => k),
        topRules: [...b.actionableProxyRuleCounts.entries()].sort((a, x) => x[1] - a[1]).slice(0, 3).map(([k]) => k),
        exitNodes: [...b.actionableProxyNodeSet].slice(0, 4),
      });
      return summary;
    });
    processes.sort((a, b) =>
      (b.anomalyConnections > 0 ? 1 : 0) - (a.anomalyConnections > 0 ? 1 : 0)
      || b.totalBytes - a.totalBytes
      || b.activeConnections - a.activeConnections
      || b.totalConnections - a.totalConnections
      || a.process.localeCompare(b.process),
    );
    totals.distinctProcesses = processes.length;

    const directCandidates = detectDirectOptimizationCandidates(processes, actionableProxyByProc);

    // Filter live/window connections ledger
    const procFilter = (filters.process ?? '').trim().toLowerCase();
    const qFilter = (filters.q ?? '').trim().toLowerCase();
    const filtered = allRows.filter((row) => {
      if (filters.active === 'active' && !row.active) return false;
      if (filters.active === 'closed' && row.active) return false;
      if (filters.route === 'direct' && row.routeKind !== 'direct') return false;
      if (filters.route === 'proxy' && row.routeKind !== 'proxy') return false;
      if (filters.route === 'reject' && row.routeKind !== 'reject') return false;
      if (filters.route === 'anomaly' && !row.anomaly) return false;
      if (filters.route === 'override' && row.modeOverride === 'none') return false;
      if (procFilter) {
        const key = row.hostApp ? `${row.process.toLowerCase()}::${row.hostApp.toLowerCase()}` : row.process.toLowerCase();
        if (key !== procFilter && row.process.toLowerCase() !== procFilter) return false;
      }
      if (qFilter) {
        const hay = `${row.process} ${row.hostApp} ${row.host} ${row.dstIp}:${row.dstPort} ${row.rule} ${row.rulePayload} ${row.chains.join(' ')} ${row.anomalyReason}`.toLowerCase();
        if (!hay.includes(qFilter)) return false;
      }
      return true;
    });

    const bucketRows = db.prepare(`
      SELECT bucket_ms, upload_delta, download_delta, direct_bytes, proxy_bytes, active_conns, anomaly_conns
      FROM network_traffic_samples
      WHERE bucket_ms >= ?
      ORDER BY bucket_ms ASC
    `).all(cutoff) as {
      bucket_ms: number; upload_delta: number; download_delta: number;
      direct_bytes: number; proxy_bytes: number; active_conns: number; anomaly_conns: number;
    }[];

    const buckets: TrafficBucket[] = bucketRows.slice(-120).map((b) => ({
      bucketMs: b.bucket_ms,
      uploadBytes: b.upload_delta,
      downloadBytes: b.download_delta,
      directBytes: b.direct_bytes,
      proxyBytes: b.proxy_bytes,
      activeConns: b.active_conns,
      anomalyConns: b.anomaly_conns,
    }));

    const trendBuckets = buildTrendBuckets(db, trendGranularity, now);
    const usageLog = queryUsageLog(db, filters, now);

    return {
      window,
      trendGranularity,
      settings,
      periodStats,
      totals,
      processes,
      directCandidates,
      anomalies,
      modeOverrides,
      connections: filtered.slice(0, limit),
      totalFilteredConnections: filtered.length,
      usageLog,
      buckets,
      trendBuckets,
      expectations,
      lockedProcesses,
    };
  } finally {
    db.close();
  }
}

export { formatCstDateTime };
