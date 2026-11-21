import type { CityRecord } from '../data/interiors';
import { BLOCK_ROWS, CITY_HEIGHT, CITY_WIDTH, DOOR_STEP, SPOTLIGHT_Y, STREET_LINKS, beamLeftAt, seamAt, type BuildingSite } from './city-layout';

const xml = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);

const beam = 'M' + beamLeftAt(SPOTLIGHT_Y) + ' ' + SPOTLIGHT_Y + 'H' + seamAt(SPOTLIGHT_Y)
  + 'L' + seamAt(CITY_HEIGHT) + ' ' + CITY_HEIGHT + 'H' + beamLeftAt(CITY_HEIGHT) + 'Z';
const [rearStreet, frontStreet] = BLOCK_ROWS.map((y) => y + DOOR_STEP);

export const cityDefs = `
<filter id="penumbra" filterUnits="userSpaceOnUse" x="-180" y="-92" width="1960" height="1040" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="11"/></filter>
<filter id="light-scatter" filterUnits="userSpaceOnUse" x="-180" y="-110" width="1960" height="1080" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="37"/></filter>
<filter id="neon-halo" x="-25%" y="-80%" width="150%" height="260%" color-interpolation-filters="sRGB">
  <feMorphology operator="dilate" radius="1.5"/><feGaussianBlur stdDeviation="5.5"/>
  <feComponentTransfer><feFuncA type="linear" slope="1.6"/></feComponentTransfer>
  <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
</filter>
<pattern id="neon-grid" width="12" height="12" patternUnits="userSpaceOnUse">
  <rect width="4" height="4" rx=".7" fill="#53697a" opacity=".18"/>
</pattern>
<linearGradient id="neon-sky-fade" gradientUnits="userSpaceOnUse" x2="0" y2="410">
  <stop stop-color="white" stop-opacity=".35"/><stop offset=".19" stop-color="white"/>
  <stop offset=".77" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/>
</linearGradient>
<mask id="neon-sky-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="${CITY_WIDTH}" height="410" style="mask-type: alpha">
  <rect width="${CITY_WIDTH}" height="410" fill="url(#neon-sky-fade)"/>
</mask>
<linearGradient id="spotlight-air" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="-15" y2="900">
  <stop stop-color="#fff1cc" stop-opacity=".27"/><stop offset=".15" stop-color="#faf1dc" stop-opacity=".76"/><stop offset=".43" stop-color="#d7ded9" stop-opacity=".87"/><stop offset=".69" stop-color="#c9d8d2" stop-opacity=".73"/><stop offset=".82" stop-color="#9aaea9" stop-opacity=".48"/><stop offset="1" stop-color="#a4bcb8" stop-opacity="0"/>
</linearGradient>
<linearGradient id="city-opening-edge" x2="0" y2="100%">
  <stop offset=".82" stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/>
</linearGradient>
<mask id="city-opening-light" maskUnits="userSpaceOnUse" x="-180" y="-48" width="1960" height="1224" style="mask-type: alpha">
  <rect class="city-opening-aperture" x="-180" y="-48" width="1960" height="1224" fill="url(#city-opening-edge)"/>
</mask>
<mask id="spotlight-reflection" maskUnits="userSpaceOnUse" x="-120" y="-48" width="1840" height="974" style="mask-type: alpha">
  <g class="city-opening-beam"><path d="${beam}" fill="#fff" filter="url(#penumbra)"/></g>
</mask>
<linearGradient id="city-light-face" x2="0%" y2="100%"><stop stop-color="#d6ded1"/><stop offset="1" stop-color="#9badad"/></linearGradient>
<linearGradient id="city-dark-face" x2="0%" y2="100%"><stop stop-color="#22313f"/><stop offset="1" stop-color="#101922"/></linearGradient>
<radialGradient id="sky-haze"><stop class="horizon-colour" stop-color="#587b89" stop-opacity=".26"/><stop offset="1" stop-color="#4a597a" stop-opacity="0"/></radialGradient>
<radialGradient id="stage-pool"><stop stop-color="#fff1d3" stop-opacity=".51"/><stop offset="1" stop-color="#fdf8e6" stop-opacity="0"/></radialGradient>
<pattern id="workzone-stripes" width="14" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-27)">
  <rect width="14" height="8" fill="#deddd0"/><rect width="7" height="8" fill="#a7645c"/>
</pattern>
<linearGradient id="door-glow" x2="0%" y2="100%"><stop stop-color="#bbaa86" stop-opacity=".43"/><stop offset="1" stop-color="#bbaa86" stop-opacity="0"/></linearGradient>`;

