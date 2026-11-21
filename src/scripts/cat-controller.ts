import { BLOCK_ROWS, CAT_START, DOOR_STEP, doorAt, inSpotlight, pointOnRoute, routeLength, routeToDoor, streetForY, type BuildingSite, type Point } from '../lib/city-layout';

export class CatController {
  private cat: SVGGElement;
  private figure: SVGGElement;
  private facing: SVGGElement;
  private position = { ...CAT_START };
  private reduced: () => boolean;
  private frame = 0;
  private stopAnimation: (() => void) | null = null;
  private room: BuildingSite | null = null;

  constructor(cat: SVGGElement, reduced: () => boolean) {
    this.cat = cat;
    this.figure = cat.querySelector<SVGGElement>('#cat-figure')!;
    this.facing = cat.querySelector<SVGGElement>('#cat-facing')!;
    this.reduced = reduced;
    this.paint(this.position);
  }
  private paint(point: Point) {
    const dx = point.x - this.position.x;
    if (Math.abs(dx) > .01) this.facing.setAttribute('transform', `scale(${dx < 0 ? -1 : 1} 1)`);
    this.position = { ...point };
    this.cat.setAttribute('transform', `translate(${point.x.toFixed(2)} ${point.y.toFixed(2)})`);
    const side = inSpotlight(point) ? 'light' : 'dark';
    if (this.cat.dataset.side !== side) this.cat.dataset.side = side;
    const layer = document.getElementById(streetForY(point.y) === BLOCK_ROWS[0] ? 'cat-rear-layer' : 'cat-front-layer');
    if (layer && this.cat.parentElement !== layer) layer.append(this.cat);
  }
  private reveal() {
    this.cat.style.visibility = 'visible';
    this.figure.style.opacity = '1';
    this.figure.setAttribute('transform', 'scale(1)');
    this.cat.querySelector<SVGEllipseElement>('.cat-shadow')!.style.opacity = '1';
  }
  private animate(duration: number, update: (progress: number) => void, signal?: AbortSignal): Promise<boolean> {
    this.stopAnimation?.();
    return new Promise((resolve) => {
      let elapsed = 0, previous = 0, complete = false;
      const finish = (success: boolean) => {
        if (complete) return;
        complete = true;
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        signal?.removeEventListener('abort', abort);
        this.stopAnimation = null;
        this.cat.dataset.state = 'idle';
        resolve(success);
      };
      const abort = () => finish(false);
      this.stopAnimation = abort;
      if (signal?.aborted) { finish(false); return; }
      if (this.reduced() || duration <= 0) { update(1); finish(true); return; }
      signal?.addEventListener('abort', abort, { once: true });
      const tick = (time: number) => {
        elapsed += previous ? Math.min(60, time - previous) : 0;
        previous = time;
        const progress = this.reduced() ? 1 : Math.min(1, elapsed / duration);
        update(progress);
        if (progress === 1) finish(true);
        else this.frame = requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    });
  }
  async travelTo(site: BuildingSite, signal: AbortSignal) {
    this.stopAnimation?.();
    this.reveal();
    const route = routeToDoor(this.position, doorAt(site));
    const length = routeLength(route);
    this.room = site;
    this.cat.dataset.state = 'running';
    const arrived = await this.animate(length / .82, (progress) => this.paint(pointOnRoute(route, length * progress)), signal);
    if (arrived) this.cat.dataset.state = 'waiting';
    return arrived;
  }
  async enter(site: BuildingSite, signal: AbortSignal) {
    const start = { ...this.position }, door = doorAt(site);
    this.cat.dataset.state = 'entering';
    const entered = await this.animate(380, (progress) => {
      this.paint({ x: start.x + (door.x - start.x) * progress, y: start.y + (door.y - start.y) * progress });
      this.figure.setAttribute('transform', `scale(${1 - progress * .6})`);
      this.figure.style.opacity = String(1 - progress);
      this.cat.querySelector<SVGEllipseElement>('.cat-shadow')!.style.opacity = String(1 - progress);
    }, signal);
    if (entered) { this.cat.dataset.state = 'inside'; this.cat.style.visibility = 'hidden'; }
    return entered;
  }
  async leave() {
    if (!this.room) return;
    const comingOutside = this.cat.style.visibility === 'hidden';
    const shadow = this.cat.querySelector<SVGEllipseElement>('.cat-shadow')!;
    if (comingOutside) this.cat.style.visibility = 'visible';
    else this.reveal();
    const start = { ...this.position }, door = doorAt(this.room);
    this.cat.dataset.state = 'running';
    await this.animate(260, (progress) => {
      this.paint({ x: door.x, y: start.y + (door.y + DOOR_STEP - start.y) * progress });
      if (comingOutside) {
        const opacity = Math.min(1, progress * 1.8);
        this.figure.setAttribute('transform', `scale(${.4 + opacity * .6})`);
        this.figure.style.opacity = String(opacity);
        shadow.style.opacity = String(opacity);
      }
    });
  }
  cancel() { this.stopAnimation?.(); this.reveal(); this.cat.dataset.state = 'idle'; }
  destroy() { this.stopAnimation?.(); }
}
