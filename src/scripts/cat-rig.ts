export const CAT_CANVAS_SIZE = 128;
export const CAT_GROUND_Y = 110;
export const CAT_CENTER_X = 64;

export type CatView = 'south' | 'north' | 'side';
export type CatAction = 'idle' | 'sit' | 'walk' | 'run' | 'blink-out' | 'blink-in' | 'greet';

export interface CatRigPose {
  view: CatView;
  action: CatAction;
  time: number;
  stride: number;
  speedRatio: number; // 0 = still, ~0.6 = walk, 1 = run
  sitBlend: number;   // 0 = standing, 1 = seated loaf
  blink: number;      // 0 = open, 1 = closed
  earTwitchL: number; // 0..1
  earTwitchR: number; // 0..1
  actionProgress: number; // 0..1 for transient actions
  headTilt: number;   // radians
}

export const defaultCatPose = (): CatRigPose => ({
  view: 'south',
  action: 'idle',
  time: 0,
  stride: 0,
  speedRatio: 0,
  sitBlend: 0,
  blink: 0,
  earTwitchL: 0,
  earTwitchR: 0,
  actionProgress: 0,
  headTilt: 0,
});

// Soft chubby sticker-IP palette inspired by 「呆猫八条」:
// pure snow-milk white mochi coat, thick warm charcoal comic outline, soft baby-pink blush & inner ears, glossy jet-black innocent eyes
const PALETTE = {
  ink: '#222834',
  coatTop: '#ffffff',
  coatMid: '#fcfbf8',
  coatShade: '#e8eef3',
  coatFar: '#dce5ec',
  earInner: '#f7b6c0',
  blush: 'rgba(255, 146, 168, 0.58)',
  blushStrong: 'rgba(255, 130, 158, 0.72)',
  eye: '#1c212b',
  mouthInner: '#f29aa8',
  pawPad: '#f5b3be',
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function fillAndOutline(
  ctx: CanvasRenderingContext2D,
  fill: string | CanvasGradient,
  lineWidth = 3.8,
  stroke = PALETTE.ink,
) {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

function drawPlushTail(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x1: number,
  y1: number,
  fill = PALETTE.coatMid,
  width = 10.5,
) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Thick soft comic ink outline
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1);
  ctx.strokeStyle = PALETTE.ink;
  ctx.lineWidth = width + 7.2;
  ctx.stroke();

  // Plump white mochi fill
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1);
  ctx.strokeStyle = fill;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.restore();
}

function drawRoundedEar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  scaleX: number,
  scaleY: number,
  showInner: boolean,
  coat = PALETTE.coatTop,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(scaleX, scaleY);

  // Cute short chubby rounded-tip cat ear (never sharp/spiky)
  ctx.beginPath();
  ctx.moveTo(-10.5, 5);
  ctx.bezierCurveTo(-11, -7, -4.5, -16.5, 0.5, -16.5);
  ctx.bezierCurveTo(5.8, -16.5, 11.2, -6.5, 10.5, 5.5);
  ctx.closePath();
  fillAndOutline(ctx, coat, 3.6);

  if (showInner) {
    ctx.beginPath();
    ctx.moveTo(-5.2, 2.5);
    ctx.bezierCurveTo(-5.2, -4.5, -2, -9.8, 0.4, -9.8);
    ctx.bezierCurveTo(2.8, -9.8, 5.4, -4.2, 5.2, 2.5);
    ctx.closePath();
    ctx.fillStyle = PALETTE.earInner;
    ctx.fill();
  }
  ctx.restore();
}