const stars = Array.from({ length: 132 }, (_, index) => {
  const x = (index * 179 + 31) % CITY_WIDTH;
  const y = (index * 61 + 39) % 410 + 22;
  return `<circle class="city-star" cx="${x}" cy="${y}" r="${index % 11 === 0 ? 1.6 : .78}" style="--star-delay:-${index % 19}s;--star-period:${11 + index % 13}s"/>`;
}).join('');

const neonColors = ['#f38ca1', '#eab077', '#e6d67f', '#86dda9', '#72cedd', '#8ea5ee', '#b29de9'];
const neonRoutes = [
  { start: [10, 7], turns: [[18, 0], [0, 5], [15, 0], [0, -4], [9, 0]], offset: -3 },
  { start: [40, 21], turns: [[-14, 0], [0, -4], [-13, 0], [0, 8], [-9, 0]], offset: -8 },
  { start: [56, 6], turns: [[0, 7], [-8, 0], [0, 7], [7, 0]], offset: -1 },
  { start: [99, 6], turns: [[15, 0], [0, 3], [10, 0], [0, 7], [-9, 0]], offset: -6 },
  { start: [128, 21], turns: [[-14, 0], [0, -6], [-10, 0], [0, 8], [-12, 0]], offset: -2 },
  { start: [96, 25], turns: [[0, 5], [17, 0], [0, -6], [12, 0]], offset: -4 },
];
const neonTrails = neonRoutes.map(({ start, turns, offset }, index) => {
  let [x, y] = start;
  const cells = [[x, y]];
  for (const [dx, dy] of turns) {
    for (let step = 0; step < Math.abs(dx) + Math.abs(dy); step++) {
      x += Math.sign(dx);
      y += Math.sign(dy);
      cells.push([x, y]);
    }
  }
  const tiles = cells.map(([col, row], cell) => {
    const color = neonColors[(index * 2 + Math.floor(cell / 5)) % neonColors.length];
    const delay = (offset + cell * .13).toFixed(2);
    return `<rect class="neon-cell" x="${col * 12}" y="${row * 12}" width="4" height="4" rx=".7" fill="${color}" style="--neon-delay:${delay}s"/>`;
  }).join('');
  return `<g filter="url(#neon-halo)" style="--neon-duration:${9 + index * .7}s">${tiles}</g>`;
}).join('');
const skyline = Array.from({ length: 61 }, (_, index) => {
  const x = index * 26 + 10;
  const height = 21 + (index * 37 + 27) % 88;
  return `<path d="M${x} 530v-${height}h${12 + index % 4 * 4}v${height}Z"/>`;
}).join('');
const streets = `
  <path d="M73 ${rearStreet - 7}H1527M73 ${rearStreet + 7}H1527M62 ${frontStreet - 7}H1538M62 ${frontStreet + 7}H1538" fill="none" stroke="currentColor" stroke-width=".7" opacity=".4"/>
  <path d="M76 ${rearStreet}H1524M68 ${frontStreet}H1532" stroke="currentColor" stroke-dasharray="3 9" opacity=".31"/>
  <path d="${STREET_LINKS.map((x) => `M${x - 8} ${rearStreet + 8}V${frontStreet - 8}m16 0V${rearStreet + 8}`).join(' ')}" fill="none" stroke="currentColor" stroke-width=".7" opacity=".38"/>
  <path d="M124 761H1476m-1496 17h1640M313 745l-104 155m243-155-47 155m599-155 47 155m272-155 116 155" fill="none" stroke="currentColor" stroke-width=".7" opacity=".14"/>`;

