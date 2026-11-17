import { SLOT_COUNT, HEMISPHERE_SIZE, slotAtAngle, wrapSlot, nearestSlotAngle, phaseAtSlot, moduleAtSlot, visibilityAtAngle, coast, spring } from '../lib/orbit-math';

export interface OrbitSelection {
  slot: number;
  moduleIndex: number;
  id: string;
  name: string;
  summary: string;
  number: string;
  phase: 'night' | 'day';
  phaseLabel: string;
}

interface Options {
  initialPhase: 'night' | 'day';
  reducedMotion: () => boolean;
  onChange: (selection: OrbitSelection) => void;
  onOpen: (selection: OrbitSelection) => void;
}

export class OrbitController {
  private root: HTMLElement;
  private items: HTMLButtonElement[];
  private options: Options;
  private abort = new AbortController();
  private observer: ResizeObserver;
  private angle: number;
  private target: number | null;
  private velocity = 0;
  private frame = 0;
  private lastFrame = 0;
  private currentSlot = -1;
  private radius = 300;
  private ignoreClicksUntil = 0;
  private pointer: { id: number; startX: number; x: number; time: number; dragging: boolean } | null = null;

  constructor(root: HTMLElement, options: Options) {
    this.root = root;
    this.options = options;
    this.items = [...root.querySelectorAll<HTMLButtonElement>('[data-orbit-slot]')];
    if (this.items.length !== SLOT_COUNT) throw new Error('The celestial orbit requires twelve positions.');
    this.angle = options.initialPhase === 'day' ? -Math.PI : 0;
    this.target = this.angle;
    root.dataset.moving = 'false';
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(root);
    const signal = this.abort.signal;
    root.addEventListener('pointerdown', this.onPointerDown, { signal });
    root.addEventListener('pointermove', this.onPointerMove, { signal });
    root.addEventListener('pointerup', this.onPointerUp, { signal });
    root.addEventListener('pointercancel', this.onPointerCancel, { signal });
    root.addEventListener('lostpointercapture', this.onLostCapture, { signal });
    root.addEventListener('click', this.onClick, { signal });
    root.addEventListener('wheel', this.onWheel, { passive: false, signal });
    root.addEventListener('dragstart', (event) => event.preventDefault(), { signal });
    this.resize();
  }

  get selection(): OrbitSelection {
    const slot = slotAtAngle(this.angle);
    const item = this.items[slot];
    return {
      slot, moduleIndex: moduleAtSlot(slot), phase: phaseAtSlot(slot),
      id: item.dataset.record ?? 'about', name: item.dataset.name ?? '',
      summary: item.dataset.summary ?? '', number: item.dataset.number ?? '01',
      phaseLabel: item.dataset.phaseLabel ?? '',
    };
  }

  resize() {
    this.radius = Math.max(190, Math.min(340, this.root.clientWidth * .335));
    this.root.style.setProperty('--orbit-radius', `${this.radius.toFixed(1)}px`);
    this.render();
  }

  private render() {
    this.root.style.setProperty('--spin', `${this.angle * 180 / Math.PI}deg`);
    const selection = this.selection;
    for (let index = 0; index < this.items.length; index++) {
      const { visible, depth, exposure } = visibilityAtAngle(this.angle, index);
      const item = this.items[index];
      const active = index === selection.slot;
      item.style.setProperty('--depth', depth.toFixed(4));
      item.style.setProperty('--exposure', exposure.toFixed(4));
      item.style.visibility = visible ? 'visible' : 'hidden';
      item.style.pointerEvents = visible ? 'auto' : 'none';
      item.inert = !visible;
      item.setAttribute('aria-hidden', String(!visible));
      item.classList.toggle('is-current', active);
      item.setAttribute('aria-pressed', String(active));
      item.tabIndex = active && visible ? 0 : -1;
      const phase = phaseAtSlot(index) === 'night' ? 'Night' : 'Day';
      const category = item.querySelector('strong')?.textContent ?? '';
      item.setAttribute('aria-label', `${active ? 'Open' : 'Select'} ${category}, ${phase}`);
    }
    this.root.dataset.frontSlot = String(selection.slot);
    this.root.setAttribute('aria-label', `${selection.name}, ${selection.phase}, position ${selection.slot + 1} of twelve. Drag or scroll to rotate.`);
    if (selection.slot !== this.currentSlot) {
      this.currentSlot = selection.slot;
      this.options.onChange(selection);
    }
  }

  setSlot(slot: number, instant = false) {
    this.velocity = 0;
    this.target = nearestSlotAngle(this.angle, slot);
    if (instant || this.options.reducedMotion()) { this.angle = this.target; this.render(); }
    else this.schedule();
  }

