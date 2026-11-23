import { element } from '../scripts/render-record';

export function periodArrow(button: HTMLButtonElement, direction: -1 | 1, label: string, step: () => void) {
  button.classList.add('dispatch-period-arrow');
  button.dataset.stepDirection = direction === -1 ? 'previous' : 'next';
  button.textContent = '';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.addEventListener('click', step);
  return button;
}

export function createPeriodArrow(direction: -1 | 1, label: string, step: () => void) {
  const button = element('button', 'dispatch-button');
  button.type = 'button';
  return periodArrow(button, direction, label, step);
}

export function periodArrowKeys(group: HTMLElement, previous: HTMLButtonElement, next: HTMLButtonElement) {
  group.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest('input, select, textarea')) return;
    const button = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : undefined;
    if (!button || button.disabled) return;
    event.preventDefault();
    button.click();
  });
}
