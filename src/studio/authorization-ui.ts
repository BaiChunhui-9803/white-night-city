import '../styles/authorization.css';
import {
  attendanceAuthChangeKey, type AttendanceAuthState, type AttendanceAuthSummary, type AttendanceCaptchaChallenge,
} from '../data/authorization';
import { element } from '../scripts/render-record';

const endpoint = '/studio/authorization.json';
const stampFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai',
});

const stateLabels: Record<AttendanceAuthState, string> = {
  valid: 'Valid',
  expiring: 'Expiring soon',
  expired: 'Expired',
  invalid: 'Invalid token',
  missing: 'Not configured',
};

function formatTime(at: number | null, fallback = '—') {
  if (!at || !Number.isFinite(at)) return fallback;
  return stampFormat.format(at) + ' CST';
}

function formatDuration(ms: number) {
  const abs = Math.abs(ms);
  const totalMinutes = Math.floor(abs / 60_000);
  if (totalMinutes < 1) return '<1m';
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

function notifyAuthChanged() {
  try { localStorage.setItem(attendanceAuthChangeKey, String(Date.now())); } catch { /* Ignore storage quota errors. */ }
}

async function postAction<T>(payload: Record<string, unknown>, signal: AbortSignal): Promise<T> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = new Error(typeof data.error === 'string' ? data.error : 'Authorization request failed.') as Error & { attendance?: AttendanceAuthSummary };
    if (data.attendance) error.attendance = data.attendance as AttendanceAuthSummary;
    throw error;
  }
  return data as T;
}

