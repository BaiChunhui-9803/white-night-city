// Original, code-native 2D scenery. Day and night share a horizon and a single focal point.
function tower(x: number, ground: number, width: number, height: number, variant = 0) {
  const roof = ground - height;
  const crown = variant % 3 === 0
    ? `M${x} ${ground}V${roof + 18}h${width * .2}V${roof}h${width * .6}v18h${width * .2}V${ground}Z`
    : `M${x} ${ground}V${roof + 12}l${width * .18}-12h${width * .64}l${width * .18} 12V${ground}Z`;
  const windows = Array.from({ length: Math.max(2, Math.floor(height / 23) - 1) }, (_, row) => {
    const yy = roof + 32 + row * 23;
    return Array.from({ length: Math.max(1, Math.floor(width / 24)) }, (_, col) => `<rect x="${x + 11 + col * 24}" y="${yy}" width="3" height="9" fill="var(--window)" opacity="${(row + col + variant) % 4 === 0 ? '.7' : '.16'}"/>`).join('');
  }).join('');
  return `<g><path d="${crown}" fill="var(--building-front)" stroke="var(--architecture-line)" stroke-width=".8"/><path d="M${x + width * .14} ${roof + 23}V${ground}m${width * .72} 0V${roof + 23}" fill="none" stroke="var(--architecture-line)" stroke-width=".6" opacity=".45"/>${windows}<path d="M${x - 8} ${ground}h${width + 16}" stroke="var(--architecture-line)" stroke-width="1.2"/></g>`;
}

function branch(x: number, y: number, length: number, angle: number, width: number, depth: number): string {
  const endX = x + Math.sin(angle) * length;
  const endY = y - Math.cos(angle) * length;
  const path = `<path d="M${x.toFixed(1)} ${y.toFixed(1)}Q${(x + Math.sin(angle + .11) * length * .48).toFixed(1)} ${(y - Math.cos(angle) * length * .52).toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}" fill="none" stroke="var(--branch)" stroke-width="${width.toFixed(2)}" stroke-linecap="round"/>`;
  if (!depth) return path;
  return path + branch(endX, endY, length * .73, angle - .46, Math.max(.65, width * .64), depth - 1)
    + branch(endX, endY, length * .66, angle + .61, Math.max(.65, width * .6), depth - 1);
}

const distantCity = Array.from({ length: 52 }, (_, index) => {
  const x = index * 33 - 20;
  const height = 32 + ((index * 37 + 29) % 130);
  return `<path d="M${x} 680v-${height}h${18 + index % 4 * 4}v${height}Z"/>`;
}).join('');
const stars = Array.from({ length: 72 }, (_, index) => `<circle cx="${(index * 137 + 61) % 1600}" cy="${(index * 73 + 40) % 490}" r="${index % 7 === 0 ? '1.1' : '.6'}" opacity="${.15 + index % 5 * .08}"/>`).join('');
const groundLines = Array.from({ length: 23 }, (_, index) => {
  const y = 780 + index * 12;
  const start = ((index * 107) % 1600) - 100;
  return `<path d="M${start} ${y}h${120 + index % 5 * 57}m${92 + index % 4 * 57} 0h${180 + index % 3 * 69}"/>`;
}).join('');

