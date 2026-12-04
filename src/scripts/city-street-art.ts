import type { ConstructionStage } from '../data/interiors';
import { streetHeight, streetWidth, type StreetPoint, type StreetSite } from '../lib/street-map';

const roads = [
  [[91, 344], [340, 344], [340, 291], [546, 291], [546, 331], [918, 331], [918, 330], [1500, 330]],
  [[114, 575], [380, 575], [380, 555], [914, 555], [914, 430], [1168, 430], [1168, 571], [1363, 571]],
  [[113, 344], [113, 786], [1483, 786], [1483, 658]],
  [[802, 109], [802, 310], [718, 310], [718, 555], [804, 555], [804, 788]],
  [[1490, 330], [1490, 489]],
  [[385, 575], [385, 608], [493, 608], [493, 786]],
] as const;

export const streetLamps: readonly (StreetPoint & { warm: boolean })[] = [
  { x: 150, y: 344, warm: true }, { x: 324, y: 345, warm: true }, { x: 345, y: 573, warm: true },
  { x: 523, y: 554, warm: true }, { x: 690, y: 576, warm: true }, { x: 802, y: 575, warm: true },
  { x: 871, y: 541, warm: false }, { x: 931, y: 330, warm: false }, { x: 1122, y: 330, warm: false },
  { x: 1159, y: 593, warm: false }, { x: 1363, y: 570, warm: false }, { x: 1417, y: 785, warm: false },
  { x: 1490, y: 445, warm: false }, { x: 1081, y: 787, warm: false },
];

const plantings = [[91, 257], [126, 378], [141, 606], [200, 713], [428, 718], [528, 780], [696, 707],
  [728, 230], [753, 184], [858, 192], [891, 232], [949, 197], [984, 245], [997, 376], [1094, 379],
  [1155, 490], [1236, 538], [1338, 524], [1422, 303], [1451, 284], [1530, 399], [1500, 729], [1375, 742], [1144, 795]] as const;

function path(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  points.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
}

function line(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[], color: string, width = 1) {
  path(ctx, points);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function fill(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[], color: string) {
  path(ctx, points);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, center: string) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, center);
  gradient.addColorStop(1, '#0000');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string, outline?: string) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  if (outline) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = outline;
    ctx.stroke();
  }
}

export const groundPadX = 480;
export const groundPadY = 360;