export const skyArtwork = `
<ellipse cx="1178" cy="470" rx="590" ry="421" class="sky-wash" fill="url(#sky-haze)"/>
<g fill="#c5dae7">${stars}</g>
<g fill="none" stroke="#879ba9" stroke-width=".7" opacity=".32"><path d="m1220 157 74-25 53 30 70-35m-70 35 37 49"/><circle cx="1220" cy="157" r="1.6"/><circle cx="1294" cy="132" r="2.2"/><circle cx="1347" cy="162" r="2.5"/><circle cx="1417" cy="127" r="1.7"/><circle cx="1384" cy="211" r="1.6"/></g>
<g class="city-opening-beam">
  <path d="${beam}" fill="url(#spotlight-air)" opacity=".36" filter="url(#light-scatter)"/>
  <path d="${beam}" fill="url(#spotlight-air)" filter="url(#penumbra)"/>
</g>
<g class="sky-neon" aria-hidden="true" mask="url(#neon-sky-mask)">
  <rect width="${CITY_WIDTH}" height="410" fill="url(#neon-grid)"/>${neonTrails}
</g>
<ellipse cx="307" cy="681" rx="453" ry="106" fill="url(#stage-pool)" mask="url(#spotlight-reflection)"/>
<g fill="#628096" opacity=".15">${skyline}</g>
<g fill="#263d42" opacity=".13" mask="url(#spotlight-reflection)">${skyline}</g>
<g color="#8299a6">${streets}</g>
<g color="#2d474a" mask="url(#spotlight-reflection)">${streets}</g>
<g opacity=".69">
  <path d="M928 -72v52m-18 0h34" stroke="#6d817e" stroke-width="1" fill="none"/>
  <path d="M904 -16h44l-6 8h-35Z" fill="#23343b" stroke="#a5a992" stroke-width=".8"/>
  <path d="M908 -8h31" stroke="#fff0c4" stroke-width="2.1"/>
</g>
<g class="district-lettering">
  <path d="M226 303h38" stroke="#546c70" opacity=".66"/><text x="227" y="326" fill="#394e54">RESEARCH</text>
  <path d="M1400 303h38" stroke="#b6afa1" opacity=".62"/><text x="1438" y="326" text-anchor="end" fill="#b8c5cc">AFTER HOURS</text>
</g>`;