export const worldArtwork = `
<defs>
  <linearGradient id="world-sky" x2="0" y2="1"><stop stop-color="var(--sky-top)"/><stop offset=".64" stop-color="var(--sky-bottom)"/><stop offset="1" stop-color="var(--horizon)"/></linearGradient>
  <linearGradient id="world-fog" x2="0" y2="1"><stop stop-color="var(--fog)" stop-opacity="0"/><stop offset=".7" stop-color="var(--fog)" stop-opacity=".23"/><stop offset="1" stop-color="var(--fog)" stop-opacity="0"/></linearGradient>
  <radialGradient id="candle-halo"><stop stop-color="#dfb67b" stop-opacity=".24"/><stop offset=".45" stop-color="#c18a48" stop-opacity=".07"/><stop offset="1" stop-color="#b4834a" stop-opacity="0"/></radialGradient>
  <linearGradient id="wax" x2="1" y2="0"><stop stop-color="#73766f"/><stop offset=".31" stop-color="#d2d0b8"/><stop offset=".65" stop-color="#ddd9bd"/><stop offset="1" stop-color="#74786f"/></linearGradient>
  <linearGradient id="flame" x2=".4" y2="1"><stop stop-color="#fff6d2"/><stop offset=".45" stop-color="#e8c68c"/><stop offset="1" stop-color="#a16d3f" stop-opacity=".35"/></linearGradient>
  <linearGradient id="foreground-fade" x2="0" y2="1"><stop stop-color="var(--ground)" stop-opacity="0"/><stop offset="1" stop-color="var(--ground)"/></linearGradient>
  <filter id="world-grain"><feTurbulence type="fractalNoise" baseFrequency=".74" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
  <filter id="soft-fire"><feGaussianBlur stdDeviation="2.5"/></filter>
</defs>
<rect width="1600" height="1000" fill="url(#world-sky)"/>
<g class="night-sky" fill="#b8c9ce">${stars}</g>
<g class="celestial-disc"><circle cx="1105" cy="333" r="208" fill="var(--disc-fill)" stroke="var(--disc-line)" stroke-width=".65"/><circle cx="1105" cy="333" r="218" fill="none" stroke="var(--disc-line)" stroke-width=".4" opacity=".24"/><path d="M1105 96v26m0 422v26M868 333h25m425 0h25" stroke="var(--disc-line)" stroke-width=".65" opacity=".5"/></g>
<path d="m0 617 100-43 60 19 127-52 68 11 130-83 73 28 130-41 93 73 99-9 119 63 115-17 82 28 106-56 80 39 100-31 88 47v140H0Z" fill="var(--mountain)" opacity=".45"/>
<g fill="var(--distant-city)" opacity=".75">${distantCity}</g>
<g class="distant-threads" fill="none" stroke="var(--architecture-line)" opacity=".3"><path d="M90 642Q300 675 470 574M470 574q290 123 550 49m0 0q228 71 462-45" stroke-width=".8"/><path d="M470 573v-43m550 94v-35m462-12v-42" stroke-width="2"/></g>
<rect y="490" width="1600" height="280" fill="url(#world-fog)"/>
<path d="M0 742 117 728h106l17 11h136l40-17h174l31 20h145l42-13h183l40 13h156l19-13h131l36 19h132v252H0Z" fill="var(--ground)"/>
<g class="city-structures">
  ${tower(154, 769, 115, 149, 1)}
  <g>${tower(454, 727, 93, 240, 2)}<path d="M488 484v-42h25v42m-12-42v-37m-19 55h38" fill="none" stroke="var(--architecture-line)" stroke-width="1.2"/><circle cx="501" cy="405" r="3" fill="var(--window)" opacity=".6"/></g>
  ${tower(727, 790, 123, 125, 3)}
  <g>${tower(979, 729, 115, 276, 4)}<path d="M988 450 1037 411l48 39m-49-39v-27" fill="none" stroke="var(--architecture-line)" stroke-width="1"/><path d="M1012 490v180m50-180v180" stroke="var(--architecture-line)" opacity=".4"/></g>
  ${tower(1213, 785, 95, 158, 0)}
  <g>${tower(1433, 733, 92, 215, 1)}<path d="M1450 517v-45h57v45m-28-45v-58" fill="none" stroke="var(--architecture-line)" stroke-width="1"/><circle cx="1479" cy="414" r="8" fill="none" stroke="var(--architecture-line)" stroke-width=".8"/></g>
</g>
<g stroke="var(--architecture-line)" fill="none" opacity=".36"><path d="M0 800h1600M0 806h1600M320 806v-50h48v50m962 0v-57h39v57M0 869h710m-710 6h710m475-10h415m-415 6h415" stroke-width="1"/>${groundLines}</g>
<g class="day-motif">
  <ellipse cx="1122" cy="857" rx="173" ry="13" fill="var(--branch)" opacity=".1"/>
  <path d="M1094 850q26-101 18-175l13-51 10 67q-14 94 3 159Z" fill="var(--branch)"/>
  ${branch(1121, 693, 153, -.035, 15, 6)}
  <path d="M1120 815q-39 11-73 45m81-40q41 15 75 43m-86-22-9 36m16-34 25 29" fill="none" stroke="var(--branch)" stroke-width="2"/>
  <g fill="var(--branch)" opacity=".5"><path d="m1016 825 11 1-7 3Zm184-61 9 3-8 2Zm-250-97 8-1-5 5Z"/></g>
</g>
<g class="night-motif">
  <circle cx="1121" cy="460" r="206" fill="url(#candle-halo)"/>
  <ellipse cx="1121" cy="862" rx="145" ry="16" fill="#000" opacity=".23"/>
  <path d="M991 843q130-27 260 0l-12 18q-118 25-236 0Z" fill="#182026" stroke="#77807c" stroke-width=".7"/>
  <path d="M1013 837q109-19 216 0m-203 8q96-15 189 0" fill="none" stroke="#9b9e8d" stroke-width=".6" opacity=".6"/>
  <path d="M1070 813q51 12 102 0l-15 20h-72Z" fill="#1d262b" stroke="#8b9186" stroke-width=".9"/>
  <path d="M1085 544q12-15 25-9l13-2 13 8 20 2 3 271q-37 13-74 0Z" fill="url(#wax)" stroke="#b6b8a3" stroke-width=".6"/>
  <path d="M1085 546q8-8 12 8v44q4 17 10 1v-27q4-20 11-9v90q6 18 11-1v-99q4-15 9-1v33q4 17 9-1v-30" fill="none" stroke="#e0ddc1" stroke-width="4" stroke-linecap="round" opacity=".65"/>
  <path d="M1098 696v95m38-115v115m13-128v123" stroke="#5a645f" stroke-width=".65" opacity=".3"/>
  <ellipse cx="1121" cy="544" rx="34" ry="8" fill="#b9b69b"/><ellipse cx="1121" cy="542" rx="16" ry="4.2" fill="#4b514b"/>
  <path d="M1121 541q-4-12 1-23" fill="none" stroke="#201f1c" stroke-width="2.5"/>
  <g class="candle-flame"><path d="M1122 522c-50-32-27-84-5-123-2 38 30 45 26 76-1 23-11 40-21 47Z" fill="url(#flame)"/><path d="M1121 518c-18-22-10-44 0-68 1 23 18 39 0 68Z" fill="#fff6d2" opacity=".85"/><path d="M1120 520c-29-30-10-67-3-84" fill="none" stroke="#f5d599" stroke-width="5" filter="url(#soft-fire)" opacity=".45"/></g>
  <g class="ember ember-one" fill="#d0a169"><circle cx="1167" cy="381" r="1.3"/><circle cx="1086" cy="416" r=".8"/></g><g class="ember ember-two" fill="#d0a169"><circle cx="1146" cy="312" r=".8"/><circle cx="1069" cy="368" r="1"/></g>
</g>
<rect y="857" width="1600" height="143" fill="url(#foreground-fade)"/>
<g class="rain-lines" stroke="var(--rain)" opacity=".12" stroke-width=".6"><path d="m240 150-12 33m171-121-10 29m240 62-12 35m141-22-9 29m550-73-12 34m183 39-9 29m-993-9-12 35m-286 91-10 28m655-42-10 29m332-48-12 36"/></g>
<rect width="1600" height="1000" filter="url(#world-grain)" opacity=".045" style="mix-blend-mode:soft-light"/>
`;