export function paintStreets(ctx: CanvasRenderingContext2D, padX = 0, padY = 0) {
  const totalW = streetWidth + padX * 2;
  const totalH = streetHeight + padY * 2;
  const shade = ctx.createLinearGradient(0, 0, totalW, totalH);
  shade.addColorStop(0, '#141f24');
  shade.addColorStop(.45, '#101b21');
  shade.addColorStop(1, '#0d1620');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, totalW, totalH);

  // Subtle ambient outer grid so non-16:9 fullscreen viewports stay richly textured with zero black bars
  if (padX > 0 || padY > 0) {
    ctx.strokeStyle = '#6c888c14';
    ctx.lineWidth = 1;
    for (let x = (padX % 64); x < totalW; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x + .5, 0);
      ctx.lineTo(x + .5, totalH);
      ctx.stroke();
    }
    for (let y = (padY % 64); y < totalH; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y + .5);
      ctx.lineTo(totalW, y + .5);
      ctx.stroke();
    }
  }

  ctx.save();
  ctx.translate(padX, padY);

  fill(ctx, [[55, 76], [631, 76], [723, 152], [700, 304], [695, 801], [55, 844]], '#243234');
  fill(ctx, [[928, 68], [1542, 68], [1558, 822], [984, 835], [919, 755], [937, 492]], '#1c2936');
  fill(ctx, [[650, 76], [927, 76], [916, 812], [755, 848], [655, 800], [733, 310]], '#18282c');
  glow(ctx, 335, 237, 455, '#c4b59426');
  glow(ctx, 1318, 557, 357, '#4a88a320');

  for (let y = 36; y < streetHeight - 20; y += 24) {
    for (let x = 32; x < streetWidth - 23; x += 24) {
      const light = (x * 7 + y * 3) % 9;
      ctx.fillStyle = light > 4 ? '#a0bfb313' : '#08111855';
      ctx.fillRect(x + (light * 2 % 9), y + (light * 7 % 8), light === 6 ? 2 : 1, 1);
    }
  }

  ctx.strokeStyle = '#75909355';
  ctx.lineWidth = 1;
  ctx.strokeRect(39.5, 58.5, streetWidth - 79, streetHeight - 121);
  ctx.setLineDash([5, 9]);
  ctx.strokeStyle = '#647b775e';
  ctx.strokeRect(49.5, 68.5, streetWidth - 99, streetHeight - 141);
  ctx.setLineDash([]);
  ctx.lineJoin = 'round';
  for (const road of roads) {
    line(ctx, road, '#5a736b5b', 39);
    line(ctx, road, '#102127', 37);
    line(ctx, road, '#1f3035', 29);
  }
  ctx.setLineDash([3, 11]);
  for (const road of roads) line(ctx, road, '#69847773');
  ctx.setLineDash([]);

  circle(ctx, 807, 555, 79, '#18292e', '#62796a');
  circle(ctx, 807, 555, 65, '#213638', '#789085');
  circle(ctx, 807, 555, 51, '#203136', '#607c76');
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    line(ctx, [[807 + 53 * Math.cos(angle), 555 + 53 * Math.sin(angle)], [807 + 64 * Math.cos(angle), 555 + 64 * Math.sin(angle)]], '#a8b1a0');
  }
  line(ctx, [[807, 512], [807, 597]], '#718a80');
  line(ctx, [[766, 555], [849, 555]], '#718a80');
  fill(ctx, [[807, 542], [820, 555], [807, 568], [794, 555]], '#99b9a66b');

  for (let i = 0; i < 9; i++) {
    const y = 654 + i * 12;
    line(ctx, [[747, y], [770, y], [770, y + 8], [750, y + 8]], '#7b947a55');
    line(ctx, [[866, y], [845, y], [845, y + 8], [865, y + 8]], '#7b947a55');
  }
  for (const [x, y] of [[797, 331], [384, 555], [917, 429], [1377, 786], [113, 766]]) {
    for (let step = -15; step <= 15; step += 5) {
      ctx.fillStyle = '#91aca356';
      ctx.fillRect(x + step, y - 10, 2, 20);
    }
  }

  for (const [i, [x, y]] of plantings.entries()) {
    const size = 10 + i % 4 * 3;
    circle(ctx, x + 4, y + 6, size + 1, '#07151d9a');
    circle(ctx, x, y, size, x < 800 ? '#314641' : '#223847', '#60807865');
    circle(ctx, x - 3, y - 4, size * .57, x < 800 ? '#445a4d' : '#2b4858');
    line(ctx, [[x - 4, y + 7], [x, y], [x + 3, y - 7]], '#76988f75');
  }
  for (const lamp of streetLamps) {
    glow(ctx, lamp.x, lamp.y, lamp.warm ? 53 : 48, lamp.warm ? '#e7c99155' : '#a9dbdc40');
    ctx.fillStyle = lamp.warm ? '#e8ce9a85' : '#a6cdcfa8';
    ctx.fillRect(lamp.x - 1, lamp.y - 4, 3, 7);
  }

  glow(ctx, 362, 606, 298, '#a6ac8a16');
  glow(ctx, 1250, 235, 303, '#6599941e');
  ctx.restore();
}

function stripes(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, color: string) {
  ctx.fillStyle = '#344146';
  ctx.fillRect(x, y, width, 6);
  ctx.fillStyle = color;
  for (let offset = 2; offset + 5 < width; offset += 10) {
    fill(ctx, [[x + offset, y], [x + offset + 5, y], [x + offset + 2, y + 6], [x + offset - 2, y + 6]], color);
  }
}

