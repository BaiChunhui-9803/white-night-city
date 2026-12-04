import Phaser from 'phaser';
import type { ConstructionStage } from '../data/interiors';
import type { PlaceId } from '../data/world';
import {
  entranceRange,
  nearestWalkable,
  playerRadius,
  streetEntrance,
  streetHeight,
  streetSites,
  streetSpawn,
  streetWidth,
  walkRoute,
  type StreetPoint,
  type StreetSite,
} from '../lib/street-map';
import {
  CAT_CANVAS_SIZE,
  CAT_GROUND_Y,
  defaultCatPose,
  renderCatRig,
  type CatRigPose,
  type CatView,
} from './cat-rig';
import { groundPadX, groundPadY, paintRoof, paintStreets, roofMargin, streetLamps } from './city-street-art';

export type StreetPlace = { id: PlaceId; name: string; stage: ConstructionStage };
export type StreetFocus = { id?: PlaceId; nearby: boolean; walking: boolean };
type Controls = {
  enabled: () => boolean;
  still: () => boolean;
  focus: (selection: StreetFocus) => void;
  overview: (open: boolean) => void;
  enter: (id: PlaceId) => void;
  prefetch: (id: PlaceId) => void;
};
type Location = {
  place: StreetPlace;
  site: StreetSite;
  entrance: StreetPoint;
  marker: Phaser.GameObjects.Arc;
  label: Phaser.GameObjects.Text;
  highlight: Phaser.GameObjects.Rectangle;
};
type Player = Phaser.GameObjects.Zone & { body: Phaser.Physics.Arcade.Body };

