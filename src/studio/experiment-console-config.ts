import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { contentDirectory } from '../db/content.ts';
import type { ExperimentDevice } from '../data/experiment-console.ts';
import { registeredExperimentServers } from './experiment-dispatch-store.ts';

type Server = { id: string; label: string; device: ExperimentDevice };
export type ExperimentServerConfig = Server & (
  { type: 'legacy'; directory: string; python: string }
  | { type: 'ssh'; host: string; worker: string | null; config: string | null; registered: boolean } & (
    { auth: 'key'; username?: string; port?: number; identity?: string }
    | { auth: 'password'; username: string; port: number; fingerprint: string; credential: string }
  )
);
export type ExperimentSshConfig = Extract<ExperimentServerConfig, { type: 'ssh' }>;
export class ExperimentConsoleError extends Error {}

export const experimentServerId = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const credentialId = /^[a-f0-9]{32}$/;
const sshHostname = /^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,251}[a-zA-Z0-9])?$/;
const sshUsername = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
const identityName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const remotePath = (value: unknown) => typeof value === 'string' && value.startsWith('/') && value.length <= 1024 && !/[\x00-\x1f]/.test(value);
const sshDirectory = join(homedir(), '.ssh');

export function localExperimentIdentities() {
  try {
    const files = new Set(readdirSync(sshDirectory, { withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => name));
    return [...files].filter((name) => identityName.test(name) && !name.endsWith('.pub') && files.has(name + '.pub')).sort();
  } catch { return []; }
}

export function experimentIdentityPath(name: string) {
  return localExperimentIdentities().includes(name) ? join(sshDirectory, name) : null;
}

function legacy(id: string, label: string, directory: unknown, python: unknown): ExperimentServerConfig | null {
  return typeof directory === 'string' && isAbsolute(directory)
    && typeof python === 'string' && !!python
    && existsSync(join(directory, 'server.py')) && existsSync(join(directory, 'archive_store.py'))
    ? { id, label, device: 'gpu', type: 'legacy', directory, python }
    : null;
}

export function configuredServer(raw: unknown, registered = false): ExperimentServerConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, label, type, device, directory, python, host, worker, config, auth, username, port, fingerprint, credential, identity } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !experimentServerId.test(id)) return null;
  const name = typeof label === 'string' && label.trim() ? label.trim().slice(0, 80) : id;
  if (type === 'legacy') return registered ? null : legacy(id, name, directory, python ?? 'python');
  if (type !== 'ssh' || (device !== 'cpu' && device !== 'gpu') || typeof host !== 'string' || !host) return null;
  if (port != null && typeof port !== 'number' && (typeof port !== 'string' || !/^\d*$/.test(port))) return null;
  const parsedPort = port == null || port === '' ? undefined : Number(port);
  if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) return null;
  const user = typeof username === 'string' && username ? username : undefined;
  if (user && !sshUsername.test(user)) return null;
  const deploy = worker || config;
  if (deploy && (!remotePath(worker) || !remotePath(config))) return null;
  const base = { id, label: name, type, device, host, worker: deploy ? worker as string : null, config: deploy ? config as string : null, registered } as const;
  if (auth === 'password') {
    if (!registered || !user || (!isIP(host) && !sshHostname.test(host))
      || typeof fingerprint !== 'string' || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)
      || typeof credential !== 'string' || !credentialId.test(credential)) return null;
    return { ...base, auth, username: user, port: parsedPort ?? 22, fingerprint, credential };
  }
  const [aliasUser, aliasHost, extra] = host.split('@');
  if (extra !== undefined || (aliasHost !== undefined && (user || !sshUsername.test(aliasUser)))
    || (!isIP(aliasHost ?? host) && !sshHostname.test(aliasHost ?? host))) return null;
  if (identity != null && identity !== '' && (typeof identity !== 'string' || !identityName.test(identity) || identity.endsWith('.pub'))) return null;
  return { ...base, auth: 'key', username: user, port: parsedPort, identity: typeof identity === 'string' && identity ? identity : undefined };
}

export function experimentConsoleConfigs(): ExperimentServerConfig[] {
  let local: { directory?: unknown; python?: unknown; servers?: unknown } = {};
  try {
    const value = JSON.parse(readFileSync(join(contentDirectory(), 'experiment-console.json'), 'utf8'));
    if (value && typeof value === 'object') local = value;
  } catch { /* The original console can also be configured through the environment. */ }
  const old = legacy('gpu', 'GPU server', process.env.WNC_EXPERIMENT_CONSOLE_DIR || local.directory,
    process.env.WNC_EXPERIMENT_PYTHON || local.python || 'python');
  const configured = Array.isArray(local.servers) ? local.servers.flatMap((item) => configuredServer(item) ?? []) : [];
  const servers = new Map<string, ExperimentServerConfig>();
  if (old) servers.set(old.id, old);
  for (const server of configured) servers.set(server.id, server);
  for (const raw of registeredExperimentServers()) {
    const server = configuredServer(raw, true);
    if (server && !servers.has(server.id)) servers.set(server.id, server);
  }
  return [...servers.values()];
}
