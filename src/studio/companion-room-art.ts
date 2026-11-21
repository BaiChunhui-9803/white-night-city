export const roomWidth = 192;
export const roomHeight = 128;

// The room and its props are laid out on a flat pixel grid. The floor is the walkable area.
export const floor = { left: 21, right: 171, top: 57, bottom: 115 };

export function paintCompanionRoom(ctx: CanvasRenderingContext2D) {
  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  rect(0, 0, roomWidth, roomHeight, '#0c151e');
  rect(5, 5, 182, 118, '#1d323b');
  rect(8, 7, 176, 44, '#172933');
  for (let x = 17; x < 180; x += 16) rect(x, 7, 1, 44, '#213640');
  rect(8, 49, 176, 2, '#426064');
  rect(8, 51, 176, 3, '#14242d');

  for (let y = 54; y < 120; y += 8) {
    rect(8, y, 176, 8, y % 16 === 6 ? '#233c43' : '#213941');
    rect(8, y + 7, 176, 1, '#182d36');
    for (let x = 8 + (y % 16 === 6 ? 12 : 0); x < 184; x += 24) {
      rect(x, y, 1, 7, '#1b3139');
      rect(x + 2, y + 2, Math.min(8, 182 - x), 1, '#2a444a');
    }
  }
  rect(5, 123, 182, 1, '#31484b');
  rect(8, 6, 176, 1, '#39525b');

  // A pixel city beyond the window.
  rect(58, 8, 76, 36, '#0e1c27');
  rect(61, 10, 70, 32, '#344e5b');
  rect(63, 12, 66, 27, '#152b42');
  rect(63, 29, 66, 10, '#263f50');
  rect(110, 15, 7, 7, '#d7d9bd');
  rect(109, 17, 9, 3, '#d7d9bd');
  rect(113, 14, 5, 6, '#152b42');
  for (const [x, y] of [[68, 16], [74, 24], [83, 15], [94, 21], [101, 16], [123, 25], [119, 13]]) rect(x, y, 1, 1, '#97b5b7');
  const heights = [7, 11, 5, 13, 8, 12, 6, 10, 13, 8, 7];
  for (const [index, height] of heights.entries()) {
    const x = 63 + index * 6;
    rect(x, 39 - height, 5, height, index % 2 ? '#142631' : '#1c3140');
    if (index % 3 !== 0) rect(x + 2, 42 - height, 1, 1, '#bba576');
    if (height >= 10) rect(x + 2, 45 - height, 1, 1, '#557d87');
  }
  rect(96, 11, 2, 29, '#344e5b');
  rect(59, 41, 74, 2, '#587077');
  for (const [x, y, w] of [[64, 55, 64], [68, 57, 56], [71, 59, 50], [76, 61, 40]]) rect(x, y, w, 1, '#304c54');

  // Cabinet, books, and a small terminal.
  rect(13, 20, 34, 29, '#0e2029');
  rect(14, 20, 32, 2, '#405758');
  rect(15, 22, 30, 24, '#294149');
  rect(17, 24, 26, 10, '#1b2b34');
  for (const [x, y, h, color] of [[18, 27, 7, '#69878a'], [21, 26, 8, '#78866e'], [24, 28, 6, '#946e56'], [27, 25, 9, '#67818c']] as const) {
    rect(x, y, 2, h, color);
  }
  rect(31, 28, 10, 5, '#476568');
  rect(17, 36, 25, 7, '#23353a');
  rect(26, 39, 7, 1, '#7a8e83');
  rect(145, 38, 31, 12, '#2c403e');
  rect(144, 38, 33, 2, '#6c7862');
  rect(150, 27, 13, 11, '#0c1921');
  rect(152, 29, 9, 6, '#246165');
  rect(153, 30, 6, 1, '#89c0ab');
  rect(153, 32, 3, 1, '#619b91');
  rect(155, 36, 3, 3, '#899588');
  rect(168, 33, 6, 5, '#655445');
  rect(167, 29, 8, 3, '#739173');
  rect(170, 25, 2, 9, '#5a805b');

  // Tiled rug with embroidered borders.
  rect(48, 72, 96, 28, '#182c35');
  rect(49, 71, 94, 27, '#3d5758');
  rect(51, 73, 90, 23, '#29444a');
  rect(53, 75, 86, 19, '#304d50');
  for (let x = 55; x < 139; x += 6) {
    rect(x, 75, 3, 1, '#6c8177');
    rect(x, 93, 3, 1, '#6c8177');
  }
  rect(92, 80, 8, 9, '#476863');
  rect(89, 83, 14, 3, '#58756c');

  // Floor cushions and the room exit.
  rect(15, 66, 13, 9, '#172731');
  rect(15, 65, 12, 7, '#4c5c62');
  rect(16, 66, 10, 1, '#627077');
  rect(164, 64, 10, 8, '#152933');
  rect(165, 63, 8, 6, '#637165');
  rect(84, 119, 24, 4, '#13232c');
  rect(87, 119, 18, 1, '#708279');
}