  step(direction: number) {
    const reference = this.target === null ? this.angle : this.target;
    this.setSlot(slotAtAngle(reference) + direction);
  }

  selectModule(id: string, instant = false) {
    const moduleIndex = this.items.findIndex((item) => item.dataset.record === id);
    if (moduleIndex >= 0) this.setSlot(moduleIndex, instant);
  }

  flipPhase() { this.setSlot(wrapSlot(this.selection.slot + HEMISPHERE_SIZE)); }
  settle() { this.setSlot(this.selection.slot, true); }
  activate() { this.settle(); this.options.onOpen(this.selection); }

  private schedule() {
    if (!this.frame) { this.lastFrame = 0; this.frame = requestAnimationFrame(this.tick); }
  }

  private tick = (time: number) => {
    this.frame = 0;
    const dt = this.lastFrame ? Math.max(1, Math.min(40, time - this.lastFrame)) : 16.67;
    this.lastFrame = time;
    if (!this.pointer?.dragging) {
      if (this.options.reducedMotion()) {
        this.velocity = 0;
        this.target ??= nearestSlotAngle(this.angle, this.selection.slot);
        this.angle = this.target;
      } else if (Math.abs(this.velocity) > .00007) {
        const next = coast(this.angle, this.velocity, dt);
        this.angle = next.angle;
        this.velocity = next.velocity;
        this.target = null;
      } else {
        this.velocity = 0;
        this.target ??= nearestSlotAngle(this.angle, this.selection.slot);
        this.angle = spring(this.angle, this.target, dt);
      }
    }
    this.render();
    const moving = this.pointer?.dragging || Math.abs(this.velocity) > .00007 || this.target === null || Math.abs(this.angle - this.target) > .00001;
    this.root.dataset.moving = String(Boolean(moving));
    if (moving) this.frame = requestAnimationFrame(this.tick);
  };

  private onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    this.velocity = 0;
    this.target = null;
    this.pointer = { id: event.pointerId, startX: event.clientX, x: event.clientX, time: performance.now(), dragging: false };
    if (!(event.target as Element).closest('button')) this.root.focus({ preventScroll: true });
  };

  private onPointerMove = (event: PointerEvent) => {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    if (!pointer.dragging && Math.abs(event.clientX - pointer.startX) < 5) return;
    if (!pointer.dragging) {
      pointer.dragging = true;
      this.root.setPointerCapture(event.pointerId);
      this.root.classList.add('is-dragging');
    }
    const now = performance.now();
    const delta = (event.clientX - pointer.x) / (this.radius * 1.24);
    const dt = Math.max(4, now - pointer.time);
    this.angle += delta;
    this.velocity = Math.max(-.0045, Math.min(.0045, this.velocity * .3 + delta / dt * .7));
    pointer.x = event.clientX;
    pointer.time = now;
    event.preventDefault();
    this.schedule();
  };

  private releasePointer(cancelled = false) {
    if (!this.pointer) return;
    const pointer = this.pointer;
    this.pointer = null;
    this.root.classList.remove('is-dragging');
    if (this.root.hasPointerCapture(pointer.id)) this.root.releasePointerCapture(pointer.id);
    if (pointer.dragging) {
      this.ignoreClicksUntil = performance.now() + 280;
      if (cancelled || performance.now() - pointer.time > 90 || this.options.reducedMotion()) this.velocity = 0;
      this.target = null;
      this.schedule();
    }
  }

  private onPointerUp = (event: PointerEvent) => { if (this.pointer?.id === event.pointerId) this.releasePointer(); };
  private onPointerCancel = () => this.releasePointer(true);
  private onLostCapture = () => { if (this.pointer) this.releasePointer(true); };

  private onClick = (event: MouseEvent) => {
    if (performance.now() < this.ignoreClicksUntil) { event.preventDefault(); event.stopPropagation(); return; }
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-orbit-slot]');
    if (!button) return;
    const slot = Number(button.dataset.orbitSlot);
    if (slot === this.selection.slot) this.activate();
    else this.setSlot(slot);
  };

  private onWheel = (event: WheelEvent) => {
    event.preventDefault();
    if (this.pointer?.dragging) return;
    const raw = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const delta = Math.max(-160, Math.min(160, raw * (event.deltaMode === 1 ? 16 : 1)));
    if (!delta) return;
    if (this.options.reducedMotion()) { this.step(Math.sign(delta)); return; }
    this.target = null;
    this.angle -= delta * .002;
    this.velocity = Math.max(-.0045, Math.min(.0045, this.velocity - delta * .000012));
    this.schedule();
  };

  destroy() {
    this.abort.abort();
    this.observer.disconnect();
    if (this.frame) cancelAnimationFrame(this.frame);
  }
}
