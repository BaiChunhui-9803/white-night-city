import type { ExperimentServer } from '../data/experiment-console';
import { element } from '../scripts/render-record';
import { serverPreferencePicker } from './experiment-console-editor';

export function experimentServerControls(signal: AbortSignal, save: (data: object) => Promise<boolean | undefined>,
  password: (server: string) => Promise<string>, saveOrder: (preference: string[]) => Promise<boolean | undefined>) {
  const settings = element('dialog', 'experiment-project-dialog experiment-server-dialog');
  settings.setAttribute('aria-labelledby', 'experiment-server-settings');
  settings.innerHTML = `<form>
    <h3 id="experiment-server-settings">Add server</h3>
    <div class="experiment-project-fields">
      <label>Name<input name="label" maxlength="80" required /></label>
      <label>Server ID<input name="id" maxlength="40" pattern="[a-z0-9][a-z0-9\\-]{0,39}" placeholder="cpu-research" required /></label>
      <label>Hardware<select name="device"><option value="cpu">CPU</option><option value="gpu">GPU</option></select></label>
      <label>Authentication<select name="auth"><option value="key">OpenSSH key</option><option value="password">Password</option></select></label>
    </div>
    <label>SSH address or alias<input name="host" maxlength="253" required /></label>
    <div class="experiment-project-fields">
      <label>SSH user<input name="username" maxlength="64" /></label>
      <label>SSH port<input name="port" type="number" min="1" max="65535" placeholder="22" /></label>
    </div>
    <label data-auth-key>SSH identity<select name="identity"></select></label>
    <fieldset class="experiment-group-fields" data-auth-password hidden disabled>
      <label>ED25519 host fingerprint<input name="fingerprint" placeholder="SHA256:…" maxlength="50" required /></label>
      <label>SSH password<input name="password" type="password" autocomplete="new-password" maxlength="512" /></label>
      <p class="experiment-note">Verify the fingerprint in the server console. Windows protects the saved password for this account.</p>
    </fieldset>
    <details><summary>Worker for dispatch</summary>
      <div class="experiment-group-fields">
        <label>Worker script path<input name="worker" maxlength="1024" placeholder="/home/ubuntu/experiment-ssh-worker.py" /></label>
        <label>Worker configuration path<input name="config" maxlength="1024" placeholder="/home/ubuntu/experiment-worker.json" /></label>
        <p class="experiment-note">Leave both paths empty to monitor resources. Fill both after installing an experiment worker.</p>
      </div>
    </details>
    <p class="experiment-note" role="status"></p>
    <div class="experiment-actions"><button class="experiment-button" type="button" data-close>Close</button>
      <button class="experiment-button experiment-primary" type="submit">Save server</button></div>
  </form>`;
  const order = element('dialog', 'experiment-project-dialog');
  order.setAttribute('aria-labelledby', 'experiment-server-priority');
  order.innerHTML = `<form><h3 id="experiment-server-priority">Default dispatch priority</h3>
    <p class="experiment-note">Included servers are tried in order for new tasks when they support the selected task type.</p>
    <p class="experiment-note" role="status"></p>
    <div class="experiment-actions"><button class="experiment-button" type="button" data-close>Close</button>
      <button class="experiment-button experiment-primary" type="submit">Save order</button></div></form>`;
  const secret = element('dialog', 'experiment-project-dialog');
  secret.setAttribute('aria-labelledby', 'experiment-password-title');
  secret.innerHTML = `<form><h3 id="experiment-password-title">Server password</h3>
    <label>Saved SSH password<input type="text" readonly autocomplete="off" spellcheck="false" /></label>
    <p class="experiment-note" role="status"></p>
    <div class="experiment-actions"><button class="experiment-button" type="button" data-close>Hide password</button></div></form>`;
  for (const dialog of [settings, order, secret]) dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
  const form = settings.querySelector('form')!;
  const field = (key: string) => form.elements.namedItem(key) as HTMLInputElement;
  const method = form.elements.namedItem('auth') as HTMLSelectElement;
  const identity = form.elements.namedItem('identity') as HTMLSelectElement;
  const protection = form.querySelector<HTMLFieldSetElement>('[data-auth-password]')!;
  const exposed = secret.querySelector('input')!;
  const picker = serverPreferencePicker();
  order.querySelector('p[role="status"]')!.before(picker.view);
  let editing: ExperimentServer | undefined;
  let visibilityTicket = 0;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function authFields() {
    const byPassword = method.value === 'password';
    protection.hidden = protection.disabled = !byPassword;
    identity.closest('label')!.hidden = identity.disabled = byPassword;
    field('username').required = byPassword;
    field('password').required = byPassword && !editing?.setup?.hasPassword;
    if (!byPassword) field('password').value = '';
  }

  function clearSecret() {
    visibilityTicket++;
    exposed.value = '';
    clearTimeout(hideTimer);
  }

  settings.addEventListener('close', () => { field('password').value = ''; });
  secret.addEventListener('close', clearSecret);
  secret.addEventListener('cancel', clearSecret);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible' && secret.open) { clearSecret(); secret.close(); } }, { signal });
  method.addEventListener('change', authFields);

  async function submit(dialog: HTMLDialogElement, action: () => Promise<boolean | undefined>) {
    const button = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    if (button.disabled) return;
    button.disabled = true;
    const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
    status.textContent = 'Saving…';
    try { if (await action()) dialog.close(); }
    catch (error) { status.textContent = (error as Error).message; }
    finally { button.disabled = false; }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(settings, () => {
      const data = Object.fromEntries(new FormData(form));
      field('password').value = '';
      return save({ action: 'save-server', ...data, edit: !!editing });
    });
  });
  order.querySelector('form')!.addEventListener('submit', (event) => { event.preventDefault(); void submit(order, () => saveOrder(picker.value())); });
  secret.querySelector('form')!.addEventListener('submit', (event) => event.preventDefault());

  return {
    views: [settings, order, secret],
    get open() { return settings.open || order.open || secret.open; },
    edit(server: ExperimentServer | undefined, passSupported: boolean, identityNames: string[]) {
      editing = server;
      form.reset();
      const setup = server?.setup;
      settings.querySelector('h3')!.textContent = server ? 'Edit ' + server.label : 'Add server';
      (form.elements.namedItem('device') as HTMLSelectElement).value = server?.device ?? 'cpu';
      method.querySelector<HTMLOptionElement>('option[value="password"]')!.disabled = !passSupported;
      method.value = setup?.auth ?? 'key';
      identity.replaceChildren(new Option('Use OpenSSH config or agent', ''), ...identityNames.map((name) => new Option(name, name)));
      if (setup?.identity && !identityNames.includes(setup.identity)) identity.add(new Option(setup.identity + ' (unavailable)', setup.identity));
      identity.value = setup?.identity ?? '';
      for (const [name, value] of Object.entries({ label: server?.label, id: server?.id, host: setup?.host, username: setup?.username,
        port: setup?.port, fingerprint: setup?.fingerprint, worker: setup?.worker, config: setup?.config })) field(name).value = String(value ?? '');
      field('id').readOnly = !!server;
      field('password').placeholder = setup?.hasPassword ? 'Leave blank to keep the saved password' : '';
      settings.querySelector('details')!.open = !!setup?.worker;
      settings.querySelector('[role="status"]')!.textContent = '';
      authFields();
      settings.showModal();
    },
    order(servers: ExperimentServer[], preferred: string[] | null) {
      const workers = servers.filter((server) => !server.monitorOnly);
      picker.update(workers, preferred ?? workers.map(({ id }) => id));
      order.querySelector('[role="status"]')!.textContent = '';
      order.showModal();
    },
    async reveal(server: ExperimentServer) {
      clearSecret();
      const ticket = visibilityTicket;
      secret.querySelector('h3')!.textContent = server.label + ' · SSH password';
      const status = secret.querySelector('[role="status"]')!;
      status.textContent = 'Reading protected password…';
      secret.showModal();
      try {
        const value = await password(server.id);
        if (!secret.open || ticket !== visibilityTicket || signal.aborted) return;
        exposed.value = value;
        status.textContent = 'Hidden automatically after 30 seconds.';
        hideTimer = setTimeout(() => { clearSecret(); secret.close(); }, 30_000);
      } catch (error) { if (secret.open && ticket === visibilityTicket) status.textContent = (error as Error).message; }
    },
    close() { clearSecret(); for (const dialog of [settings, order, secret]) dialog.close(); },
  };
}
