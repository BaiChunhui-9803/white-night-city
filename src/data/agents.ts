export const agentProviders = {
  codex: { label: 'Codex', short: 'Codex' },
  antigravity: { label: 'Antigravity', short: 'Antigravity' },
} as const;

export type AgentProvider = keyof typeof agentProviders;
export type AgentFilter = 'all' | AgentProvider;

const conversationUuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function isAgentProvider(value: unknown): value is AgentProvider {
  return typeof value === 'string' && Object.hasOwn(agentProviders, value);
}

export function parseAgentFilter(value: unknown): AgentFilter {
  return isAgentProvider(value) ? value : 'all';
}

export function agentLabel(provider: AgentProvider = 'codex') {
  return agentProviders[provider]?.label ?? 'Codex';
}

export function agentConversationHref(id: string, provider: AgentProvider = 'codex') {
  return provider === 'antigravity' ? 'antigravity://conversations/' + id : 'codex://threads/' + id;
}

export function agentConversationLinkLabel(provider: AgentProvider = 'codex') {
  return provider === 'antigravity' ? 'Open in Antigravity ↗' : 'Open conversation in Codex ↗';
}

export function parseAgentConversationId(value: unknown) {
  if (typeof value !== 'string') return null;
  const match = /^(?:(?:codex:\/\/threads|antigravity:\/\/conversations?|conversation:\/\/)\/?)?([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/?$/i.exec(value.trim());
  return match ? match[1].toLowerCase() : null;
}

export function validConversationId(value: unknown) {
  return typeof value === 'string' && conversationUuid.test(value) ? value.toLowerCase() : null;
}

export function safeThreadTitle(value: string, length = 86) {
  return value.split(/\r?\n/, 1)[0]
    .replace(/https?:\/\/\S+/gi, '[link]')
    .replace(/(?:sk-|AIza)[A-Za-z0-9_-]{12,}|[A-Za-z0-9_-]{30,}/g, '[redacted]')
    .replace(/[\x00-\x08\x0b-\x1f]/g, '')
    .trim().slice(0, length);
}