function roofMark(site: BuildingSite, roof: number) {
  const c = site.width / 2;
  switch (site.style) {
    case 'dome': return `<path d="M8 ${roof + 3}a${c - 8} ${c - 8} 0 0 1 ${site.width - 16} 0Z" class="roof-fill"/><path d="M${c} ${roof - c + 11}v-24m-8 12h16M${c} ${roof - c + 11}q18 16 20 40" class="architect-line"/><circle cx="${c}" cy="${roof - c - 14}" r="2" class="roof-beacon"/>`;
    case 'relay': return `<path d="M${c} ${roof}v-79m-16 15 16-18 16 18m-27 25h22m-18 13h14" class="architect-line"/><path d="M${c - 29} ${roof - 58}q-15-18 0-36m58 0q15 18 0 36" class="roof-signal"/><circle cx="${c}" cy="${roof - 82}" r="2.2" class="roof-beacon"/>`;
    case 'lab': return `<path d="M9 ${roof}v-21h25v21m43 0v-39h26v39m-12-39v-26" class="architect-line"/><path d="m45 ${roof - 3}-9-19q16 5 25-10-2 18-16 29Z" class="roof-fill"/>`;
    case 'tower': return `<path d="M15 ${roof}v-17h${site.width - 30}v17m-53-17v-32m-9 12h18" class="architect-line"/><circle cx="${c}" cy="${roof - 51}" r="2" class="roof-beacon"/>`;
    case 'lantern': return `<path d="M${c - 15} ${roof}v-26l15-9 15 9v26M${c} ${roof - 35}v-15" class="roof-fill"/><path d="M${c - 8} ${roof - 7}v-13h16v13" class="lantern-window"/>`;
    case 'house': return `<path d="M-5 ${roof + 6} ${c} ${roof - 25} ${site.width + 5} ${roof + 6}m-28-10v-22h10v28" class="architect-line"/>`;
    case 'gallery': return `<path d="M-3 ${roof} 26 ${roof - 24}h${site.width - 19}v24" class="roof-fill"/><path d="M25 ${roof - 16}h62" class="architect-line"/>`;
    case 'studio': return `<path d="M0 ${roof}v-17h${site.width / 2}l16-15h${site.width / 2 - 16}v32" class="roof-fill"/>`;
    case 'station': return `<path d="M${c - 21} ${roof}v-20h42v20m-21-20v-29m-7 0h14" class="architect-line"/><circle cx="${c}" cy="${roof - 54}" r="5" class="architect-line"/>`;
    default: return `<path d="M-3 ${roof}h${site.width + 6}m-3-7H0" class="architect-line"/>`;
  }
}

function nameplate(width: number, y: number, name: string) {
  const nameLength = Math.max(1, Array.from(name).length);
  const signWidth = Math.min(148, Math.max(width - 8, Math.ceil(nameLength * 8.6 + 16)));
  const signFontSize = Math.min(14, (signWidth - 14) / (nameLength * .64));
  return `<g class="building-nameplate" style="--nameplate-type:${signFontSize.toFixed(2)}px">
    <rect x="${(width - signWidth) / 2}" y="${y}" width="${signWidth}" height="21" rx="1"/>
    <text x="${width / 2}" y="${y + 11}" dominant-baseline="central">${xml(name)}</text>
  </g>`;
}

function plotArt(site: BuildingSite, place: CityRecord) {
  const { x, width, height, base } = site;
  const marker = base - 73 - Math.floor((height - 102) * .15);
  const middle = width / 2;
  return `<g transform="translate(${x} 0)">
    <path class="plot-ground" d="M-9 ${base + 4}l12-26h${width - 6}l12 26Z"/>
    <path class="plot-marking" d="M-8 ${base + 5}l12-27h${width - 8}l12 27ZM8 ${base - 4}h${width - 16}M16 ${base - 12}h${width - 32}"/>
    <path class="plot-survey" d="M5 ${base - 5}v-25m-4 6h8m${width - 18} 19v-25m-4 6h8M${middle} ${base - 5}V${marker + 15}"/>
    <path class="plot-entry" d="M${middle - 9} ${base + 1}l4-10h10l4 10"/>
    ${nameplate(width, marker, place.name)}
    <text class="plot-status" x="${middle}" y="${marker + 33}">PLOT ${xml(place.number)}</text>
  </g>`;
}

