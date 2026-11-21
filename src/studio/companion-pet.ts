import Phaser from 'phaser';
import type { CompanionStage } from '../data/companion';
import { catFrames, catStages, looks, paintCat, spriteSize, type CatLook } from './companion-cat';
import { floor, paintCompanionRoom, roomHeight, roomWidth } from './companion-room-art';

const catKey = 'companion-cat';
const roomKey = 'companion-room';
const frameName = (stage: CompanionStage, look: CatLook, frame: typeof catFrames[number]) => stage + '-' + look + '-' + frame;
const frameFactor = { kitten: 1, young: 1.15, adult: 1.25 };

const preference = () => matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

class Room extends Phaser.Scene {
  private companion?: Phaser.GameObjects.Sprite;
  private shadow?: Phaser.GameObjects.Graphics;
  private cursor?: Phaser.GameObjects.Graphics;
  private stage: CompanionStage = 'kitten';
  private look: CatLook = 'south';
  private left = false;
  private x = 93;
  private y = 90;
  private target = { x: this.x, y: this.y };
  private greetedUntil = 0;
  private wanderAt = 0;

  constructor(private reduced: () => boolean) { super('companion'); }

  create() {
    const room = this.textures.createCanvas(roomKey, roomWidth, roomHeight)!;
    paintCompanionRoom(room.context);
    room.refresh();
    this.add.image(0, 0, roomKey).setOrigin(0);
    const atlas = this.textures.createCanvas(catKey, catFrames.length * spriteSize, catStages.length * looks.length * spriteSize)!;
    for (const [stageIndex, stage] of catStages.entries()) {
      for (const [lookIndex, look] of looks.entries()) {
        const y = (stageIndex * looks.length + lookIndex) * spriteSize;
        for (const [index, frame] of catFrames.entries()) {
          const x = index * spriteSize;
          paintCat(atlas.context, x, y, look, stage, frame);
          atlas.add(frameName(stage, look, frame), 0, x, y, spriteSize, spriteSize);
        }
        this.anims.create({
          key: frameName(stage, look, 'rest'),
          frames: [
            { key: catKey, frame: frameName(stage, look, 'rest'), duration: 1600 },
            { key: catKey, frame: frameName(stage, look, 'blink') },
            { key: catKey, frame: frameName(stage, look, 'rest'), duration: 2100 },
          ],
          frameRate: 10, repeat: -1,
        });
        this.anims.create({
          key: frameName(stage, look, 'step-a'),
          frames: (['step-a', 'rest', 'step-b', 'rest'] as const).map((frame) => ({ key: catKey, frame: frameName(stage, look, frame) })),
          frameRate: 9, repeat: -1,
        });
      }
    }
    atlas.refresh();
    this.cursor = this.add.graphics().lineStyle(1, 0xcae6c9, .75).strokeRect(-3, -2, 6, 4).setVisible(false);
    this.shadow = this.add.graphics().fillStyle(0x0d1820, .8).fillRect(-7, -2, 14, 4).fillRect(-9, -1, 18, 2)
      .setPosition(this.x, this.y - 1);
    this.companion = this.add.sprite(this.x, this.y, catKey, frameName(this.stage, this.look, 'rest')).setOrigin(.5, 1);
    this.setStage(this.stage);
  }

  setStage(stage: CompanionStage) {
    this.stage = stage;
    this.companion?.setScale(frameFactor[stage]);
    this.shadow?.setScale(frameFactor[stage]);
  }

  aim(x: number, y: number) {
    this.target = { x: clamp(x, floor.left, floor.right), y: clamp(y, floor.top, floor.bottom) };
    this.greetedUntil = 0;
    const dx = this.target.x - this.x, dy = this.target.y - this.y;
    if (Math.hypot(dx, dy) > 1) {
      this.look = Math.abs(dx) >= Math.abs(dy) ? 'east' : dy < 0 ? 'north' : 'south';
      this.left = this.look === 'east' && dx < 0;
    }
    this.cursor?.setPosition(this.target.x, this.target.y).setVisible(!this.reduced());
  }

