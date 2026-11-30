import { createHash } from 'node:crypto';
import { Client } from 'ssh2';
import type { ExperimentSshConfig } from './experiment-console-config.ts';
import { revealExperimentPassword } from './experiment-credentials.ts';

type PasswordServer = Extract<ExperimentSshConfig, { auth: 'password' }>;

export async function passwordSshBuffer(
  server: PasswordServer,
  command: string,
  input: string | Buffer,
  options?: { timeoutMs?: number; maxBytes?: number },
): Promise<Buffer> {
  const password = await revealExperimentPassword(server.credential);
  const timeoutMs = options?.timeoutMs ?? 120_000;
  const maxBytes = options?.maxBytes ?? 128 * 1024 * 1024;
  return new Promise<Buffer>((resolve, reject) => {
    const client = new Client();
    let settled = false;
    let mismatched = false;
    let connected = false;
    const timeout = setTimeout(() => finish('The experiment server did not respond in time.'), timeoutMs);

    function finish(error?: string, output?: Buffer) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.end();
      if (error) reject(new Error(error));
      else resolve(output ?? Buffer.alloc(0));
    }

    client.on('error', (error) => {
      const reason = mismatched ? 'The SSH host key does not match the saved fingerprint.'
        : error.level === 'client-authentication' ? 'The SSH password was rejected.'
        : 'The configured experiment server could not be reached over SSH.';
      finish(reason);
    });
    client.on('close', () => finish(connected ? 'The SSH connection closed before the worker replied.' : 'The SSH connection could not be established.'));
    client.on('ready', () => {
      connected = true;
      client.exec(command, (error, channel) => {
        if (error) { finish('The SSH server did not start the experiment command.'); return; }
        const response: Buffer[] = [];
        const errChunks: Buffer[] = [];
        let size = 0;
        let code: number | undefined;
        channel.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) finish('The experiment worker returned too much data.');
          else if (!settled) response.push(chunk);
        });
        channel.stderr.on('data', (chunk: Buffer) => {
          if (errChunks.length < 16) errChunks.push(chunk);
        });
        channel.on('exit', (status: number) => { code = status; });
        channel.on('error', () => finish('The SSH worker stopped before sending a response.'));
        channel.on('close', () => {
          if (code !== 0) {
            const detail = Buffer.concat(errChunks).toString('utf8').trim().slice(0, 200);
            finish(detail || 'The SSH sync command failed.');
          } else {
            finish(undefined, Buffer.concat(response));
          }
        });
        channel.end(input);
      });
    });
    try {
      client.connect({
        host: server.host, port: server.port, username: server.username, password, readyTimeout: 12_000,
        keepaliveInterval: 10_000, keepaliveCountMax: 3, algorithms: { serverHostKey: ['ssh-ed25519'] },
        hostVerifier(key: Buffer) {
          mismatched = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '') !== server.fingerprint;
          return !mismatched;
        },
      });
    } catch { finish('The SSH settings could not be used.'); }
  });
}

export async function passwordSsh(server: PasswordServer, command: string, input: string) {
  const password = await revealExperimentPassword(server.credential);
  return new Promise<string>((resolve, reject) => {
    const client = new Client();
    let settled = false;
    let mismatched = false;
    let connected = false;
    const timeout = setTimeout(() => finish('The experiment server did not respond in time.'), 60_000);

    function finish(error?: string, output = '') {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.end();
      if (error) reject(new Error(error));
      else resolve(output);
    }

    client.on('error', (error) => {
      const reason = mismatched ? 'The SSH host key does not match the saved fingerprint.'
        : error.level === 'client-authentication' ? 'The SSH password was rejected.'
        : 'The configured experiment server could not be reached over SSH.';
      finish(reason);
    });
    client.on('close', () => finish(connected ? 'The SSH connection closed before the worker replied.' : 'The SSH connection could not be established.'));
    client.on('ready', () => {
      connected = true;
      client.exec(command, (error, channel) => {
        if (error) { finish('The SSH server did not start the experiment command.'); return; }
        const response: Buffer[] = [];
        let size = 0;
        let code: number | undefined;
        channel.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 5 * 1024 * 1024) finish('The experiment worker returned too much data.');
          else if (!settled) response.push(chunk);
        });
        channel.stderr.resume();
        channel.on('exit', (status: number) => { code = status; });
        channel.on('error', () => finish('The SSH worker stopped before sending a response.'));
        channel.on('close', () => {
          if (code !== 0) finish('The SSH experiment command failed. Check Python and the worker paths.');
          else finish(undefined, Buffer.concat(response).toString('utf8'));
        });
        channel.end(input);
      });
    });
    try {
      client.connect({
        host: server.host, port: server.port, username: server.username, password, readyTimeout: 10_000,
        keepaliveInterval: 10_000, keepaliveCountMax: 2, algorithms: { serverHostKey: ['ssh-ed25519'] },
        hostVerifier(key: Buffer) {
          mismatched = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '') !== server.fingerprint;
          return !mismatched;
        },
      });
    } catch { finish('The SSH settings could not be used.'); }
  });
}