function worksiteArt(site: BuildingSite, place: CityRecord) {
  const { x, width, height, base } = site;
  const top = base - height + 9;
  const middle = width / 2;
  const left = 4, right = width - 4;
  const floorGap = (base - top - 12) / 3;
  const bracing = Array.from({ length: 3 }, (_, level) => {
    const y = top + level * floorGap;
    return `M${left} ${y}H${right}M${left} ${y}l${right - left} ${floorGap}m0 -${floorGap}l-${right - left} ${floorGap}`;
  }).join(' ');
  const barrier = (from: number) => `<path d="M${from + 3} ${base + 4}v-15m24 15v-15" class="barrier-post"/>
    <rect x="${from}" y="${base - 13}" width="30" height="8" class="barrier-board"/>`;
  return `<g transform="translate(${x} 0)">
    <path class="worksite-slab" d="M-6 ${base + 4}l11-13h${width - 9}l10 13Z"/>
    <path class="worksite-shell" d="M0 ${base}v-${height * .72}h${width * .57}v${height * .19}h${width * .33}V${base}Z"/>
    <path class="worksite-rails" d="M${left} ${base}V${top - 17}M${right} ${base}V${top - 14}M${middle} ${base}V${top - 6}M${left - 7} ${top + 5}h${width + 6}"/>
    <path class="worksite-braces" d="${bracing}"/>
    <circle class="worksite-beacon" cx="${right}" cy="${top - 15}" r="3"/>
    <path class="door-frame" d="M${middle - 10} ${base}v-24h20v24"/>
    <rect class="door-light" x="${middle - 6}" y="${base - 19}" width="12" height="19"/>
    ${nameplate(width, top + 8, place.name)}
    <g transform="translate(${right + 3} ${base - 36})" class="worksite-warning">
      <path d="M0 -11 11 8H-11Z"/><path d="M0 -4V1m0 3v.4"/>
    </g>
    ${barrier(-7)}${barrier(width - 23)}
  </g>`;
}

export function buildingArtwork(site: BuildingSite, place: CityRecord) {
  if (place.stage === 'planned') return plotArt(site, place);
  if (place.stage === 'construction') return worksiteArt(site, place);
  const { width: w, height: h, base } = site;
  const roof = base - h;
  const columns = site.style === 'library' ? 5 : site.style === 'studio' ? 3 : 4;
  const rows = Math.floor((h - 63) / 29);
  const windows = Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, col) => {
    const x = 13 + col * (w - 21) / columns;
    const y = roof + 33 + row * 29;
    const lit = (row * 3 + col * 7 + Number(place.number)) % 5 < 2;
    return `<rect class="city-window ${lit ? 'window-lit' : ''}" x="${x}" y="${y}" width="${site.style === 'studio' ? 19 : 7}" height="${site.style === 'studio' ? 16 : 12}" style="--window-delay:-${row * 3 + col * 5}s;--window-period:${13 + (row + col) % 9}s"/>`;
  }).join('')).join('');
  const pillars = site.style === 'library' ? Array.from({ length: 4 }, (_, i) => `<path d="M${18 + i * (w - 30) / 4} ${roof + 16}v${h - 27}"/>`).join('') : '';
  return `<g transform="translate(${site.x} 0)">
    <ellipse cx="${w / 2 + 7}" cy="${base + 5}" rx="${w * .65}" ry="8" class="building-shadow"/>
    <path d="M0 ${base}V${roof}h${w}v${h}Z" class="building-face"/>
    <path d="M${w} ${roof}l17-10v${h}l-17 10Z" class="building-side"/>
    <path d="M0 ${roof}l17-10h${w}l-17 10Z" class="building-top"/>
    <g class="architect-line building-ribs"><path d="M8 ${roof + 12}v${h - 12}m${w - 16} 0V${roof + 12}M0 ${base - 11}h${w}"/>${pillars}</g>
    ${roofMark(site, roof)}
    ${nameplate(w, roof + 5, place.name)}
    <g>${windows}</g>
    <path d="M${w / 2 - 13} ${base}v-33h26v33" class="door-frame"/>
    <rect x="${w / 2 - 9}" y="${base - 28}" width="18" height="28" class="door-light"/>
    <path d="M${w / 2} ${base - 27}v27m5-12v3" class="door-seam"/>
    <path d="M${w / 2 - 9} ${base + 1}h18l15 30h-48Z" fill="url(#door-glow)" class="door-spill"/>
    <path d="M-8 ${base + 1}h${w + 35}m-22 5h-${w * .7}" class="architect-line foundation"/>
    <g class="building-plaque"><path d="M${w - 5} ${base - 32}h22v18h-22Z"/><text x="${w + 6}" y="${base - 19}">${place.number}</text></g>
  </g>`;
}