const catTexKey = 'street-cat-rig';
const walkSpeed = 235;
const runSpeed = 325;
const dblClickMs = 420;
const dblClickDist = 38;
const greetHitRadius = 34;
const catScale = 0.56;
const catOriginY = CAT_GROUND_Y / CAT_CANVAS_SIZE;
const distance = (a: StreetPoint, b: StreetPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const stageColors: Record<ConstructionStage, number> = { planned: 0x91a9a9, construction: 0xebbf79, complete: 0xa8cbb3 };

class Street extends Phaser.Scene {
  private actor!: Player;
  private catTex!: Phaser.Textures.CanvasTexture;
  private cat!: Phaser.GameObjects.Image;
  private shadow!: Phaser.GameObjects.Ellipse;
  private path!: Phaser.GameObjects.Graphics;
  private lamps: Phaser.GameObjects.Arc[] = [];
  private locations: Location[] = [];
  private labels: { node: Phaser.GameObjects.Text; district: boolean }[] = [];
  private route: StreetPoint[] = [];
  private facing: CatView = 'south';
  private left = false;
  private target: PlaceId | undefined = 'dispatch';
  private hoveredId: PlaceId | undefined;
  private pointerTarget: StreetPoint | undefined;
  private keys?: Record<string, Phaser.Input.Keyboard.Key>;
  private focusKey = '';

  // Double-click blink detection & choreography
  private lastGroundTap: { time: number; x: number; y: number } | null = null;
  private lastBlinkTriggeredAt = 0;
  private blinkTimer = 0;
  private blinkPendingDest: StreetPoint | null = null;
  private blinkPhase: 'none' | 'out' | 'in' = 'none';
  private ghostCounter = 0;

  // Rich 2D articulated cat animation state
  private pose: CatRigPose = defaultCatPose();
  private idleSeconds = 0;
  private moveSeconds = 0;
  private nextEyeBlinkAt = 2.6;
  private eyeBlinkPhase = -1;
  private nextEarTwitchAt = 3.2;
  private earTwitchSide: 'L' | 'R' = 'L';
  private earTwitchPhase = -1;
  private greetTimer = 0;
  private dustCooldown = 0;
  private lastNearId: PlaceId | undefined = 'dispatch';

  constructor(
    private host: HTMLElement,
    private minimap: HTMLCanvasElement | null,
    private places: StreetPlace[],
    private controls: Controls,
    private ready: () => void,
  ) {
    super('street-map');
  }

  create() {
    const groundW = streetWidth + groundPadX * 2;
    const groundH = streetHeight + groundPadY * 2;
    const ground = this.textures.createCanvas('street-ground', groundW, groundH)!;
    paintStreets(ground.context, groundPadX, groundPadY);
    ground.refresh();
    this.add.image(-groundPadX, -groundPadY, 'street-ground').setOrigin(0);
    this.cameras.main.setBackgroundColor('#0e1720');

    const walls = this.physics.add.staticGroup();
    for (const site of streetSites) {
      const place = this.places.find(({ id }) => id === site.id);
      if (!place) continue;
      const roof = this.textures.createCanvas(site.id, site.width + roofMargin * 2, site.height + roofMargin * 2)!;
      paintRoof(roof.context, site, place.stage);
      roof.refresh();
      this.add.image(site.x - roofMargin, site.y - roofMargin, site.id).setOrigin(0).setDepth(2);

      const highlight = this.add.rectangle(
        site.x + site.width / 2,
        site.y + site.height / 2,
        site.width + 12,
        site.height + 12,
        0x9be2cc,
        0,
      ).setStrokeStyle(2, 0x9be2cc, 0).setDepth(3);

      const footprint = this.add.zone(site.x + site.width / 2, site.y + site.height / 2, site.width, site.height);
      walls.add(footprint);
      footprint.setDepth(3).setInteractive({ useHandCursor: true }).setData('building', site.id);

      const entrance = streetEntrance(site);
      const marker = this.add.circle(entrance.x, entrance.y, 4.2, stageColors[place.stage], 0.74).setDepth(5);
      const entryZone = this.add.zone(entrance.x, entrance.y, 42, 30).setDepth(5)
        .setInteractive({ useHandCursor: true }).setData('building', site.id);

      const label = this.add.text(site.x + site.width / 2, site.y - 5, place.name, {
        color: '#e1eae0',
        fontSize: '15px',
        fontStyle: '500',
        backgroundColor: '#102027',
        padding: { x: 8, y: 3 },
        resolution: 2,
      }).setOrigin(0.5, 1).setDepth(6).setInteractive({ useHandCursor: true }).setData('building', site.id);

      for (const hit of [footprint, entryZone, label]) {
        hit.on('pointerover', () => {
          if (!this.controls.enabled()) return;
          this.hoveredId = site.id;
          this.report();
        });
        hit.on('pointerout', () => {
          if (this.hoveredId === site.id) {
            this.hoveredId = undefined;
            this.report();
          }
        });
      }

      this.labels.push({ node: label, district: false });
      this.locations.push({ place, site, entrance, marker, label, highlight });
    }

    for (const [x, title, shade] of [[340, 'Research', '#b8cbb9'], [1184, 'After Hours', '#aec7d2']] as const) {
      const zoneName = this.add.text(x, 96, title.toUpperCase(), {
        color: shade,
        fontSize: '13px',
        resolution: 2,
      }).setLetterSpacing(4).setOrigin(0.5);
      this.labels.push({ node: zoneName, district: true });
    }

    this.lamps = streetLamps.map(({ x, y, warm }) => this.add.circle(x, y, 3, warm ? 0xf3d4a0 : 0xb1e1de, 0.5).setDepth(1));
    this.path = this.add.graphics().setDepth(4);
    this.physics.world.setBounds(0, 0, streetWidth, streetHeight);
    this.actor = this.add.zone(streetSpawn.x, streetSpawn.y, playerRadius * 2, playerRadius * 2) as Player;
    this.physics.add.existing(this.actor);
    this.actor.body.setCircle(playerRadius);
    this.actor.body.setCollideWorldBounds(true);
    this.physics.add.collider(this.actor, walls);

    // High-res 2D articulated cat CanvasTexture (rendered live at 60fps)
    this.catTex = this.textures.createCanvas(catTexKey, CAT_CANVAS_SIZE, CAT_CANVAS_SIZE)!;
    renderCatRig(this.catTex.context, this.pose);
    this.catTex.refresh();

    this.shadow = this.add.ellipse(streetSpawn.x, streetSpawn.y + 1, 34, 11, 0x050b12, 0.54).setDepth(7);
    this.cat = this.add.image(streetSpawn.x, streetSpawn.y, catTexKey)
      .setOrigin(0.5, catOriginY)
      .setScale(catScale)
      .setDepth(8);

    this.input.keyboard?.disableGlobalCapture();
    this.keys = this.input.keyboard?.addKeys('W,A,S,D,UP,LEFT,DOWN,RIGHT,SHIFT', false) as typeof this.keys;
    this.input.setTopOnly(true);

    this.input.on('pointerup', (pointer: Phaser.Input.Pointer, objects: Phaser.GameObjects.GameObject[]) => {
      if (!this.controls.enabled() || pointer.getDistance() > 14 || (!pointer.wasTouch && pointer.button !== 0)) return;

      // 1. Clicking any building directly enters it immediately
      const id = objects[0]?.data?.get('building') as PlaceId | undefined;
      if (id) {
        this.lastGroundTap = null;
        this.enterBuilding(id);
        return;
      }

      const point = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
      if (point.x < 0 || point.y < 0 || point.x > streetWidth || point.y > streetHeight) return;

      // 2. Double-clicking anywhere on the street blinks the cat instantly
      const now = performance.now();
      const prev = this.lastGroundTap;
      if (prev && now - prev.time <= dblClickMs && Math.hypot(pointer.x - prev.x, pointer.y - prev.y) <= dblClickDist) {
        this.lastGroundTap = null;
        this.blinkTo(point);
        return;
      }
      this.lastGroundTap = { time: now, x: pointer.x, y: pointer.y };

      // 3. Single-click directly on the cat triggers a playful greeting wave
      if (distance(point, this.actor) <= greetHitRadius) {
        this.triggerGreet();
        return;
      }

      // 4. Single-click on street walks smoothly to destination
      this.target = undefined;
      this.go(point);
    });

    // Native DOM dblclick backup so OS double-click intervals always trigger cat blink reliably
    const canvasEl = this.game.canvas;
    const onNativeDblClick = (event: MouseEvent) => {
      if (!this.controls.enabled() || event.button !== 0 || this.hoveredId) return;
      if (performance.now() - this.lastBlinkTriggeredAt < 220) return;
      const bounds = canvasEl.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const sx = (event.clientX - bounds.left) * (this.scale.width / bounds.width);
      const sy = (event.clientY - bounds.top) * (this.scale.height / bounds.height);
      const point = this.cameras.main.getWorldPoint(sx, sy);
      if (point.x < 0 || point.y < 0 || point.x > streetWidth || point.y > streetHeight) return;
      this.lastGroundTap = null;
      this.blinkTo(point);
    };
    canvasEl.addEventListener('dblclick', onNativeDblClick);

    this.refreshFonts();
    const refreshLabels = () => this.refreshFonts();
    document.fonts.addEventListener('loadingdone', refreshLabels);
    const fonts = new MutationObserver(refreshLabels);
    fonts.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    const observer = new ResizeObserver(() => this.scale.refresh());
    observer.observe(this.host);
    this.scale.on('resize', this.resize, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, () => {
      canvasEl.removeEventListener('dblclick', onNativeDblClick);
      this.scale.off('resize', this.resize, this);
      document.fonts.removeEventListener('loadingdone', refreshLabels);
      observer.disconnect();
      fonts.disconnect();
    });
    this.resize(this.scale.gameSize);
    this.controls.overview(true);
    this.report();
    this.ready();
  }

  private refreshFonts() {
    const styles = getComputedStyle(document.documentElement);
    for (const { node, district } of this.labels) {
      const family = styles.getPropertyValue(district ? '--font-district' : '--font-building-name').trim();
      if (family) node.setFontFamily(family).updateText();
    }
  }

  private resize({ width, height }: { width: number; height: number }) {
    if (width <= 0 || height <= 0) return;
    const camera = this.cameras.main;
    const fitZoom = Math.min(width / streetWidth, height / streetHeight);
    camera.stopFollow();
    camera.removeBounds();
    camera.zoomEffect.reset();
    camera.panEffect.reset();
    camera.setZoom(fitZoom);
    camera.centerOn(streetWidth / 2, streetHeight / 2);
  }

  // Map stays locked at full-screen fixed overview (no dynamic zoom)
  toggleMap() {
    this.resize(this.scale.gameSize);
    this.controls.overview(true);
  }

  private go(point: StreetPoint) {
    this.cancelBlink();
    this.route = walkRoute(this.actor, point);
    this.pointerTarget = this.route.at(-1);
    this.greetTimer = 0;
  }

  private enterBuilding(id: PlaceId) {
    if (!this.controls.enabled()) return;
    const destination = this.locations.find(({ place }) => place.id === id);
    if (!destination) return;
    this.halt();
    this.cancelBlink();
    this.target = id;
    this.spawnRipple(destination.entrance.x, destination.entrance.y, 0xa8e0c9, 26, 260);
    this.report();
    this.controls.enter(id);
  }

  walkTo(id: PlaceId) {
    this.enterBuilding(id);
  }

  private halt() {
    this.route = [];
    this.pointerTarget = undefined;
    this.actor.body.setVelocity(0, 0);
  }

  private cancelBlink() {
    this.blinkPhase = 'none';
    this.blinkTimer = 0;
    this.blinkPendingDest = null;
  }

  cancelWalk() {
    const walking = this.route.length > 0 || this.blinkPhase !== 'none';
    this.halt();
    this.cancelBlink();
    return walking;
  }

  private triggerGreet() {
    this.halt();
    this.facing = 'south';
    this.left = false;
    this.greetTimer = 0.84;
    this.pose.action = 'greet';
    this.pose.actionProgress = 0;
    if (!this.controls.still()) {
      this.spawnHeart(this.actor.x + 14, this.actor.y - 42);
      this.spawnSparkle(this.actor.x - 16, this.actor.y - 36, 0xffe49a);
    }
  }

  private spawnHeart(x: number, y: number) {
    const heart = this.add.text(x, y, '♥', {
      color: '#ff9ab2',
      fontSize: '15px',
      fontStyle: '700',
      resolution: 2,
    }).setOrigin(0.5).setDepth(9);
    this.tweens.add({
      targets: heart,
      y: y - 18,
      scale: 1.28,
      alpha: 0,
      duration: 720,
      ease: 'Sine.easeOut',
      onComplete: () => heart.destroy(),
    });
  }

  blinkTo(rawTarget: StreetPoint) {
    if (!this.controls.enabled()) return;
    this.lastBlinkTriggeredAt = performance.now();
    const dest = nearestWalkable(rawTarget);
    const from: StreetPoint = { x: this.actor.x, y: this.actor.y };
    const dx = dest.x - from.x;
    const dy = dest.y - from.y;
    const dist = Math.hypot(dx, dy);

    this.halt();
    this.target = undefined;
    this.greetTimer = 0;
    this.idleSeconds = 0;
    this.pose.sitBlend = 0;

    if (dist > 4) {
      this.facing = Math.abs(dx) >= Math.abs(dy) ? 'side' : dy < 0 ? 'north' : 'south';
      this.left = this.facing === 'side' && dx < 0;
    }

    if (this.controls.still() || dist < 10) {
      this.actor.body.reset(dest.x, dest.y);
      this.spawnRipple(dest.x, dest.y, 0x9ce2cc, 22, 220);
      this.blinkPhase = 'in';
      this.blinkTimer = 0;
      this.report();
      return;
    }

    // Phase 1: quick crouch-coil anticipation (75ms) -> ghost trail -> instant teleport -> Phase 2 landing spring
    this.blinkPhase = 'out';
    this.blinkTimer = 0;
    this.blinkPendingDest = dest;
    this.pose.view = this.facing;
    this.pose.action = 'blink-out';
    this.pose.actionProgress = 0;
    this.spawnRipple(from.x, from.y, 0x9ce2cc, 26, 260);
    this.spawnBlinkMotes(from.x, from.y, 7);
  }

  private executeBlinkJump(dest: StreetPoint) {
    const from: StreetPoint = { x: this.actor.x, y: this.actor.y };
    this.spawnBlinkTrail(from, dest);
    this.actor.body.reset(dest.x, dest.y);
    this.blinkPhase = 'in';
    this.blinkTimer = 0;
    this.blinkPendingDest = null;
    this.pose.action = 'blink-in';
    this.pose.actionProgress = 0;
    this.spawnRipple(dest.x, dest.y, 0xb8f0dc, 32, 320);
    this.spawnBlinkMotes(dest.x, dest.y, 8);
    this.report();
  }

  private spawnBlinkTrail(from: StreetPoint, to: StreetPoint) {
    // Soft moonlight dash streak connecting origin and destination
    const streak = this.add.graphics().setDepth(6);
    streak.lineStyle(3, 0x9ce2cc, 0.55);
    streak.beginPath();
    streak.moveTo(from.x, from.y - 16);
    streak.lineTo(to.x, to.y - 16);
    streak.strokePath();
    this.tweens.add({
      targets: streak,
      alpha: 0,
      duration: 240,
      ease: 'Cubic.easeOut',
      onComplete: () => streak.destroy(),
    });

    // Stamp 3 fading cat silhouette afterimages along the blink vector
    const ghostKey = 'cat-ghost-' + (++this.ghostCounter % 8);
    if (this.textures.exists(ghostKey)) this.textures.remove(ghostKey);
    const snap = this.textures.createCanvas(ghostKey, CAT_CANVAS_SIZE, CAT_CANVAS_SIZE)!;
    snap.context.drawImage(this.catTex.getSourceImage() as HTMLCanvasElement, 0, 0);
    snap.refresh();

    const fracs = [0, 0.34, 0.68];
    fracs.forEach((f, idx) => {
      const gx = from.x + (to.x - from.x) * f;
      const gy = from.y + (to.y - from.y) * f;
      const ghost = this.add.image(gx, gy, ghostKey)
        .setOrigin(0.5, catOriginY)
        .setScale(catScale * (0.94 + idx * 0.03))
        .setFlipX(this.left)
        .setAlpha(0.56 - idx * 0.1)
        .setDepth(7);
      this.tweens.add({
        targets: ghost,
        alpha: 0,
        scaleX: catScale * 0.85,
        scaleY: catScale * 1.08,
        duration: 210 + idx * 45,
        ease: 'Quad.easeOut',
        onComplete: () => ghost.destroy(),
      });
    });
  }

  private spawnRipple(x: number, y: number, color: number, endRadius: number, duration: number) {
    const ring = this.add.circle(x, y, 5, color, 0).setStrokeStyle(2, color, 0.9).setDepth(6);
    this.tweens.add({
      targets: ring,
      scale: endRadius / 5,
      alpha: 0,
      duration,
      ease: 'Cubic.easeOut',
      onComplete: () => ring.destroy(),
    });
  }

  private spawnBlinkMotes(x: number, y: number, count: number) {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const dist = 14 + Math.random() * 20;
      const mote = this.add.circle(x, y - 14, 1.8 + Math.random() * 1.4, i % 2 ? 0xf5e2a4 : 0x9ce8d6, 0.92).setDepth(9);
      this.tweens.add({
        targets: mote,
        x: x + Math.cos(angle) * dist,
        y: y - 14 + Math.sin(angle) * dist - 8,
        alpha: 0,
        scale: 0.2,
        duration: 280 + Math.random() * 140,
        ease: 'Cubic.easeOut',
        onComplete: () => mote.destroy(),
      });
    }
  }

  private spawnSparkle(x: number, y: number, color: number) {
    const glint = this.add.graphics().fillStyle(color, 0.95).setPosition(x, y).setDepth(9);
    glint.fillRect(-4, -0.8, 8, 1.6);
    glint.fillRect(-0.8, -4, 1.6, 8);
    this.tweens.add({
      targets: glint,
      y: y - 14,
      alpha: 0,
      scale: 1.35,
      duration: 620,
      ease: 'Sine.easeOut',
      onComplete: () => glint.destroy(),
    });
  }

  private spawnPawDust(x: number, y: number, running: boolean) {
    const puff = this.add.circle(
      x + (Math.random() - 0.5) * 6,
      y + 1,
      running ? 3.2 : 2.1,
      0xcfe5da,
      running ? 0.36 : 0.22,
    ).setDepth(6);
    this.tweens.add({
      targets: puff,
      y: y - (running ? 8 : 5),
      scale: 1.7,
      alpha: 0,
      duration: running ? 280 : 220,
      ease: 'Quad.easeOut',
      onComplete: () => puff.destroy(),
    });
  }

  private atEntrance(location: Location) {
    return distance(this.actor, location.entrance) <= entranceRange + 8;
  }

  private nearestEntrance() {
    const near = this.locations.filter((location) => this.atEntrance(location));
    return near.sort((a, b) => distance(this.actor, a.entrance) - distance(this.actor, b.entrance))[0];
  }

  private focus() {
    if (this.hoveredId) {
      const hovered = this.locations.find(({ place }) => place.id === this.hoveredId);
      if (hovered) return hovered;
    }
    const near = this.nearestEntrance();
    if (near) return near;
    if (this.target) return this.locations.find(({ place }) => place.id === this.target);
    return undefined;
  }

  interact() {
    if (!this.controls.enabled()) return;
    const chosen = this.focus();
    if (!chosen) return;
    this.enterBuilding(chosen.place.id);
  }

  returnTo(id: PlaceId) {
    const location = this.locations.find(({ place }) => place.id === id);
    if (!location) return;
    this.halt();
    this.cancelBlink();
    this.target = id;
    this.hoveredId = undefined;
    this.facing = 'south';
    this.left = false;
    this.actor.body.reset(location.entrance.x, location.entrance.y + 8);
    this.report();
    this.resize(this.scale.gameSize);
  }

  private report() {
    const chosen = this.focus();
    const id = chosen?.place.id;
    const nearby = !!chosen && (this.atEntrance(chosen) || chosen.place.id === this.hoveredId);
    const walking = this.route.length > 0;
    const key = [id, nearby, walking].join('/');
    if (this.focusKey === key) return;
    this.focusKey = key;
    if (id) this.controls.prefetch(id);
    this.controls.focus({ id, nearby, walking });
  }

  private walk(delta: number) {
    if (!this.controls.enabled() || this.blinkPhase === 'out') {
      this.actor.body.setVelocity(0, 0);
      return;
    }
    const held = (...keys: string[]) => keys.some((key) => this.keys?.[key]?.isDown);
    let dx = Number(held('D', 'RIGHT')) - Number(held('A', 'LEFT'));
    let dy = Number(held('S', 'DOWN')) - Number(held('W', 'UP'));
    const shiftHeld = held('SHIFT');
    if (dx || dy) {
      this.halt();
      this.target = undefined;
      this.greetTimer = 0;
    } else {
      while (this.route.length && distance(this.actor, this.route[0]) < 4) this.route.shift();
      const next = this.route[0];
      if (next) {
        dx = next.x - this.actor.x;
        dy = next.y - this.actor.y;
      } else {
        this.pointerTarget = undefined;
      }
    }
    const length = Math.hypot(dx, dy);
    const remainingRouteDist = this.pointerTarget ? distance(this.actor, this.pointerTarget) : 0;
    const shouldRun = length > 0 && (shiftHeld || this.moveSeconds > 0.55 || remainingRouteDist > 165);
    const maxSpeed = shouldRun ? runSpeed : walkSpeed;
    const velocity = this.route.length ? Math.min(maxSpeed, (length * 1000) / Math.max(delta, 16)) : maxSpeed;
    this.actor.body.setVelocity(length ? (dx / length) * velocity : 0, length ? (dy / length) * velocity : 0);

    if (length > 0) {
      this.facing = Math.abs(dx) >= Math.abs(dy) * 0.78 ? 'side' : dy < 0 ? 'north' : 'south';
      this.left = this.facing === 'side' && dx < 0;
    }
  }

  private stepCatAnimation(deltaSec: number) {
    const still = this.controls.still();
    const speed = this.actor.body.speed;
    const moving = speed > 2 && this.blinkPhase !== 'out';
    const running = moving && speed > walkSpeed + 28;

    this.pose.time += still ? 0 : deltaSec;
    this.pose.view = this.facing;

    // 1. Handle blink choreography
    if (this.blinkPhase === 'out') {
      this.blinkTimer += deltaSec;
      const progress = Math.min(1, this.blinkTimer / 0.075);
      this.pose.action = 'blink-out';
      this.pose.actionProgress = progress;
      this.pose.speedRatio = 0;
      if (progress >= 1 && this.blinkPendingDest) {
        this.executeBlinkJump(this.blinkPendingDest);
      }
    } else if (this.blinkPhase === 'in') {
      this.blinkTimer += deltaSec;
      const progress = Math.min(1, this.blinkTimer / 0.24);
      this.pose.action = 'blink-in';
      this.pose.actionProgress = progress;
      this.pose.speedRatio = 0;
      if (progress >= 1) this.blinkPhase = 'none';
    } else if (this.greetTimer > 0) {
      this.greetTimer = Math.max(0, this.greetTimer - deltaSec);
      this.pose.action = 'greet';
      this.pose.actionProgress = 1 - this.greetTimer / 0.84;
      this.pose.speedRatio = 0;
      this.pose.sitBlend = Math.max(0, this.pose.sitBlend - deltaSec * 4);
    } else if (moving) {
      this.idleSeconds = 0;
      this.moveSeconds += deltaSec;
      this.pose.sitBlend = Math.max(0, this.pose.sitBlend - deltaSec * 6);
      const targetSpeedRatio = running ? 1 : 0.62;
      this.pose.speedRatio += (targetSpeedRatio - this.pose.speedRatio) * Math.min(1, deltaSec * 12);
      this.pose.stride += deltaSec * (running ? 15.5 : 10.2);
      this.pose.action = running ? 'run' : 'walk';
      this.pose.actionProgress = 0;

      // Subtle street pawstep dust particles
      if (!still) {
        this.dustCooldown -= deltaSec;
        if (this.dustCooldown <= 0) {
          this.spawnPawDust(this.actor.x, this.actor.y, running);
          this.dustCooldown = running ? 0.14 : 0.24;
        }
      }
    } else {
      this.moveSeconds = 0;
      this.idleSeconds += deltaSec;
      this.pose.speedRatio += (0 - this.pose.speedRatio) * Math.min(1, deltaSec * 12);
      const wantsSit = !still && this.idleSeconds > 4.2;
      const targetSit = wantsSit ? 1 : 0;
      this.pose.sitBlend += (targetSit - this.pose.sitBlend) * Math.min(1, deltaSec * 3.5);
      this.pose.action = this.pose.sitBlend > 0.45 ? 'sit' : 'idle';
      this.pose.actionProgress = 0;
    }

    // Subtle head tilt when standing near a building entrance (curious look)
    const nearNow = this.nearestEntrance()?.place.id;
    if (nearNow && nearNow !== this.lastNearId && !moving && !still) {
      this.spawnSparkle(this.actor.x, this.actor.y - 36, 0x9ce2cc);
    }
    this.lastNearId = nearNow;
    const targetTilt = nearNow && !moving ? 0.08 : 0;
    this.pose.headTilt += (targetTilt - this.pose.headTilt) * Math.min(1, deltaSec * 6);

    // 2. Natural periodic eye blink (smooth 150ms curve)
    if (!still) {
      if (this.eyeBlinkPhase >= 0) {
        this.eyeBlinkPhase += deltaSec / 0.15;
        if (this.eyeBlinkPhase >= 1) {
          this.eyeBlinkPhase = -1;
          this.pose.blink = 0;
          this.nextEyeBlinkAt = this.pose.time + 2.6 + Math.random() * 2.8;
        } else {
          this.pose.blink = Math.sin(this.eyeBlinkPhase * Math.PI);
        }
      } else if (this.pose.time >= this.nextEyeBlinkAt) {
        this.eyeBlinkPhase = 0;
      }

      // 3. Occasional independent ear twitch
      if (this.earTwitchPhase >= 0) {
        this.earTwitchPhase += deltaSec / 0.24;
        const val = this.earTwitchPhase < 1 ? Math.sin(this.earTwitchPhase * Math.PI) : 0;
        this.pose.earTwitchL = this.earTwitchSide === 'L' ? val : 0;
        this.pose.earTwitchR = this.earTwitchSide === 'R' ? val : 0;
        if (this.earTwitchPhase >= 1) {
          this.earTwitchPhase = -1;
          this.nextEarTwitchAt = this.pose.time + 2.8 + Math.random() * 4.2;
        }
      } else if (this.pose.time >= this.nextEarTwitchAt) {
        this.earTwitchSide = Math.random() > 0.5 ? 'L' : 'R';
        this.earTwitchPhase = 0;
      }
    } else {
      this.pose.blink = 0;
      this.pose.earTwitchL = 0;
      this.pose.earTwitchR = 0;
    }

    renderCatRig(this.catTex.context, this.pose);
    this.catTex.refresh();
  }

  private trace() {
    this.path.clear();
    if (!this.pointerTarget || !this.route.length) return;
    this.path.lineStyle(1.8, 0xa8d6bc, 0.58);
    this.path.beginPath();
    this.path.moveTo(this.actor.x, this.actor.y);
    for (const point of this.route) this.path.lineTo(point.x, point.y);
    this.path.strokePath();
    const { x, y } = this.pointerTarget;
    this.path.lineStyle(1.5, 0xbfe0c3, 0.88).strokeCircle(x, y, 7.5);
  }

  private paintMinimap() {
    const map = this.minimap;
    const ctx = map?.getContext('2d');
    if (!ctx || !map) return;
    const width = map.width;
    const height = map.height;
    const x = (point: number) => (point * width) / streetWidth;
    const y = (point: number) => (point * height) / streetHeight;
    ctx.fillStyle = '#101c24';
    ctx.fillRect(0, 0, width, height);
    for (const { place, site } of this.locations) {
      ctx.fillStyle = site.id === this.target ? '#a7d6b5' : place.stage === 'construction' ? '#9c885e' : '#647d80';
      ctx.fillRect(x(site.x), y(site.y), x(site.width), y(site.height));
    }
    ctx.fillStyle = '#f7e7ae';
    ctx.beginPath();
    ctx.arc(x(this.actor.x), y(this.actor.y), 2.8, 0, Math.PI * 2);
    ctx.fill();
  }

  update(time: number, delta: number) {
    const deltaSec = Math.min(delta, 50) / 1000;
    this.walk(delta);
    this.stepCatAnimation(deltaSec);

    const shadowScale = this.pose.action === 'blink-in'
      ? 0.72 + 0.28 * this.pose.actionProgress
      : this.pose.action === 'blink-out'
        ? 1.15
        : this.facing === 'side'
          ? 1.12
          : 0.92;
    this.shadow.setPosition(this.actor.x, this.actor.y + 1).setScale(shadowScale, 1);
    this.cat.setPosition(this.actor.x, this.actor.y).setFlipX(this.left);

    const chosen = this.focus();
    for (const location of this.locations) {
      const isHovered = location.place.id === this.hoveredId;
      const isChosen = location === chosen;
      location.marker.setScale(isHovered ? 1.9 : isChosen ? 1.65 : 1).setAlpha(isHovered || isChosen ? 1 : 0.6);
      location.highlight
        .setFillStyle(0x9be2cc, isHovered ? 0.08 : 0)
        .setStrokeStyle(isHovered ? 2 : 1.2, 0x9be2cc, isHovered ? 0.85 : isChosen ? 0.45 : 0);
      location.label.setBackgroundColor(isHovered ? '#1d393f' : isChosen ? '#152b32' : '#102027');
      location.label.setColor(isHovered ? '#f6fbf7' : '#e1eae0');
    }
    if (!this.controls.still()) {
      this.lamps.forEach((lamp, index) => lamp.setAlpha(0.55 + 0.35 * Math.sin(time / 1200 + index)));
    }
    this.trace();
    this.paintMinimap();
    this.report();
  }
}

