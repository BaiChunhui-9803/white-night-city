import type { CompanionStage } from '../data/companion';

export const spriteSize = 24;
export const looks = ['south', 'north', 'east'] as const;
export type CatLook = typeof looks[number];
export const catStages = ['kitten', 'young', 'adult'] as const satisfies readonly CompanionStage[];

const sprites: Record<CatLook, string[]> = {
  south: [
    '....##......##.......',
    '...#fs#....#sf#......',
    '...#fp######pf#......',
    '...#ffffffffff#......',
    '...#ffffffwwff#......',
    '..#fwwwwwwwwwwf#.....',
    '..#fwOwwwwOwwwf#.....',
    '..#fwewwwewwwwf#.....',
    '..#ffwwwpwwwfff#.....',
    '...#ffwwwwwff##..#...',
    '....##ffffff#...#f#..',
    '.....#cccccc#...#s#..',
    '....#sffffffs#..#s#..',
    '....#fffffffff##s#...',
    '....#ffffsffffss#....',
    '.....#ff#s#ff###.....',
    '.....#ff#.#ff#.......',
    '.....###..###........',
  ],
  north: [
    '....##......##.......',
    '...#ff#....#ff#......',
    '...#f########f#......',
    '...#ffffffffff#......',
    '...#fwwwffffff#......',
    '..#ffwwwwffffff#.....',
    '..#fwwwwffffffs#.....',
    '..#fffffffffsss#.....',
    '...#ffffffffss#......',
    '....#fffffff##.......',
    '.....#cccccc#....##..',
    '....#fffffffs#..#fs#.',
    '....#ffffffffs##ss#..',
    '....#fffffffffsss#...',
    '.....#ffsssff####....',
    '.....#ff#.#ff#.......',
    '.....###..###........',
  ],
  east: [
    '............##...##..',
    '...........#fs#.#f#..',
    '...........#fp###p#..',
    '...........#ffffff#..',
    '..........#fwwwwwf#..',
    '.........#fwwwwOwwf#.',
    '...#.....#fwwwwewwf#.',
    '..#s#.....#fwwwwwp#..',
    '..#f#.....#ffwwwwf#..',
    '..#f#.....#cffw###...',
    '..#f#...###ccf#......',
    '...#f###ffffcfs#.....',
    '....#ffffffffffs#....',
    '.....#ffffwffffs#....',
    '.....#fffffffffs#....',
    '.....#ffs####fs#.....',
    '......#ff#..#ff#.....',
    '......###...###......',
  ],
};

const colors: Record<string, string> = {
  '#': '#152530', O: '#273132', e: '#ab8d56', w: '#f5eed6',
  f: '#d6d6c0', s: '#8ea49f', p: '#bf8d86',
};
const collars = { kitten: colors.f, young: '#76b6a4', adult: '#d4ad69' };

export const catFrames = ['rest', 'blink', 'step-a', 'step-b', 'hello'] as const;

export function paintCat(ctx: CanvasRenderingContext2D, left: number, top: number, look: CatLook,
  stage: CompanionStage, frame: typeof catFrames[number]) {
  const rows = sprites[look];
  const stepping = frame === 'step-a' || frame === 'step-b';
  const stepPivot = look === 'east' ? 11 : 10;
  for (const [y, row] of rows.entries()) {
    for (const [x, pixel] of [...row].entries()) {
      if (pixel === '.') continue;
      const leg = y === rows.length - 1 && (x < stepPivot) === (frame === 'step-a');
      if (stepping && leg) continue;
      const greetingLift = frame === 'hello' ? -1 : 0;
      const closedEye = pixel === 'e' && (frame === 'blink' || frame === 'hello');
      ctx.fillStyle = closedEye ? colors.O : pixel === 'c' ? collars[stage] : colors[pixel];
      ctx.fillRect(left + x + 1, top + y + spriteSize - rows.length - 1 + greetingLift, 1, 1);
    }
  }
}