  step(dx: number, dy: number) {
    this.aim(this.target.x + dx * 10, this.target.y + dy * 10);
  }

  wander() {
    const spots = [[141, 106], [55, 62], [102, 92], [157, 66], [40, 105]];
    const [x, y] = spots[this.wanderAt++ % spots.length];
    this.aim(x, y);
  }

  greet() {
    if (!this.companion) return;
    this.target = { x: this.x, y: this.y };
    this.cursor?.setVisible(false);
    this.look = 'south';
    this.left = false;
    this.greetedUntil = this.time.now + 900;
    if (this.reduced()) return;
    const glint = this.add.graphics().fillStyle(0xe2c48c);
    glint.fillRect(-2, 0, 5, 1).fillRect(0, -2, 1, 5);
    glint.setPosition(this.x + 10, this.y - 23);
    this.tweens.add({ targets: glint, y: glint.y - 10, alpha: 0, duration: 780, onComplete: () => glint.destroy() });
  }

  update(time: number, delta: number) {
    if (!this.companion) return;
    const dx = this.target.x - this.x, dy = this.target.y - this.y;
    const distance = Math.hypot(dx, dy);
    const still = this.reduced();
    const step = Math.min(distance, Math.min(delta, 50) * .055);
    if (still || distance - step <= .3) {
      this.x = this.target.x;
      this.y = this.target.y;
      this.cursor?.setVisible(false);
    } else {
      this.x += dx * step / distance;
      this.y += dy * step / distance;
    }
    this.companion.setPosition(Math.round(this.x), Math.round(this.y)).setFlipX(this.left);
    this.shadow?.setPosition(this.companion.x, this.companion.y - 1);
    const greeting = time < this.greetedUntil;
    if (still || greeting) this.companion.stop().setFrame(frameName(this.stage, this.look, greeting ? 'hello' : 'rest'));
    else this.companion.play(frameName(this.stage, this.look, distance > .3 ? 'step-a' : 'rest'), true);
  }
}

export function createPet(field: HTMLElement, signal: AbortSignal) {
  const motion = preference();
  const room = new Room(() => motion.matches || document.documentElement.dataset.motion === 'reduced'
    || document.body.dataset.paused === 'true');
  const game = new Phaser.Game({
    type: Phaser.CANVAS, width: roomWidth, height: roomHeight, parent: field, scene: room,
    pixelArt: true, roundPixels: true, backgroundColor: '#0c151e', banner: false, audio: { noAudio: true },
    input: { keyboard: false, mouse: false, touch: false, gamepad: false },
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    fps: { limit: 30 },
    callbacks: { postBoot: ({ canvas }) => {
      canvas.setAttribute('aria-hidden', 'true');
      field.removeAttribute('aria-busy');
    } },
  });
  let gesture: { id: number; x: number; y: number } | undefined;
  field.addEventListener('pointerdown', (event) => {
    if (event.button === 0) gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }, { signal });
  field.addEventListener('pointerup', (event) => {
    if (gesture?.id !== event.pointerId) return;
    const travelled = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
    gesture = undefined;
    const bounds = game.canvas?.getBoundingClientRect();
    if (travelled > 10 || !bounds?.width || !bounds.height) return;
    room.aim((event.clientX - bounds.left) * roomWidth / bounds.width, (event.clientY - bounds.top) * roomHeight / bounds.height);
  }, { signal });
  field.addEventListener('pointercancel', () => { gesture = undefined; }, { signal });
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;
  field.addEventListener('keydown', (event) => {
    if (!Object.hasOwn(arrows, event.key)) return;
    const [x, y] = arrows[event.key as keyof typeof arrows];
    event.preventDefault();
    event.stopPropagation();
    room.step(x, y);
  }, { signal });
  signal.addEventListener('abort', () => game.destroy(true), { once: true });
  return { stage: (next: CompanionStage) => room.setStage(next), greet: () => room.greet(), walk: () => room.wander() };
}
