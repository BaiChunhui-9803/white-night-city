import type { CityPlace } from '../data/world';
import type { BuildingSite } from './city-layout';

const xml = (text: string) => text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);

export const cityDefs = `
<linearGradient id="night-sky" x2="0" y2="1"><stop stop-color="#070c12"/><stop offset=".58" class="horizon-colour" stop-color="#172735"/><stop offset="1" stop-color="#101b24"/></linearGradient>
<radialGradient id="sky-haze"><stop stop-color="#53616e" stop-opacity=".19"/><stop offset="1" stop-color="#273442" stop-opacity="0"/></radialGradient>
<radialGradient id="sky-violet"><stop stop-color="#6a576f" stop-opacity=".12"/><stop offset="1" stop-color="#302b3f" stop-opacity="0"/></radialGradient>
<linearGradient id="street-floor" x2="0" y2="1"><stop stop-color="#14232c"/><stop offset="1" stop-color="#080f16"/></linearGradient>
<linearGradient id="city-fade" x2="0" y2="1"><stop stop-color="#070c12" stop-opacity="0"/><stop offset="1" stop-color="#070c12"/></linearGradient>
<linearGradient id="door-glow" x2="0" y2="1"><stop stop-color="#bbaa86" stop-opacity=".3"/><stop offset="1" stop-color="#bbaa86" stop-opacity="0"/></linearGradient>`;

const stars = Array.from({ length: 78 }, (_, index) => {
  const x = (index * 179 + 31) % 1540 + 30;
  const y = (index * 61 + 39) % 371 + 52;
  return `<circle class="city-star" cx="${x}" cy="${y}" r="${index % 11 === 0 ? 1.45 : .65}" style="--star-delay:-${index % 19}s;--star-period:${11 + index % 13}s"/>`;
}).join('');
const skyline = Array.from({ length: 55 }, (_, index) => {
  const x = 260 + index * 25;
  const height = 20 + (index * 37 + 27) % 120;
  return `<path d="M${x} 510V${510 - height}h${12 + index % 4 * 4}V510Z"/>`;
}).join('');
export const skyArtwork = `
<rect width="1600" height="900" fill="url(#night-sky)"/>
<g class="sky-wash"><ellipse cx="995" cy="405" rx="720" ry="310" fill="url(#sky-haze)"/><ellipse cx="722" cy="282" rx="520" ry="270" fill="url(#sky-violet)"/></g>
<g fill="#a4b9c4">${stars}</g>
<g fill="none" stroke="#70818c" stroke-width=".6" opacity=".28"><path d="M1172 124l63 23 46-42m-46 42 24 59"/><circle cx="1172" cy="124" r="2"/><circle cx="1235" cy="147" r="2.5"/><circle cx="1281" cy="105" r="1.5"/></g>
<g class="distant-skyline" fill="#24323e" opacity=".38">${skyline}</g>
<path d="M0 662 235 630 325 540H1480l120 86v274H0Z" fill="url(#street-floor)"/>
<g fill="none" stroke="#5d7889" stroke-width=".65"><path d="M310 550H1470M310 557H1470" opacity=".24"/><path d="M230 750H1530m-1300 8H1530" opacity=".3"/><path d="M310 550v200m1160-200v200" opacity=".22"/><path d="M225 790h1305m-1348 29h1400M330 865H1500" opacity=".13"/><path d="m270 770-75 130m1300-130 76 130M500 789l-21 111m310-111-8 111m309-111 8 111" opacity=".09"/></g>
<g fill="#657b85" opacity=".12"><path d="m306 629 8 0v5h-8Zm0 13h8v5h-8Zm0 13h8v5h-8Zm0 13h8v5h-8Zm1160-39h8v5h-8Zm0 13h8v5h-8Zm0 13h8v5h-8Zm0 13h8v5h-8Z"/></g>
<g class="district-lettering" fill="#748b99"><text x="449" y="577">N O R T H   B A N K   /   R E S E A R C H</text><text x="1113" y="789">S O U T H   B A N K   /   A F T E R   H O U R S</text></g>
<g fill="none" stroke="#738693" opacity=".23" stroke-width=".7"><path d="M1490 540v-97m-12 0h24m-12-24v24M331 740v-99m-12 0h24m-12-21v21"/><path d="M382 529q103-25 192 0m600 0q128-25 266-9" opacity=".5"/></g>
<g class="street-lamp" fill="#b5bbac"><path d="M1485 439h10v4h-10ZM326 637h10v4h-10Z"/></g>`;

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

export function buildingArtwork(site: BuildingSite, place: CityPlace) {
  const { width: w, height: h, base } = site;
  const roof = base - h;
  const columns = site.style === 'library' ? 5 : site.style === 'studio' ? 3 : 4;
  const rows = Math.floor((h - 58) / 29);
  const windows = Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, col) => {
    const x = 13 + col * (w - 21) / columns;
    const y = roof + 24 + row * 29;
    const lit = (row * 3 + col * 7 + Number(place.number)) % 5 < 2;
    return `<rect class="city-window ${lit ? 'window-lit' : ''}" x="${x}" y="${y}" width="${site.style === 'studio' ? 19 : 7}" height="${site.style === 'studio' ? 16 : 12}" style="--window-delay:-${row * 3 + col * 5}s;--window-period:${13 + (row + col) % 9}s"/>`;
  }).join('')).join('');
  const pillars = site.style === 'library' ? Array.from({ length: 4 }, (_, i) => `<path d="M${18 + i * (w - 30) / 4} ${roof + 16}v${h - 27}"/>`).join('') : '';
  return `<g transform="translate(${site.x} 0)">
    <ellipse cx="${w / 2 + 7}" cy="${base + 7}" rx="${w * .7}" ry="10" fill="#050b10" opacity=".6"/>
    <path d="M0 ${base}V${roof}h${w}v${h}Z" class="building-face"/>
    <path d="M${w} ${roof}l17-10v${h}l-17 10Z" class="building-side"/>
    <path d="M0 ${roof}l17-10h${w}l-17 10Z" class="building-top"/>
    <g class="architect-line building-ribs"><path d="M8 ${roof + 12}v${h - 12}m${w - 16} 0V${roof + 12}M0 ${base - 11}h${w}"/>${pillars}</g>
    ${roofMark(site, roof)}
    <g>${windows}</g>
    <path d="M${w / 2 - 13} ${base}v-33h26v33" class="door-frame"/>
    <rect x="${w / 2 - 9}" y="${base - 28}" width="18" height="28" class="door-light"/>
    <path d="M${w / 2} ${base - 27}v27m5-12v3" class="door-seam"/>
    <path d="M${w / 2 - 9} ${base + 1}h18l15 30h-48Z" fill="url(#door-glow)" class="door-spill"/>
    <path d="M-9 ${base + 1}h${w + 36}m-30 5h-80" class="architect-line foundation"/>
    <g class="building-plaque"><path d="M${w - 5} ${base - 32}h22v18h-22Z"/><text x="${w + 6}" y="${base - 19}">${place.number}</text></g>
    <g class="building-tag" transform="translate(${w / 2} ${roof - (site.style === 'dome' ? 77 : site.style === 'relay' ? 102 : 51)})"><path d="M-4 8h8m-4-4v8"/><text y="-12">${xml(place.category.toUpperCase())}</text></g>
  </g>`;
}
