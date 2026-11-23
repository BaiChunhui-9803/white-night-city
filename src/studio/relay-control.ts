import type { RelayCapture } from '../data/resource-relay';
import { element } from '../scripts/render-record';
import { addRelayResource } from './resource-relay';

export const relayFeedbackEvent = 'wnight-relay-feedback';
export const relayOpenEvent = 'wnight-relay-open';

export function relayFeedback(message: string) {
  window.dispatchEvent(new CustomEvent(relayFeedbackEvent, { detail: message }));
}

export function relayButton(capture: () => RelayCapture | Promise<RelayCapture>, className = '', label = 'Add to tray') {
  const button = element('button', (className + ' relay-add').trim(), 'Tray+');
  button.type = 'button';
  button.dataset.relayAdd = '';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.addEventListener('click', async () => {
    if (button.disabled || button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    try {
      const item = await addRelayResource(await capture());
      relayFeedback(item.title + ' added to the resource tray.');
    } catch (error) {
      relayFeedback(error instanceof Error ? error.message : 'The resource could not be added.');
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  return button;
}