function drawBatiaoEye(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  blink: number,
  mode: 'normal' | 'happy' | 'shock' | 'sleepy',
) {
  ctx.save();
  ctx.translate(x, y);

  if (mode === 'happy') {
    // Super cute ^ happy crescent smile eye
    ctx.beginPath();
    ctx.moveTo(-radius * 1.15, 1.5);
    ctx.quadraticCurveTo(0, -radius * 1.35, radius * 1.15, 1.5);
    ctx.strokeStyle = PALETTE.ink;
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
    return;
  }

  const openness = clamp(1 - blink, 0, 1);
  if (openness < 0.16) {
    // Soft relaxed closed curved blink
    ctx.beginPath();
    ctx.moveTo(-radius * 1.05, 0.5);
    ctx.quadraticCurveTo(0, 3.2, radius * 1.05, 0.5);
    ctx.strokeStyle = PALETTE.ink;
    ctx.lineWidth = 3.1;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (mode === 'shock') {
    // Comical innocent wide-eyed blink-out look (⊙_⊙)
    ctx.beginPath();
    ctx.arc(0, 0, radius * 1.24, 0, Math.PI * 2);
    fillAndOutline(ctx, '#ffffff', 2.8);
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.eye;
    ctx.fill();
    ctx.restore();
    return;
  }

  const rx = radius * (mode === 'sleepy' ? 1.06 : 1.0);
  const ry = radius * openness * (mode === 'sleepy' ? 0.8 : 1.05);

  // Big glossy round innocent jet-black bead eye
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.eye;
  ctx.fill();

  // Huge juicy primary white catchlight + secondary tiny sparkle (classic cute anime/sticker charm!)
  if (openness > 0.35) {
    ctx.beginPath();
    ctx.arc(-rx * 0.3, -ry * 0.3, Math.max(1.8, rx * 0.42), 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    if (openness > 0.65) {
      ctx.beginPath();
      ctx.arc(rx * 0.34, ry * 0.34, Math.max(1.0, rx * 0.2), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawCuteMouth(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale = 1,
  excited = false,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  if (excited) {
    // Cute open excited happy cat mouth (:3 open)
    ctx.beginPath();
    ctx.moveTo(-5.5, -0.5);
    ctx.quadraticCurveTo(-2.8, 3.2, 0, 0.4);
    ctx.quadraticCurveTo(2.8, 3.2, 5.5, -0.5);
    ctx.quadraticCurveTo(3.5, 6.8, 0, 6.8);
    ctx.quadraticCurveTo(-3.5, 6.8, -5.5, -0.5);
    ctx.closePath();
    ctx.fillStyle = PALETTE.mouthInner;
    ctx.fill();
  }

  // Iconic minimal cute ω mouth right between the eyes
  ctx.beginPath();
  ctx.moveTo(-6.2, 0.6);
  ctx.quadraticCurveTo(-3.2, 4.6, 0, 0.6);
  ctx.quadraticCurveTo(3.2, 4.6, 6.2, 0.6);
  ctx.strokeStyle = PALETTE.ink;
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Tiny soft pink dot nose just above center of ω
  ctx.beginPath();
  ctx.ellipse(0, -1.6, 2.2, 1.4, 0, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.earInner;
  ctx.fill();
  ctx.restore();
}

function drawBlush(ctx: CanvasRenderingContext2D, x: number, y: number, rx = 6.2, ry = 3.6, strong = false) {
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = strong ? PALETTE.blushStrong : PALETTE.blush;
  ctx.fill();
  ctx.restore();
}

function drawStubbyPaw(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  rot: number,
  coat = PALETTE.coatTop,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  fillAndOutline(ctx, coat, 3.4);
  ctx.restore();
}

function makeMochiGradient(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number) {
  const g = ctx.createRadialGradient(cx - radius * 0.25, cy - radius * 0.35, radius * 0.1, cx, cy + radius * 0.15, radius * 1.18);
  g.addColorStop(0, PALETTE.coatTop);
  g.addColorStop(0.72, PALETTE.coatMid);
  g.addColorStop(1, PALETTE.coatShade);
  return g;
}

// =============================================================================
// 1. SIDE / 3/4-CHIBI WALKING MODEL (Plump horizontal mochi cat + 4 stubby paws)
// =============================================================================
function paintSideCat(ctx: CanvasRenderingContext2D, pose: CatRigPose) {
  const { time, stride, speedRatio, sitBlend, blink, earTwitchL, earTwitchR, action, actionProgress } = pose;
  const moving = speedRatio > 0.04;
  const running = action === 'run';
  const crouching = action === 'blink-out';
  const landing = action === 'blink-in';
  const greeting = action === 'greet';

  const sit = moving || crouching || landing ? 0 : sitBlend;
  const breath = Math.sin(time * 2.8) * 1.4;
  const hop = moving ? Math.abs(Math.sin(stride)) * (running ? -7.5 : -4.4) : 0;
  const crouchDrop = crouching ? lerp(0, 12, actionProgress) : landing ? lerp(-11, 0, Math.min(1, actionProgress * 1.4)) : 0;
  const bounceY = hop + breath * (1 - speedRatio * 0.5) + crouchDrop;

  // Plump mochi body center (short, round, huggable — NO gangly proportions!)
  const bodyX = lerp(55, 58, sit) - (running ? 2 : 0);
  const bodyY = lerp(84, 88, sit) + bounceY * 0.92;
  const bodyRx = lerp(28, 25, sit) + (running ? 3.5 : 0) + (crouching ? 4 : 0);
  const bodyRy = lerp(19, 22, sit) - (running ? 1.5 : 0) - (crouching ? 4 : 0);

  // 1. Plump Wagging White Tail attached to soft round rump
  const wag = Math.sin(time * (running ? 11 : moving ? 6.5 : 2.6));
  const tailRootX = bodyX - bodyRx + 5;
  const tailRootY = bodyY - lerp(3, -5, sit);
  if (running || crouching) {
    drawPlushTail(
      ctx,
      tailRootX, tailRootY,
      tailRootX - 11, tailRootY - 3 + wag * 4,
      tailRootX - 20, tailRootY - 6 - wag * 5,
      tailRootX - 24, tailRootY - 13 + wag * 4,
      PALETTE.coatMid, 9.5,
    );
  } else if (sit > 0.45) {
    drawPlushTail(
      ctx,
      tailRootX, tailRootY + 2,
      tailRootX - 15, tailRootY + 8,
      tailRootX - 19 + wag * 3, tailRootY - 8,
      tailRootX - 9 + wag * 4, tailRootY - 16,
      PALETTE.coatMid, 10,
    );
  } else {
    drawPlushTail(
      ctx,
      tailRootX, tailRootY,
      tailRootX - 12, tailRootY - 6,
      tailRootX - 17 + wag * 5, tailRootY - 22,
      tailRootX - 8 + wag * 6, tailRootY - 28,
      PALETTE.coatMid, 10,
    );
  }

  // 2. Far-side stubby little mochi paws (2.5D depth tint #dce5ec, rendered behind body)
  const pawSwing = (phase: number) => (moving ? Math.sin(phase) * (running ? 12 : 8.5) * speedRatio : 0);
  const pawLift = (phase: number) => (moving ? Math.max(0, Math.cos(phase)) * (running ? 9.5 : 6) * speedRatio : 0);
  const pawRot = (phase: number) => (moving ? -Math.sin(phase) * (running ? 0.55 : 0.38) * speedRatio : 0);

  const hindBaseX = bodyX - 12;
  const foreBaseX = bodyX + 14;
  const groundPawY = CAT_GROUND_Y - 5.5;

  if (sit < 0.65) {
    drawStubbyPaw(
      ctx,
      hindBaseX + 4 + pawSwing(stride + Math.PI * 0.5),
      groundPawY - pawLift(stride + Math.PI * 0.5),
      7.2, 6.2,
      pawRot(stride + Math.PI * 0.5),
      PALETTE.coatFar,
    );
  }
  drawStubbyPaw(
    ctx,
    foreBaseX + 3 + pawSwing(stride + Math.PI),
    groundPawY - pawLift(stride + Math.PI),
    7.2, 6.2,
    pawRot(stride + Math.PI),
    PALETTE.coatFar,
  );

  // 3. Plump Chubby White Mochi Body (seamless soft round bean shape)
  const bodyGrad = makeMochiGradient(ctx, bodyX, bodyY, Math.max(bodyRx, bodyRy));
  ctx.save();
  ctx.translate(bodyX, bodyY);
  ctx.rotate(running ? 0.08 : crouching ? 0.06 : 0);
  ctx.beginPath();
  ctx.ellipse(0, 0, bodyRx, bodyRy, 0, 0, Math.PI * 2);
  fillAndOutline(ctx, bodyGrad, 3.8);
  ctx.restore();

  // 4. Near-side stubby little white paws pattering cheerfully!
  if (sit > 0.55) {
    // Cozy tucked sitting paws
    drawStubbyPaw(ctx, bodyX - 6, groundPawY + 1, 8.2, 5.4, 0, PALETTE.coatTop);
    drawStubbyPaw(ctx, bodyX + 14, groundPawY + 1, 7.6, 5.2, 0.05, PALETTE.coatTop);
  } else if (crouching) {
    drawStubbyPaw(ctx, hindBaseX - 5, groundPawY + 1, 7.8, 5.6, -0.25, PALETTE.coatTop);
    drawStubbyPaw(ctx, foreBaseX + 6, groundPawY + 1, 7.8, 5.6, 0.25, PALETTE.coatTop);
  } else {
    drawStubbyPaw(
      ctx,
      hindBaseX - 1 + pawSwing(stride + Math.PI * 1.5),
      groundPawY - pawLift(stride + Math.PI * 1.5),
      7.6, 6.4,
      pawRot(stride + Math.PI * 1.5),
      PALETTE.coatTop,
    );
    drawStubbyPaw(
      ctx,
      foreBaseX - 1 + pawSwing(stride),
      groundPawY - pawLift(stride),
      7.6, 6.4,
      pawRot(stride),
      PALETTE.coatTop,
    );
  }

  // 5. Big Squishy Chibi 3/4-Side Head (stays super round & cute like 呆猫八条 — NO pointy dog snout!)
  const headX = bodyX + lerp(16, 11, sit) + (running ? 4 : 0) + (crouching ? 3 : 0);
  const headY = bodyY - lerp(26, 28, sit) + (moving ? Math.sin(stride * 2) * 1.2 : 0);
  const headRot = pose.headTilt + (running ? 0.08 : crouching ? 0.1 : 0);

  ctx.save();
  ctx.translate(headX, headY);
  ctx.rotate(headRot);

  // Cute short ears (flatten gently into 飞机耳 when running or blinking!)
  const airplane = running ? 0.42 : crouching ? 0.56 : 0;
  // Far ear (slightly forward-right on the 3/4 head)
  drawRoundedEar(ctx, 13.5, -18, 0.36 + airplane * 0.5 + earTwitchR * 0.28, 0.92, 0.92, true, PALETTE.coatMid);
  // Near ear (left-top on the 3/4 head)
  drawRoundedEar(ctx, -11.5, -18.5, -0.34 - airplane - earTwitchL * 0.32, 1.0, 1.0, true, PALETTE.coatTop);

  // Soft wide mochi bun head (wider across chubby cheeks, super huggable!)
  const headGrad = makeMochiGradient(ctx, 0, -2, 29);
  ctx.beginPath();
  ctx.moveTo(-25, 2);
  ctx.bezierCurveTo(-26, -16, -14, -24.5, 1, -24.5);
  ctx.bezierCurveTo(16, -24.5, 27, -15, 27.5, 1);
  ctx.bezierCurveTo(28.5, 14, 17, 22, 1, 22);
  ctx.bezierCurveTo(-16, 22, -25.5, 14.5, -25, 2);
  ctx.closePath();
  fillAndOutline(ctx, headGrad, 3.8);

  // Subtle neck-seam blend patch (makes head & body feel like one plush seamless mochi!)
  ctx.beginPath();
  ctx.ellipse(-6, 18.5, 11, 5, 0.15, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.coatMid;
  ctx.fill();

  // Expressive 呆猫八条 face shifted gently toward walking direction (+X) for true 3/4-side charm
  const eyeMode = greeting ? 'happy' : crouching ? 'shock' : sit > 0.7 ? 'sleepy' : 'normal';
  drawBlush(ctx, -2.5, 9.5, 6.2, 3.5, greeting || running);
  drawBlush(ctx, 21.5, 9.0, 4.8, 3.2, greeting || running);

  drawBatiaoEye(ctx, 0.5, 2.2, 5.1, blink, eyeMode);
  drawBatiaoEye(ctx, 18.2, 2.0, 4.7, blink, eyeMode);
  drawCuteMouth(ctx, 10.6, 5.2, 0.92, running || greeting);

  ctx.restore();
}

// =============================================================================
// 2. FRONT VIEW (Classic iconic 「呆猫八条」 chubby marshmallow front pose!)
// =============================================================================
function paintFrontCat(ctx: CanvasRenderingContext2D, pose: CatRigPose) {
  const { time, stride, speedRatio, sitBlend, blink, earTwitchL, earTwitchR, action, actionProgress } = pose;
  const moving = speedRatio > 0.04;
  const running = action === 'run';
  const crouching = action === 'blink-out';
  const landing = action === 'blink-in';
  const greeting = action === 'greet';

  const sit = moving || crouching || landing ? 0 : sitBlend;
  const breath = Math.sin(time * 2.8) * 1.4;
  const hop = moving ? Math.abs(Math.sin(stride)) * (running ? -7 : -4.2) : 0;
  const swayX = moving ? Math.sin(stride) * (running ? 3.2 : 2.0) : 0;
  const crouchDrop = crouching ? lerp(0, 11, actionProgress) : landing ? lerp(-10, 0, Math.min(1, actionProgress * 1.4)) : 0;
  const bodyY = lerp(84, 87, sit) + hop + breath * (1 - speedRatio * 0.5) + crouchDrop;

  // 1. Plump White Tail peeking playfully behind right hip
  const wag = Math.sin(time * (moving ? 6.2 : 2.5));
  const tailX = CAT_CENTER_X + 18 + swayX * 0.5;
  const tailY = bodyY + 11;
  drawPlushTail(
    ctx,
    tailX, tailY,
    tailX + 15, tailY + 4,
    tailX + 20 + wag * 5, tailY - 12,
    tailX + 12 + wag * 7, tailY - 22,
    PALETTE.coatFar, 9.8,
  );

  // 2. Cute Plump Mochi Body (soft pear/marshmallow silhouette)
  const bodyRx = lerp(24.5, 27.5, sit) + (crouching ? 3.5 : 0);
  const bodyRy = lerp(21.5, 22, sit) - (crouching ? 4 : 0);
  const bodyGrad = makeMochiGradient(ctx, CAT_CENTER_X + swayX * 0.6, bodyY, Math.max(bodyRx, bodyRy));

  ctx.beginPath();
  ctx.ellipse(CAT_CENTER_X + swayX * 0.6, bodyY, bodyRx, bodyRy, 0, 0, Math.PI * 2);
  fillAndOutline(ctx, bodyGrad, 3.8);

  // 3. Stubby Little Front Paws (alternating bouncy waddle / cozy tucked loaf / joyful raised paws on greet!)
  const leftLift = moving ? Math.max(0, Math.sin(stride)) * (running ? 8 : 5.5) : 0;
  const rightLift = moving ? Math.max(0, -Math.sin(stride)) * (running ? 8 : 5.5) : 0;
  const groundPawY = CAT_GROUND_Y - 5.5;

  if (greeting) {
    // Super cute BOTH stubby paws raised cheering!
    const wave = Math.sin(actionProgress * Math.PI * 4) * 0.25;
    drawStubbyPaw(ctx, CAT_CENTER_X - 18, bodyY - 5, 7.5, 5.8, -0.6 + wave, PALETTE.coatTop);
    drawStubbyPaw(ctx, CAT_CENTER_X + 18, bodyY - 5, 7.5, 5.8, 0.6 - wave, PALETTE.coatTop);
    // Seated bottom feet
    drawStubbyPaw(ctx, CAT_CENTER_X - 11, groundPawY, 7.8, 5.2, -0.1, PALETTE.coatTop);
    drawStubbyPaw(ctx, CAT_CENTER_X + 11, groundPawY, 7.8, 5.2, 0.1, PALETTE.coatTop);
  } else if (sit > 0.55) {
    // Iconic 揣手糯米团子 (tucked cozy loaf paws)
    drawStubbyPaw(ctx, CAT_CENTER_X - 9, bodyY + 12, 7.4, 5.2, 0.22, PALETTE.coatTop);
    drawStubbyPaw(ctx, CAT_CENTER_X + 9, bodyY + 12, 7.4, 5.2, -0.22, PALETTE.coatTop);
  } else {
    drawStubbyPaw(ctx, CAT_CENTER_X - 10 + swayX * 0.4, groundPawY - leftLift, 7.4, 6.0, leftLift > 1 ? -0.18 : 0, PALETTE.coatTop);
    drawStubbyPaw(ctx, CAT_CENTER_X + 10 + swayX * 0.4, groundPawY - rightLift, 7.4, 6.0, rightLift > 1 ? 0.18 : 0, PALETTE.coatTop);
  }

  // 4. Big Wide Squishy 「呆猫八条」 Head
  const headX = CAT_CENTER_X + swayX;
  const headY = bodyY - lerp(28, 26, sit) + (moving ? Math.sin(stride * 2) * 1.2 : 0);
  const tilt = pose.headTilt + (greeting ? Math.sin(actionProgress * Math.PI * 2) * 0.12 : swayX * 0.025);

  ctx.save();
  ctx.translate(headX, headY);
  ctx.rotate(tilt);

  // Cute short rounded ears (airplane ears during blink/run!)
  const airplane = running ? 0.35 : crouching ? 0.55 : 0;
  drawRoundedEar(ctx, -16.5, -18, -0.34 - airplane - earTwitchL * 0.32, 1, 1, true, PALETTE.coatTop);
  drawRoundedEar(ctx, 16.5, -18, 0.34 + airplane + earTwitchR * 0.32, 1, 1, true, PALETTE.coatTop);

  // Wide plump mochi bun face (chubby cheeks wider than forehead!)
  const headGrad = makeMochiGradient(ctx, 0, -2, 30);
  ctx.beginPath();
  ctx.moveTo(-26.5, 2);
  ctx.bezierCurveTo(-26.5, -16, -15, -24.5, 0, -24.5);
  ctx.bezierCurveTo(15, -24.5, 26.5, -16, 26.5, 2);
  ctx.bezierCurveTo(28, 14.5, 16.5, 22.5, 0, 22.5);
  ctx.bezierCurveTo(-16.5, 22.5, -28, 14.5, -26.5, 2);
  ctx.closePath();
  fillAndOutline(ctx, headGrad, 3.8);

  // Soft seamless chin blend over neck line
  ctx.beginPath();
  ctx.ellipse(0, 19.5, 13, 5, 0, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.coatMid;
  ctx.fill();

  // Iconic 「呆猫八条」 innocent wide-set eyes + rosy oval blushes + tiny ω mouth!
  const eyeMode = greeting ? 'happy' : crouching ? 'shock' : sit > 0.7 ? 'sleepy' : 'normal';
  drawBlush(ctx, -16.5, 9.0, 6.4, 3.6, greeting || running);
  drawBlush(ctx, 16.5, 9.0, 6.4, 3.6, greeting || running);

  drawBatiaoEye(ctx, -11.2, 2.2, 5.2, blink, eyeMode);
  drawBatiaoEye(ctx, 11.2, 2.2, 5.2, blink, eyeMode);
  drawCuteMouth(ctx, 0, 5.6, 0.96, greeting || running);

  ctx.restore();
}

// =============================================================================
// 3. BACK VIEW (Plump snowy mochi back + prominent wagging plush tail!)
// =============================================================================
function paintBackCat(ctx: CanvasRenderingContext2D, pose: CatRigPose) {
  const { time, stride, speedRatio, sitBlend, earTwitchL, earTwitchR, action, actionProgress } = pose;
  const moving = speedRatio > 0.04;
  const running = action === 'run';
  const crouching = action === 'blink-out';
  const landing = action === 'blink-in';

  const sit = moving || crouching || landing ? 0 : sitBlend;
  const breath = Math.sin(time * 2.8) * 1.4;
  const hop = moving ? Math.abs(Math.sin(stride)) * (running ? -7 : -4.2) : 0;
  const swayX = moving ? Math.sin(stride) * (running ? 3.2 : 2.0) : 0;
  const crouchDrop = crouching ? lerp(0, 11, actionProgress) : landing ? lerp(-10, 0, Math.min(1, actionProgress * 1.4)) : 0;
  const bodyY = lerp(84, 87, sit) + hop + breath * (1 - speedRatio * 0.5) + crouchDrop;

  // 1. Stubby little back paws alternating
  const leftLift = moving ? Math.max(0, Math.sin(stride)) * (running ? 8 : 5.5) : 0;
  const rightLift = moving ? Math.max(0, -Math.sin(stride)) * (running ? 8 : 5.5) : 0;
  const groundPawY = CAT_GROUND_Y - 5.5;

  drawStubbyPaw(ctx, CAT_CENTER_X - 10 + swayX * 0.4, groundPawY - leftLift, 7.4, 6.0, 0, PALETTE.coatMid);
  drawStubbyPaw(ctx, CAT_CENTER_X + 10 + swayX * 0.4, groundPawY - rightLift, 7.4, 6.0, 0, PALETTE.coatMid);

  // 2. Plump Snow-White Back Mochi Body
  const bodyRx = lerp(24.8, 27.8, sit) + (crouching ? 3.5 : 0);
  const bodyRy = lerp(21.5, 22, sit) - (crouching ? 4 : 0);
  const bodyGrad = makeMochiGradient(ctx, CAT_CENTER_X + swayX * 0.6, bodyY, Math.max(bodyRx, bodyRy));
  ctx.beginPath();
  ctx.ellipse(CAT_CENTER_X + swayX * 0.6, bodyY, bodyRx, bodyRy, 0, 0, Math.PI * 2);
  fillAndOutline(ctx, bodyGrad, 3.8);

  // 3. Round Back of Head & Rear Rounded Ears
  const headX = CAT_CENTER_X + swayX;
  const headY = bodyY - lerp(28, 26, sit) + (moving ? Math.sin(stride * 2) * 1.2 : 0);
  ctx.save();
  ctx.translate(headX, headY);
  ctx.rotate(pose.headTilt);

  const airplane = running ? 0.35 : crouching ? 0.55 : 0;
  drawRoundedEar(ctx, -16.5, -18, -0.34 - airplane - earTwitchL * 0.32, 1, 1, false, PALETTE.coatMid);
  drawRoundedEar(ctx, 16.5, -18, 0.34 + airplane + earTwitchR * 0.32, 1, 1, false, PALETTE.coatMid);

  const headGrad = makeMochiGradient(ctx, 0, -4, 30);
  ctx.beginPath();
  ctx.moveTo(-26.5, 2);
  ctx.bezierCurveTo(-26.5, -16, -15, -24.5, 0, -24.5);
  ctx.bezierCurveTo(15, -24.5, 26.5, -16, 26.5, 2);
  ctx.bezierCurveTo(28, 14.5, 16.5, 22.5, 0, 22.5);
  ctx.bezierCurveTo(-16.5, 22.5, -28, 14.5, -26.5, 2);
  ctx.closePath();
  fillAndOutline(ctx, headGrad, 3.8);
  ctx.restore();

  // 4. Prominent Plush Wagging White Tail in Foreground
  const wag = Math.sin(time * (running ? 11 : moving ? 6.5 : 2.6));
  const wag2 = Math.cos(time * (running ? 11 : moving ? 6.5 : 2.6) - 0.7);
  const rootX = CAT_CENTER_X + swayX * 0.5;
  const rootY = bodyY + 13;
  drawPlushTail(
    ctx,
    rootX, rootY,
    rootX + wag * 10, rootY - 6,
    rootX + wag2 * 16 + 4, rootY - (running ? 14 : 24),
    rootX + wag * 18 + 6, rootY - (running ? 20 : 34),
    PALETTE.coatTop, 10.2,
  );
}

export function renderCatRig(ctx: CanvasRenderingContext2D, pose: CatRigPose) {
  ctx.clearRect(0, 0, CAT_CANVAS_SIZE, CAT_CANVAS_SIZE);
  ctx.save();

  // Soft moonlight halo during blink
  if (pose.action === 'blink-out' || pose.action === 'blink-in') {
    const strength = pose.action === 'blink-out'
      ? 0.55 + 0.45 * pose.actionProgress
      : 1 - pose.actionProgress;
    const aura = ctx.createRadialGradient(CAT_CENTER_X, 76, 10, CAT_CENTER_X, 76, 52);
    aura.addColorStop(0, `rgba(176, 240, 224, ${(0.46 * strength).toFixed(3)})`);
    aura.addColorStop(1, 'rgba(176, 240, 224, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, CAT_CANVAS_SIZE, CAT_CANVAS_SIZE);
  }

  // Q-弹 marshmallow squash & stretch anchored on ground contact line!
  let sx = 1;
  let sy = 1;
  if (pose.action === 'blink-out') {
    sx = lerp(1, 1.28, pose.actionProgress);
    sy = lerp(1, 0.72, pose.actionProgress);
  } else if (pose.action === 'blink-in') {
    const t = pose.actionProgress;
    const wobble = Math.sin(t * Math.PI * 2.5) * (1 - t) * 0.26;
    sx = 1 - wobble;
    sy = 1 + wobble;
  } else if (pose.action === 'greet') {
    const pop = Math.sin(pose.actionProgress * Math.PI * 2) * 0.09;
    sx = 1 - pop * 0.55;
    sy = 1 + pop;
  } else if (pose.action === 'idle' || pose.action === 'sit') {
    const squish = Math.sin(pose.time * 2.8) * 0.025;
    sx = 1 + squish;
    sy = 1 - squish;
  }

  if (sx !== 1 || sy !== 1) {
    ctx.translate(CAT_CENTER_X, CAT_GROUND_Y);
    ctx.scale(sx, sy);
    ctx.translate(-CAT_CENTER_X, -CAT_GROUND_Y);
  }

  if (pose.view === 'side') paintSideCat(ctx, pose);
  else if (pose.view === 'north') paintBackCat(ctx, pose);
  else paintFrontCat(ctx, pose);

  ctx.restore();
}
