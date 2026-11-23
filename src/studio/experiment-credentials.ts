import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { credentialId } from './experiment-console-config.ts';

export const experimentPasswordSupported = process.platform === 'win32';

function location(reference: string) {
  if (!experimentPasswordSupported || !credentialId.test(reference)) throw new Error('Windows password storage is unavailable.');
  return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'WhiteNightCity', 'ExperimentCredentials', reference + '.dpapi');
}

const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$payload = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$bytes = [Convert]::FromBase64String($payload.data)
$entropy = [Text.Encoding]::UTF8.GetBytes('WhiteNightCity/ExperimentConsole/' + $payload.reference)
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
try {
  $result = if ($payload.operation -eq 'protect') {
    [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, $scope)
  } else {
    [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, $scope)
  }
  [Console]::Write([Convert]::ToBase64String($result))
} finally {
  [Array]::Clear($bytes, 0, $bytes.Length)
  if ($result) { [Array]::Clear($result, 0, $result.Length) }
}`;

function dpapi(operation: 'protect' | 'unprotect', reference: string, data: string) {
  return new Promise<string>((resolve, reject) => {
    const executable = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 15_000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => {
        const value = stdout.trim();
        if (error || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) reject(new Error('The Windows account could not access the saved password.'));
        else resolve(value);
      });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify({ operation, reference, data }));
  });
}

export function hasExperimentPassword(reference: string) {
  return experimentPasswordSupported && credentialId.test(reference) && existsSync(location(reference));
}

export async function saveExperimentPassword(reference: string, password: string) {
  const path = location(reference);
  const encrypted = await dpapi('protect', reference, Buffer.from(password, 'utf8').toString('base64'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, encrypted, { flag: 'wx', mode: 0o600 });
}

export async function revealExperimentPassword(reference: string) {
  if (!hasExperimentPassword(reference)) throw new Error('This server has no password saved on this computer.');
  const encrypted = readFileSync(location(reference), 'utf8');
  const plain = Buffer.from(await dpapi('unprotect', reference, encrypted), 'base64');
  try { return plain.toString('utf8'); }
  finally { plain.fill(0); }
}

export function removeExperimentPassword(reference: string) {
  try { if (hasExperimentPassword(reference)) unlinkSync(location(reference)); }
  catch { /* An unused encrypted entry does not affect the active server. */ }
}
