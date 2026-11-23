import { randomUUID } from 'node:crypto';
import { configuredServer, experimentConsoleConfigs, ExperimentConsoleError, experimentIdentityPath, experimentServerId, type ExperimentSshConfig } from './experiment-console-config.ts';
import { experimentPasswordSupported, hasExperimentPassword, removeExperimentPassword, revealExperimentPassword, saveExperimentPassword } from './experiment-credentials.ts';
import { experimentServerSetting, saveExperimentServerSetting } from './experiment-dispatch-store.ts';

const orderKey = 'dispatch-order';

export async function saveRegisteredServer(data: Record<string, unknown>) {
  const id = data.id;
  if (typeof id !== 'string' || !experimentServerId.test(id)) throw new ExperimentConsoleError('Use a lowercase server ID with letters, numbers and hyphens.');
  const key = 'server:' + id;
  const previous = experimentServerSetting<ExperimentSshConfig>(key);
  const existing = experimentConsoleConfigs().find((server) => server.id === id);
  if (data.edit === true ? !previous || !existing || existing.type !== 'ssh' || !existing.registered : !!existing || !!previous) {
    throw new ExperimentConsoleError('Choose a unique server ID or edit a server registered in this console.');
  }
  if (data.auth !== 'key' && data.auth !== 'password') throw new ExperimentConsoleError('Choose an SSH authentication method.');
  const password = data.auth === 'password' && typeof data.password === 'string' ? data.password : '';
  if (password.length > 512 || password.includes('\0')) throw new ExperimentConsoleError('Use a valid SSH password of up to 512 characters.');
  if (data.auth === 'password' && !experimentPasswordSupported) throw new ExperimentConsoleError('Password storage requires the local Windows preview.');
  const previousRef = previous?.auth === 'password' ? previous.credential : '';
  const newRef = password ? randomUUID().replaceAll('-', '') : '';
  const next = configuredServer({
    id, type: 'ssh', label: data.label, device: data.device, auth: data.auth, host: data.host, port: data.port,
    identity: data.identity,
    username: data.username, fingerprint: data.fingerprint, worker: data.worker, config: data.config, credential: newRef || previousRef,
  }, true);
  if (!next || next.type !== 'ssh') {
    throw new ExperimentConsoleError('Check the SSH address, account, port and host fingerprint. Worker and configuration paths must both be absolute, or both empty.');
  }
  if (next.auth === 'key' && next.identity && !experimentIdentityPath(next.identity)) {
    throw new ExperimentConsoleError('Choose a private key with a matching public key in your local .ssh directory.');
  }
  if (next.auth === 'password' && !password && (previous?.auth !== 'password' || !hasExperimentPassword(previousRef)
    || next.host !== previous.host || next.port !== previous.port || next.username !== previous.username || next.fingerprint !== previous.fingerprint)) {
    throw new ExperimentConsoleError('Enter the SSH password for this server and host fingerprint.');
  }
  try {
    if (newRef) await saveExperimentPassword(newRef, password);
    if (!saveExperimentServerSetting(key, next, previous ?? null)) throw new ExperimentConsoleError('The server settings changed. Reload and try again.');
  } catch (error) {
    if (newRef) removeExperimentPassword(newRef);
    if (error instanceof ExperimentConsoleError) throw error;
    throw new ExperimentConsoleError('The server and its protected password could not be stored.');
  }
  if (previousRef && (newRef || next.auth === 'key')) removeExperimentPassword(previousRef);
  return { id };
}

export async function registeredServerPassword(id: string) {
  const server = experimentConsoleConfigs().find((entry) => entry.id === id);
  if (server?.type !== 'ssh' || !server.registered || server.auth !== 'password') throw new ExperimentConsoleError('This server uses SSH keys.');
  try { return { password: await revealExperimentPassword(server.credential) }; }
  catch { throw new ExperimentConsoleError('The saved password is unavailable to this Windows account.'); }
}

export function configuredDispatchOrder() {
  const saved = experimentServerSetting<string[]>(orderKey);
  if (!Array.isArray(saved)) return null;
  const eligible = new Set(experimentConsoleConfigs().filter((server) => server.type === 'legacy' || server.worker).map(({ id }) => id));
  return saved.filter((id) => eligible.has(id));
}

export function setDispatchOrder(value: unknown) {
  const eligible = new Set(experimentConsoleConfigs().filter((server) => server.type === 'legacy' || server.worker).map(({ id }) => id));
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string' && eligible.has(id)) || new Set(value).size !== value.length) {
    throw new ExperimentConsoleError('Choose distinct servers that have an experiment worker.');
  }
  saveExperimentServerSetting(orderKey, value);
  return { order: value };
}