export async function mountCityGame(
  host: HTMLElement,
  minimap: HTMLCanvasElement | null,
  places: StreetPlace[],
  controls: Controls,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  return new Promise<{
    setActive: (active: boolean) => void;
    interact: () => void;
    toggleMap: () => void;
    walkTo: (id: PlaceId) => void;
    blinkTo: (point: StreetPoint) => void;
    returnTo: (id: PlaceId) => void;
    cancelWalk: () => boolean;
  }>((resolve, reject) => {
    let game: Phaser.Game | undefined;
    const abort = () => {
      clearTimeout(timeout);
      game?.destroy(true);
      reject(signal.reason);
    };
    const timeout = window.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      game?.destroy(true);
      reject(new Error('The street map did not finish loading.'));
    }, 6000);
    signal.addEventListener('abort', abort, { once: true });
    const street = new Street(host, minimap, places, controls, () => {
      clearTimeout(timeout);
      resolve({
        setActive(active) {
          street.input.enabled = active;
          if (active) street.game.resume();
          else {
            street.cancelWalk();
            street.input.keyboard?.resetKeys();
            street.game.pause();
          }
        },
        interact: () => street.interact(),
        toggleMap: () => street.toggleMap(),
        walkTo: (id) => street.walkTo(id),
        blinkTo: (point) => street.blinkTo(point),
        returnTo: (id) => street.returnTo(id),
        cancelWalk: () => street.cancelWalk(),
      });
    });
    try {
      game = new Phaser.Game({
        type: Phaser.CANVAS,
        parent: host,
        scene: street,
        width: host.clientWidth || streetWidth,
        height: host.clientHeight || streetHeight,
        backgroundColor: '#0e1720',
        banner: false,
        audio: { noAudio: true },
        fps: { limit: 60 },
        physics: { default: 'arcade', arcade: { gravity: { x: 0, y: 0 }, fps: 60 } },
        input: { gamepad: false, touch: { capture: true } },
        scale: { mode: Phaser.Scale.RESIZE },
        callbacks: { postBoot: ({ canvas }) => canvas.setAttribute('aria-hidden', 'true') },
      });
    } catch (error) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      reject(error);
    }
  });
}
