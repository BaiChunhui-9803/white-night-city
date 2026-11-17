export const moonPhases = [
  { value: .5, label: 'FULL MOON' },
  { value: .66, label: 'WANING GIBBOUS' },
  { value: .83, label: 'WANING CRESCENT' },
  { value: 0, label: 'NEW MOON' },
  { value: .17, label: 'WAXING CRESCENT' },
  { value: .33, label: 'WAXING GIBBOUS' },
];

export const candleHeights = [156, 137, 116, 96, 77, 58];

export function moonArtwork(index: number) {
  const { value } = moonPhases[index];
  const phase = value > .5 ? 1 - value : value;
  const terminator = Math.cos(phase * Math.PI * 2);
  const radius = 71;
  const rx = Math.max(.01, Math.abs(terminator) * radius);
  const light = `M0 -${radius}A${radius} ${radius} 0 0 1 0 ${radius}A${rx.toFixed(3)} ${radius} 0 0 ${terminator >= 0 ? 0 : 1} 0 -${radius}Z`;
  const texture = [
    [-32, -24, 16, 12], [28, 19, 23, 17], [2, -43, 10, 12], [-12, 35, 14, 9],
    [43, -18, 9, 13], [-46, 20, 9, 7], [8, 4, 8, 6], [-20, -4, 6, 5],
  ].map(([x, y, w, h], i) => `<ellipse cx="${x}" cy="${y}" rx="${w}" ry="${h}" fill="${i % 2 ? '#879199' : '#4e5964'}" opacity="${i % 2 ? '.07' : '.1'}"/><ellipse cx="${x + 1}" cy="${y + 1}" rx="${w * .71}" ry="${h * .65}" fill="none" stroke="#e7e8df" stroke-width=".6" opacity=".16"/>`).join('');
  return `<svg viewBox="0 0 190 210" class="celestial-object moon-object" aria-hidden="true"><defs><radialGradient id="moon-dark-${index}" cx="31%" cy="24%" r="82%"><stop stop-color="#313d48"/><stop offset=".65" stop-color="#151e28"/><stop offset="1" stop-color="#070d15"/></radialGradient><radialGradient id="moon-lit-${index}" cx="28%" cy="24%" r="90%"><stop stop-color="#eef0e8"/><stop offset=".48" stop-color="#c5ced0"/><stop offset="1" stop-color="#667784"/></radialGradient><filter id="moon-grain-${index}"><feTurbulence type="fractalNoise" baseFrequency=".16" numOctaves="4" seed="19" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><clipPath id="moon-phase-${index}"><path d="${light}"/></clipPath></defs><ellipse cx="95" cy="194" rx="49" ry="5" fill="var(--orbit-shadow)" opacity=".35"/><g transform="translate(95 99) ${value > .5 ? 'scale(-1 1)' : ''}"><circle r="71" fill="url(#moon-dark-${index})" stroke="#7e909c" stroke-opacity=".37" stroke-width=".7"/><path d="${light}" fill="url(#moon-lit-${index})"/><g clip-path="url(#moon-phase-${index})"><path d="M-56-31Q-20-49-12-17T23 3Q48 16 38 39T-2 51Q-28 32-35 7T-56-31Z" fill="#46545e" opacity=".1"/>${texture}<rect x="-72" y="-72" width="144" height="144" filter="url(#moon-grain-${index})" opacity=".2" style="mix-blend-mode:multiply"/></g><path d="M-48-52a71 71 0 0 1 94 0" fill="none" stroke="#e3edf1" stroke-opacity=".19" stroke-width=".8"/><circle r="71" fill="none" stroke="#b6c7ce" stroke-opacity=".2" stroke-width=".55"/></g><path d="M87 187h16m-8-4v8" stroke="var(--orbit-annotation)" stroke-width=".6" opacity=".5"/></svg>`;
}

export function candleArtwork(index: number) {
  const height = candleHeights[index];
  const top = 182 - height;
  return `<svg viewBox="0 -30 190 240" class="celestial-object candle-object" aria-hidden="true"><defs><linearGradient id="orbit-wax-${index}"><stop stop-color="#59676e"/><stop offset=".3" stop-color="#d9d9ca"/><stop offset=".56" stop-color="#f0edda"/><stop offset=".81" stop-color="#b6beb9"/><stop offset="1" stop-color="#5d6c73"/></linearGradient><radialGradient id="orbit-glow-${index}"><stop stop-color="#d9b77a" stop-opacity=".23"/><stop offset="1" stop-color="#d9b77a" stop-opacity="0"/></radialGradient><linearGradient id="orbit-fire-${index}" x2=".3" y2="1"><stop stop-color="#fff1c9"/><stop offset=".55" stop-color="#d4b27d"/><stop offset="1" stop-color="#8a6945" stop-opacity=".45"/></linearGradient></defs><ellipse cx="95" cy="192" rx="49" ry="5" fill="var(--orbit-shadow)" opacity=".35"/><path d="M62 181q33-7 66 0l-5 9q-28 7-56 0Z" fill="#202d36" stroke="#a2afb0" stroke-width=".6"/><path d="M74 ${top}q20-8 42 0v${height}q-22 9-42 0Z" fill="url(#orbit-wax-${index})" stroke="#9faeb1" stroke-width=".5"/><path d="M78 ${top + 3}v${Math.min(27, height * .4)}q3 8 5 0v-${Math.min(14, height * .2)}m10-${Math.min(13, height * .2)}v${Math.min(41, height * .6)}q3 7 5 0v-${Math.min(26, height * .4)}m10-${Math.min(14, height * .2)}v${Math.min(21, height * .3)}" fill="none" stroke="#f1edcf" stroke-width="2" stroke-linecap="round" opacity=".6"/><ellipse cx="95" cy="${top}" rx="21" ry="4.8" fill="#c3c6b5"/><ellipse cx="95" cy="${top - .5}" rx="7" ry="2" fill="#4f5b59"/><circle cx="95" cy="${top - 23}" r="42" fill="url(#orbit-glow-${index})"/><path d="M95 ${top - 2}v-9" stroke="#292b26" stroke-width="1.5"/><g class="orbit-flame" style="transform-origin:95px ${top - 8}px"><path d="M95 ${top - 9}c-17-11-9-27-2-40 1 16 15 22 8 34Z" fill="url(#orbit-fire-${index})"/><path d="M95 ${top - 10}c-5-7-4-13 0-20 0 9 5 12 0 20Z" fill="#fff8da" opacity=".85"/></g><path d="M87 199h16" stroke="var(--orbit-annotation)" stroke-width=".6" opacity=".5"/></svg>`;
}
