const DEFAULT_BRIDGE_ORIGIN = 'http://127.0.0.1:4321';

async function getBridgeOrigin() {
  try {
    const saved = await chrome.storage.local.get(['bridgeOrigin']);
    const raw = typeof saved.bridgeOrigin === 'string' ? saved.bridgeOrigin.trim() : '';
    return raw ? raw.replace(/\/+$/, '') : DEFAULT_BRIDGE_ORIGIN;
  } catch {
    return DEFAULT_BRIDGE_ORIGIN;
  }
}

function extractHost(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

async function setBadge(tabId, text, color, title) {
  try {
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    if (chrome.action.setBadgeTextColor) {
      await chrome.action.setBadgeTextColor({ tabId, color: '#081014' });
    }
    if (title) await chrome.action.setTitle({ tabId, title });
  } catch {
    // Tab may have closed
  }
}

async function refreshTabBadge(tab) {
  if (!tab || typeof tab.id !== 'number') return;
  const host = extractHost(tab.url || '');
  const origin = await getBridgeOrigin();
  const query = host ? `?host=${encodeURIComponent(host)}` : '';

  try {
    const res = await fetch(`${origin}/studio/network-bridge.json${query}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const b = data?.bridge;
    if (!b || !b.connected) {
      await setBadge(tab.id, 'OFF', '#6d7f86', 'Clash Bridge: Mihomo 未连接');
      return;
    }

    if (b.mode === 'global') {
      await setBadge(tab.id, 'GLB', '#e2bd64', 'Clash 当前处于全局模式 (GLOBAL)');
      return;
    }
    if (b.mode === 'direct') {
      await setBadge(tab.id, 'ALL', '#58cb9e', 'Clash 当前处于全局直连模式 (DIRECT)');
      return;
    }

    const recent = b.hostStatus?.recentConnection;
    const exp = b.hostStatus?.matchedExpectation;
    const effective = recent?.routeKind || exp?.expectedRoute || '';

    if (effective === 'direct') {
      await setBadge(tab.id, 'DIR', '#58cb9e', `${host || '当前标签'}: 直连 DIRECT${recent?.rule ? ` (${recent.rule})` : ''}`);
    } else if (effective === 'proxy') {
      const node = recent?.exitNode || b.resolvedAiGroup || 'Proxy';
      await setBadge(tab.id, 'PRX', '#65b0f0', `${host || '当前标签'}: 代理 → ${node}`);
    } else if (effective === 'reject') {
      await setBadge(tab.id, 'REJ', '#eb7e6f', `${host || '当前标签'}: 拒绝 REJECT`);
    } else {
      await setBadge(tab.id, '', '#354b52', `Clash Bridge (${b.mode.toUpperCase()})`);
    }
  } catch {
    await setBadge(tab.id, 'OFF', '#5a6870', 'White Night City 本地桥接未运行 (127.0.0.1:4321)');
  }
}

async function refreshActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) await refreshTabBadge(tab);
  } catch {
    // Ignore
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('wnc-clash-badge-sync', { periodInMinutes: 0.5 });
  void refreshActiveTab();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('wnc-clash-badge-sync', { periodInMinutes: 0.5 });
  void refreshActiveTab();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'wnc-clash-badge-sync') void refreshActiveTab();
});

chrome.tabs.onActivated.addListener(() => {
  void refreshActiveTab();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.status === 'complete' || changeInfo.url)) {
    void refreshTabBadge(tab);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'refresh-badge') {
    void refreshActiveTab().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});