function instruments(ctx: CanvasRenderingContext2D, site: StreetSite, accent: string) {
  const { roof, width, height } = site;
  const cx = width / 2, cy = height / 2;
  const box = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = '#182a34';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#78928b';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + .5, y + .5, w - 1, h - 1);
  };
  if (roof === 'observatory' || roof === 'relay') {
    circle(ctx, cx, cy, 35, '#192c38', '#829e9b');
    circle(ctx, cx, cy, 28, '#334951', '#667f83');
    circle(ctx, cx, cy, 20, '#273946', accent);
    circle(ctx, cx, cy, 7, accent);
    line(ctx, [[cx - 38, cy], [cx + 38, cy]], '#8ca4a093');
    line(ctx, [[cx, cy - 38], [cx, cy + 38]], '#8ca4a093');
    if (roof === 'relay') line(ctx, [[cx, cy], [cx + 22, cy - 31], [cx + 33, cy - 31]], '#cde2cf', 2);
  } else if (roof === 'station') {
    box(24, 26, width - 48, height - 53);
    for (let i = 1; i <= 3; i++) {
      const y = 27 + (height - 53) * i / 4;
      line(ctx, [[31, y], [width * .43, y], [width * .57, y - 12], [width - 27, y - 12]], accent, 2);
    }
    circle(ctx, cx, height - 22, 4, accent);
  } else if (roof === 'house' || roof === 'lantern') {
    fill(ctx, [[19, cy], [cx, 17], [width - 19, cy], [cx, height - 17]], '#324652');
    line(ctx, [[20, cy], [cx, 17], [width - 20, cy], [cx, height - 17], [20, cy]], '#879c9a');
    line(ctx, [[cx, 20], [cx, height - 20]], accent, 2);
    if (roof === 'lantern') {
      glow(ctx, cx, cy, 35, '#e4b77b75');
      box(cx - 16, cy - 13, 32, 26);
      circle(ctx, cx, cy, 5, accent);
    }
  } else if (roof === 'gallery' || roof === 'library') {
    for (let row = 0; row < 3; row++) {
      const y = 22 + row * ((height - 34) / 3);
      box(19, y, width - 38, 13);
      line(ctx, [[26, y + 7], [width - 27, y + 7]], accent, 2);
      for (let x = 34; x < width - 22; x += 19) line(ctx, [[x, y + 1], [x, y + 12]], '#649595');
    }
  } else {
    for (let i = 0; i < 2; i++) {
      const x = 23 + i * (width / 2 - 8);
      box(x, 23, width / 2 - 30, height - 49);
      for (let y = 30; y < height - 29; y += 9) line(ctx, [[x + 5, y], [x + width / 2 - 37, y]],
        y % 3 ? '#8ca59d' : accent);
    }
    if (roof === 'archive') line(ctx, [[cx - 12, 18], [cx + 13, 18], [cx + 13, height - 21], [cx - 9, height - 21]], accent, 2);
    if (roof === 'lab') line(ctx, [[cx, 18], [cx, height - 19], [width - 18, height - 19]], accent, 2);
    if (roof === 'workshop') circle(ctx, cx, height - 18, 4, accent);
  }
}

export const roofMargin = 16;
export function paintRoof(ctx: CanvasRenderingContext2D, site: StreetSite, stage: ConstructionStage) {
  const { width: w, height: h } = site;
  const warm = site.x < 750;
  const planned = stage === 'planned';
  const construction = stage === 'construction';
  const accent = construction ? '#e8be75' : warm ? '#b7c7aa' : '#99b8ca';
  ctx.save();
  ctx.translate(roofMargin, roofMargin);
  ctx.fillStyle = '#060d15a8';
  ctx.fillRect(7, 9, w + 3, h + 4);
  ctx.fillStyle = planned ? '#243940de' : '#344a4b';
  ctx.fillRect(-5, -5, w + 10, h + 10);
  ctx.lineWidth = 1;
  ctx.strokeStyle = planned ? '#8c9c8f90' : '#86a599';
  ctx.setLineDash(planned ? [5, 5] : []);
  ctx.strokeRect(-5.5, -5.5, w + 11, h + 11);
  ctx.setLineDash([]);
  const roof = ctx.createLinearGradient(0, 0, w, h);
  roof.addColorStop(0, warm ? '#51625b' : '#354d5c');
  roof.addColorStop(1, warm ? '#334746' : '#223743');
  ctx.globalAlpha = planned ? .55 : 1;
  ctx.fillStyle = roof;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = accent;
  ctx.strokeRect(.5, .5, w - 1, h - 1);
  ctx.strokeStyle = '#bdc9b832';
  ctx.strokeRect(6.5, 6.5, w - 13, h - 13);
  instruments(ctx, site, accent);
  ctx.globalAlpha = 1;

  if (planned) {
    for (const [x, y, dx, dy] of [[9, 9, 1, 1], [w - 9, 9, -1, 1], [9, h - 9, 1, -1], [w - 9, h - 9, -1, -1]]) {
      line(ctx, [[x, y + 12 * dy], [x, y], [x + 12 * dx, y]], '#b1c0b5b8', 1);
    }
  }
  if (construction) {
    stripes(ctx, -3, h - 2, w * .33, '#d5ad73');
    stripes(ctx, w * .73, h - 2, w * .29, '#d5ad73');
    fill(ctx, [[w - 9, 5], [w + 4, 26], [w - 22, 26]], '#eac37b');
    line(ctx, [[w - 9, 12], [w - 9, 18]], '#354145', 2);
    line(ctx, [[w - 9, 21], [w - 9, 23]], '#354145', 2);
  }
  ctx.fillStyle = '#142229';
  ctx.fillRect(w / 2 - 15, h - 8, 30, 18);
  ctx.strokeStyle = accent;
  ctx.strokeRect(w / 2 - 14.5, h - 7.5, 29, 17);
  line(ctx, [[w / 2 - 11, h + 10], [w / 2 + 11, h + 10]], accent, 2);
  ctx.restore();
}