export function mountAuthorization(target: HTMLElement) {
  const lifetime = new AbortController();
  const consoleRoot = element('section', 'auth-console');
  const card = element('article', 'auth-card');
  consoleRoot.append(card);
  target.append(consoleRoot);

  const header = element('header', 'auth-header');
  const heading = element('div', 'auth-heading');
  const titleRow = element('div', 'auth-title-row');
  const title = element('h3', '', 'Attendance · IOL Lab');
  const badge = element('span', 'auth-badge', 'Loading…');
  titleRow.append(title, badge);
  const siteLink = element('a', 'auth-site-link', 'https://iollab.maisblog.cn/ ↗');
  siteLink.href = 'https://iollab.maisblog.cn/';
  siteLink.target = '_blank';
  siteLink.rel = 'noopener noreferrer';
  heading.append(titleRow, siteLink);

  const actions = element('div', 'auth-actions');
  const testButton = element('button', 'auth-button', 'Test connection');
  testButton.type = 'button';
  const reloadButton = element('button', 'auth-button', 'Reload status');
  reloadButton.type = 'button';
  const dispatchLink = element('a', 'auth-button', 'Open Dispatch ↗');
  dispatchLink.href = '/#dispatch';
  actions.append(testButton, reloadButton, dispatchLink);
  header.append(heading, actions);

  const message = element('p', 'auth-message', 'Loading attendance authorization status…');
  message.setAttribute('role', 'status');

  const stats = element('dl', 'auth-stats');
  const errorNote = element('p', 'auth-error-note');
  errorNote.hidden = true;

  const grid = element('div', 'auth-grid');

  // Left: Interactive login with human-verified captcha
  const loginSection = element('section', 'auth-section');
  loginSection.append(
    element('h4', '', 'Sign in with captcha'),
    element('p', 'auth-note', 'Refresh the token using your saved encrypted account (or enter credentials below). Read and type the captcha image yourself — no automatic captcha solving is used.'),
  );
  const loginForm = element('form', 'auth-form');

  const captchaRow = element('div', 'auth-captcha-row');
  const captchaBox = element('button', 'auth-captcha-box');
  captchaBox.type = 'button';
  captchaBox.title = 'Click to refresh captcha image';
  captchaBox.setAttribute('aria-label', 'Refresh captcha image');
  const captchaPlaceholder = element('span', 'auth-captcha-placeholder', 'Loading captcha…');
  captchaBox.append(captchaPlaceholder);
  const refreshCaptchaBtn = element('button', 'auth-button', 'Refresh captcha');
  refreshCaptchaBtn.type = 'button';
  captchaRow.append(captchaBox, refreshCaptchaBtn);

  const captchaField = element('div', 'auth-field');
  const captchaLabel = element('label', '', 'Captcha code (人工输入验证码)');
  captchaLabel.htmlFor = 'auth-attendance-captcha';
  const captchaInput = element('input', '');
  captchaInput.id = 'auth-attendance-captcha';
  captchaInput.type = 'text';
  captchaInput.autocomplete = 'off';
  captchaInput.placeholder = 'Enter characters shown in the image';
  captchaInput.required = true;
  captchaField.append(captchaLabel, captchaInput);

  const inlineAccount = element('details', 'auth-inline-account');
  inlineAccount.append(element('summary', 'auth-note', 'Use temporary username/password override for this login'));
  const overrideWrap = element('div', 'auth-form');
  overrideWrap.style.marginTop = '8px';
  const overrideUserField = element('div', 'auth-field');
  const overrideUserLabel = element('label', '', 'Username override (optional)');
  overrideUserLabel.htmlFor = 'auth-override-user';
  const overrideUserInput = element('input', '');
  overrideUserInput.id = 'auth-override-user';
  overrideUserInput.type = 'text';
  overrideUserInput.autocomplete = 'username';
  overrideUserInput.placeholder = 'Leave empty to use saved encrypted account';
  overrideUserField.append(overrideUserLabel, overrideUserInput);

  const overridePassField = element('div', 'auth-field');
  const overridePassLabel = element('label', '', 'Password override (optional)');
  overridePassLabel.htmlFor = 'auth-override-pass';
  const overridePassInput = element('input', '');
  overridePassInput.id = 'auth-override-pass';
  overridePassInput.type = 'password';
  overridePassInput.autocomplete = 'current-password';
  overridePassInput.placeholder = 'Leave empty to use saved encrypted password';
  overridePassField.append(overridePassLabel, overridePassInput);

  const saveOverrideCheck = element('input', '');
  saveOverrideCheck.type = 'checkbox';
  saveOverrideCheck.checked = true;
  const saveOverrideLabel = element('label', 'auth-check');
  saveOverrideLabel.append(saveOverrideCheck, 'Save these credentials encrypted on success');
  overrideWrap.append(overrideUserField, overridePassField, saveOverrideLabel);
  inlineAccount.append(overrideWrap);

  const loginButtons = element('div', 'auth-buttons');
  const signInBtn = element('button', 'auth-button auth-button-primary', 'Sign in & update token');
  signInBtn.type = 'submit';
  loginButtons.append(signInBtn);

  loginForm.append(captchaRow, captchaField, inlineAccount, loginButtons);
  loginSection.append(loginForm);

  // Right: Encrypted account storage
  const accountSection = element('section', 'auth-section');
  const accountStateNote = element('p', 'auth-note', 'Checking saved account…');
  accountSection.append(element('h4', '', 'Encrypted account credentials'), accountStateNote);
  const accountForm = element('form', 'auth-form');

  const userField = element('div', 'auth-field');
  const userLabel = element('label', '', 'Username (学号 / 工号)');
  userLabel.htmlFor = 'auth-account-user';
  const userInput = element('input', '');
  userInput.id = 'auth-account-user';
  userInput.type = 'text';
  userInput.autocomplete = 'username';
  userInput.placeholder = 'Student or staff ID for iollab.maisblog.cn';
  userInput.required = true;
  userField.append(userLabel, userInput);

  const passField = element('div', 'auth-field');
  const passLabel = element('label', '', 'Password');
  passLabel.htmlFor = 'auth-account-pass';
  const passInput = element('input', '');
  passInput.id = 'auth-account-pass';
  passInput.type = 'password';
  passInput.autocomplete = 'current-password';
  passInput.placeholder = 'Encrypted with AES-256-GCM in local SQLite';
  passInput.required = true;
  passField.append(passLabel, passInput);

  const accountButtons = element('div', 'auth-buttons');
  const saveAccountBtn = element('button', 'auth-button', 'Save encrypted');
  saveAccountBtn.type = 'submit';
  const clearAccountBtn = element('button', 'auth-button auth-button-danger', 'Clear saved account');
  clearAccountBtn.type = 'button';
  accountButtons.append(saveAccountBtn, clearAccountBtn);

  accountForm.append(userField, passField, accountButtons);
  accountSection.append(accountForm);

  grid.append(loginSection, accountSection);

  // Manual fallback
  const manualDetails = element('details', 'auth-manual');
  manualDetails.append(element('summary', '', 'Manual token / request headers fallback'));
  const manualBody = element('form', 'auth-manual-body');
  manualBody.append(element('p', 'auth-note', 'If you already signed in on iollab.maisblog.cn in another tab, paste X-Token (and X-Secret) or raw request headers below to store them encrypted.'));

  const tokenField = element('div', 'auth-field');
  const tokenLabel = element('label', '', 'X-Token (JWT)');
  tokenLabel.htmlFor = 'auth-manual-token';
  const tokenInput = element('input', '');
  tokenInput.id = 'auth-manual-token';
  tokenInput.type = 'password';
  tokenInput.autocomplete = 'off';
  tokenInput.placeholder = 'eyJ...';
  tokenField.append(tokenLabel, tokenInput);

  const secretField = element('div', 'auth-field');
  const secretLabel = element('label', '', 'X-Secret (optional if already stored)');
  secretLabel.htmlFor = 'auth-manual-secret';
  const secretInput = element('input', '');
  secretInput.id = 'auth-manual-secret';
  secretInput.type = 'password';
  secretInput.autocomplete = 'off';
  secretInput.placeholder = 'Leave empty to reuse existing X-Secret';
  secretField.append(secretLabel, secretInput);

  const rawField = element('div', 'auth-field');
  const rawLabel = element('label', '', 'Or paste raw headers / curl snippet containing X-Token and X-Secret');
  rawLabel.htmlFor = 'auth-manual-raw';
  const rawInput = element('textarea', '');
  rawInput.id = 'auth-manual-raw';
  rawInput.placeholder = 'X-Token: eyJ...\nX-Secret: ...';
  rawField.append(rawLabel, rawInput);

  const manualButtons = element('div', 'auth-buttons');
  const saveTokenBtn = element('button', 'auth-button', 'Save token');
  saveTokenBtn.type = 'submit';
  const clearTokenBtn = element('button', 'auth-button auth-button-danger', 'Clear stored token');
  clearTokenBtn.type = 'button';
  manualButtons.append(saveTokenBtn, clearTokenBtn);

  manualBody.append(tokenField, secretField, rawField, manualButtons);
  manualDetails.append(manualBody);

  card.append(header, message, stats, errorNote, grid, manualDetails);

  let summary: AttendanceAuthSummary | null = null;
  let challenge: AttendanceCaptchaChallenge | null = null;
  let busy = false;

  function setMessage(text: string, mode: 'neutral' | 'ok' | 'error' = 'neutral') {
    message.textContent = text;
    message.dataset.error = String(mode === 'error');
    message.dataset.ok = String(mode === 'ok');
  }

  function setBusy(next: boolean) {
    busy = next;
    for (const button of [testButton, reloadButton, refreshCaptchaBtn, captchaBox, signInBtn, saveAccountBtn, clearAccountBtn, saveTokenBtn, clearTokenBtn]) {
      button.disabled = next;
    }
    if (!next && summary) {
      clearAccountBtn.disabled = !summary.account.saved;
      clearTokenBtn.disabled = summary.source !== 'database' || !summary.token.hasToken;
    }
  }

  function addStat(label: string, value: string, sub?: string) {
    const item = element('div', '');
    const dd = element('dd', '', value);
    if (sub) dd.append(element('small', '', sub));
    item.append(element('dt', '', label), dd);
    stats.append(item);
  }

  function renderSummary() {
    if (!summary) return;
    badge.dataset.state = summary.status;
    badge.textContent = stateLabels[summary.status];
    siteLink.href = summary.siteUrl;
    siteLink.textContent = summary.siteUrl + ' ↗';

    stats.replaceChildren();
    let statusDetail = 'No attendance token stored';
    if (summary.status === 'valid' && summary.token.remainingMs !== null) {
      statusDetail = formatDuration(summary.token.remainingMs) + ' remaining';
    } else if (summary.status === 'expiring' && summary.token.remainingMs !== null) {
      statusDetail = 'Expires in ' + formatDuration(summary.token.remainingMs);
    } else if (summary.status === 'expired' && summary.token.remainingMs !== null) {
      statusDetail = 'Expired ' + formatDuration(summary.token.remainingMs) + ' ago';
    } else if (summary.status === 'invalid') {
      statusDetail = 'JWT payload could not be decoded';
    }
    addStat('Token status', stateLabels[summary.status], statusDetail);
    addStat('Token expires', formatTime(summary.token.expiresAt, 'Unknown'),
      summary.token.dingtalkId ? 'DingTalk ID ' + summary.token.dingtalkId : undefined);
    addStat('Last token update', formatTime(summary.token.updatedAt, summary.source === 'env' ? 'From .env file' : 'Not updated yet'),
      summary.source === 'database' ? 'Source: Encrypted local DB' : summary.source === 'env' ? 'Source: .env fallback' : 'Source: None');
    addStat('Last verified', formatTime(summary.token.lastVerifiedAt, 'Not verified yet'));

    if (summary.token.lastError) {
      errorNote.hidden = false;
      errorNote.textContent = 'Last service error: ' + summary.token.lastError;
    } else {
      errorNote.hidden = true;
      errorNote.textContent = '';
    }

    if (summary.account.saved) {
      accountStateNote.textContent = `Saved account: ${summary.account.maskedUsername ?? 'configured'} (AES-256-GCM encrypted in local SQLite · updated ${formatTime(summary.account.updatedAt)}).`;
    } else {
      accountStateNote.textContent = 'No account saved yet. Save your username and password encrypted locally to sign in quickly whenever the token expires.';
    }
    clearAccountBtn.disabled = busy || !summary.account.saved;
    clearTokenBtn.disabled = busy || summary.source !== 'database' || !summary.token.hasToken;
  }

  async function loadStatus() {
    if (lifetime.signal.aborted) return;
    try {
      const response = await fetch(endpoint, { signal: lifetime.signal });
      const data = await response.json() as { attendance?: AttendanceAuthSummary; error?: string };
      if (lifetime.signal.aborted) return;
      if (!response.ok || !data.attendance) throw new Error(data.error || 'Authorization status could not be loaded.');
      summary = data.attendance;
      renderSummary();
      if (summary.status === 'expired' || summary.status === 'missing') {
        setMessage('Attendance token needs renewal. Enter the captcha below to sign in and refresh it.', 'neutral');
      } else {
        setMessage('Credentials are stored encrypted in local-content/auth.sqlite and never leave this machine except when calling the attendance service.', 'neutral');
      }
    } catch (error) {
      if (!lifetime.signal.aborted) setMessage(error instanceof Error ? error.message : 'Authorization status could not be loaded.', 'error');
    }
  }

  async function loadCaptcha(quiet = false) {
    if (lifetime.signal.aborted) return;
    captchaBox.replaceChildren(element('span', 'auth-captcha-placeholder', 'Loading…'));
    challenge = null;
    try {
      const result = await postAction<{ challenge: AttendanceCaptchaChallenge }>({ action: 'attendance-captcha' }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      challenge = result.challenge;
      const img = element('img', '');
      img.src = challenge.imageDataUrl;
      img.alt = 'Attendance login captcha';
      captchaBox.replaceChildren(img);
      if (!quiet) setMessage('Captcha refreshed. Enter the characters shown and click Sign in.', 'neutral');
    } catch (error) {
      if (lifetime.signal.aborted) return;
      captchaBox.replaceChildren(element('span', 'auth-captcha-placeholder', 'Click to retry'));
      if (!quiet) setMessage(error instanceof Error ? error.message : 'Could not load captcha image.', 'error');
    }
  }

  reloadButton.addEventListener('click', () => { void loadStatus(); });
  captchaBox.addEventListener('click', () => { if (!busy) void loadCaptcha(); });
  refreshCaptchaBtn.addEventListener('click', () => { if (!busy) void loadCaptcha(); });

  testButton.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    setMessage('Testing attendance connection…');
    try {
      const result = await postAction<{ attendance: AttendanceAuthSummary }>({ action: 'attendance-verify' }, lifetime.signal);
      summary = result.attendance;
      renderSummary();
      notifyAuthChanged();
      setMessage('Connection succeeded. Attendance token is valid and active.', 'ok');
    } catch (error) {
      const typed = error as Error & { attendance?: AttendanceAuthSummary };
      if (typed.attendance) { summary = typed.attendance; renderSummary(); }
      setMessage(typed.message || 'Connection test failed.', 'error');
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  });

  accountForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage('Encrypting and saving account credentials…');
    try {
      const result = await postAction<{ attendance: AttendanceAuthSummary }>({
        action: 'attendance-save-account',
        username: userInput.value,
        password: passInput.value,
      }, lifetime.signal);
      summary = result.attendance;
      userInput.value = '';
      passInput.value = '';
      renderSummary();
      setMessage('Account credentials encrypted and saved locally.', 'ok');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save account credentials.', 'error');
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  });

  clearAccountBtn.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    setMessage('Clearing saved account credentials…');
    try {
      const result = await postAction<{ attendance: AttendanceAuthSummary }>({ action: 'attendance-clear-account' }, lifetime.signal);
      summary = result.attendance;
      renderSummary();
      setMessage('Saved account credentials removed.', 'ok');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not clear saved account.', 'error');
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  });

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!challenge) {
      setMessage('Load a captcha image first.', 'error');
      void loadCaptcha();
      return;
    }
    setBusy(true);
    setMessage('Signing in to attendance service…');
    try {
      const result = await postAction<{ attendance: AttendanceAuthSummary }>({
        action: 'attendance-login',
        challengeId: challenge.challengeId,
        captcha: captchaInput.value,
        username: overrideUserInput.value || undefined,
        password: overridePassInput.value || undefined,
        saveAccount: saveOverrideCheck.checked,
      }, lifetime.signal);
      summary = result.attendance;
      captchaInput.value = '';
      overridePassInput.value = '';
      renderSummary();
      notifyAuthChanged();
      setMessage('Signed in and updated attendance token. Dispatch attendance will now use the new token.', 'ok');
      void loadCaptcha(true);
    } catch (error) {
      const typed = error as Error & { attendance?: AttendanceAuthSummary };
      if (typed.attendance) { summary = typed.attendance; renderSummary(); }
      captchaInput.value = '';
      setMessage(typed.message || 'Sign-in failed.', 'error');
      void loadCaptcha(true);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  });

  manualBody.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage('Validating and encrypting attendance token…');
    try {
      const result = await postAction<{ attendance: AttendanceAuthSummary }>({
        action: 'attendance-save-token',
        token: tokenInput.value,
        secret: secretInput.value,
        rawHeaders: rawInput.value,
      }, lifetime.signal);
      summary = result.attendance;
      tokenInput.value = '';
      secretInput.value = '';
      rawInput.value = '';
      renderSummary();
      notifyAuthChanged();
      setMessage('Attendance token encrypted and saved locally.', 'ok');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save attendance token.', 'error');
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  });

  clearTokenBtn.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    setMessage('Clearing stored attendance token…');
    try {
      const result = await postAction<{ attendance: AttendanceAuthSummary }>({ action: 'attendance-clear-token' }, lifetime.signal);
      summary = result.attendance;
      renderSummary();
      notifyAuthChanged();
      setMessage('Stored database token removed.', 'ok');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not clear stored token.', 'error');
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  });

  void loadStatus();
  void loadCaptcha(true);
  return () => { lifetime.abort(); };
}
