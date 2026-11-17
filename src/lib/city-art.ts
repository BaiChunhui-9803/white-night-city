import { places, type PlaceId } from '../data/city';

// Original 2D vector artwork. Fixed coordinates keep the map deterministic and editable.
const tree = (x: number, y: number, scale = 1, kind = 'round') => `<use href="#tree-${kind}" transform="translate(${x} ${y}) scale(${scale})"/>`;
const flower = (x: number, y: number, color = '#db9b85') => `<use href="#flower" x="${x}" y="${y}" style="color:${color}"/>`;
const lamp = (x: number, y: number) => `<g transform="translate(${x} ${y})"><ellipse cy="4" rx="9" ry="4" fill="#6b7762" opacity=".12"/><path d="M0 0v-34m-5 0h10" stroke="#52665b" stroke-width="4"/><rect x="-7" y="-48" width="14" height="15" rx="3" fill="#f4d999" stroke="#52665b" stroke-width="3"/><circle class="lamp-glow" cy="-40" r="27" fill="#ffe5a0" opacity="0"/><path d="m-9-48 9-6 9 6" fill="#52665b"/></g>`;
const windows = (xs: number[], y: number, color = '#acc8b5', height = 27) => xs.map((x) => `<g><rect x="${x}" y="${y}" width="25" height="${height}" rx="2" fill="${color}" stroke="#59675d" stroke-width="3"/><path d="M${x + 12.5} ${y}v${height}m-12.5-${height / 2}h25" stroke="#f5f0da" stroke-width="2"/></g>`).join('');
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

function landmark(id: PlaceId, x: number, y: number, artwork: string, labelY: number, center = 90, width = 180) {
  const place = places.find((item) => item.id === id)!;
  return `<a href="/reading/#${id}" data-place="${id}" class="map-place" aria-label="${escape(place.name)}：${escape(place.category)}"><title>${escape(place.name)} · ${escape(place.summary)}</title><g transform="translate(${x} ${y})"><g class="structure">${artwork}</g><g class="place-label" transform="translate(${center - width / 2} ${labelY})"><rect class="label-shadow" y="3" width="${width}" height="42" rx="7" fill="#66725b" opacity=".12"/><rect class="label-paper" width="${width}" height="42" rx="7" fill="#fffcf1" stroke="#cbd1ba" stroke-width="1.5"/><circle cx="20" cy="21" r="4" fill="${place.accent}"/><text x="35" y="27" fill="#354e45" font-size="19" font-weight="600" font-family="'Microsoft YaHei',sans-serif">${place.name}</text><path d="m${width - 22} 17 4 4-4 4" fill="none" stroke="#7d8b76" stroke-width="2" stroke-linecap="round"/></g></g></a>`;
}

const house = `<ellipse cx="88" cy="158" rx="105" ry="20" fill="#84967d" opacity=".16"/>
<rect x="5" y="47" width="168" height="108" rx="4" fill="#f2e7cc" stroke="#66725f" stroke-width="3"/>
<path d="M-10 49 89-7l99 56v13H-10Z" fill="#c8795e" stroke="#735b4d" stroke-width="3" stroke-linejoin="round"/>
<path d="M10 40 89-4l80 44M7 52h164" fill="none" stroke="#e9b18e" stroke-width="3"/>
<path d="m37 23 101 1M60 10h58M-4 48h184" stroke="#a46450" stroke-width="2"/>
<rect x="132" y="-4" width="19" height="30" fill="#b78165" stroke="#735b4d" stroke-width="3"/>
${windows([21, 126], 81)}
<path d="M70 154v-53a19 19 0 0 1 38 0v53" fill="#8d9c7a" stroke="#64735d" stroke-width="3"/><circle cx="99" cy="126" r="2" fill="#edce87"/>
<rect x="65" y="151" width="48" height="8" rx="2" fill="#c6b692"/>
<rect x="15" y="112" width="38" height="9" fill="#a98a66"/><rect x="120" y="112" width="38" height="9" fill="#a98a66"/>
${flower(21, 103)}${flower(34, 103, '#d8ba69')}${flower(129, 103)}${flower(144, 103, '#d8ba69')}
<use href="#bush" x="-13" y="142"/><use href="#bush" x="151" y="142"/>
<path d="M-18 161h48m113 0h48" stroke="#b5b69c" stroke-width="5" stroke-linecap="round"/>`;

const research = `<ellipse cx="103" cy="182" rx="119" ry="20" fill="#84967d" opacity=".16"/>
<rect x="5" y="65" width="196" height="115" rx="4" fill="#e8ead9" stroke="#69796a" stroke-width="3"/>
<path d="M-6 68 10 43h188l15 25Z" fill="#7faaa0" stroke="#5c7c71" stroke-width="3"/>
<path d="M10 53h188M4 63h200" stroke="#a6c3ae" stroke-width="3"/>
<rect x="64" y="10" width="78" height="65" rx="4" fill="#f5f0db" stroke="#69796a" stroke-width="3"/>
<path d="M55 14a48 48 0 0 1 96 0Z" fill="#81a99c" stroke="#5c7c71" stroke-width="3"/>
<path d="M103-35v-12m-8 0h16" stroke="#5c7c71" stroke-width="3"/>
<circle cx="103" cy="37" r="15" fill="#fff9e7" stroke="#798974" stroke-width="3"/><path d="M103 27v11l8 5" fill="none" stroke="#798974" stroke-width="3"/>
${windows([23, 57, 124, 158], 93, '#aac9bc', 31)}
<rect x="88" y="130" width="30" height="49" rx="15" fill="#718a7b" stroke="#597563" stroke-width="3"/>
<rect x="78" y="177" width="50" height="7" fill="#d3c7a6"/>
<path d="M14 147h56m65 0h57" stroke="#cdd4b8" stroke-width="3"/>
<use href="#bush" x="-15" y="168"/><use href="#bush" x="184" y="168"/>
<rect x="45" y="165" width="22" height="16" rx="2" fill="#cba386"/>${flower(49, 155, '#e4c56d')}${flower(60, 153)}
<rect x="145" y="165" width="22" height="16" rx="2" fill="#cba386"/>${flower(150, 155)}${flower(161, 153, '#e4c56d')}`;

const workshop = `<ellipse cx="98" cy="162" rx="118" ry="20" fill="#84967d" opacity=".16"/>
<rect x="-2" y="40" width="196" height="120" rx="4" fill="#e5dfbb" stroke="#727859" stroke-width="3"/>
<path d="M-14 42 17 0h155l34 42v12H-14Z" fill="#8b9c76" stroke="#5f765e" stroke-width="3"/>
<path d="M8 12h175M0 27h194M-6 43h206" stroke="#b1bd8c" stroke-width="4"/>
<rect x="146" y="-18" width="24" height="47" fill="#b99973" stroke="#786d56" stroke-width="3"/>
<path d="M142-19h32" stroke="#786d56" stroke-width="6"/>
<g class="chimney-smoke" fill="#f6f2df" opacity=".72"><ellipse cx="161" cy="-33" rx="13" ry="9"/><ellipse cx="171" cy="-48" rx="17" ry="10"/><ellipse cx="190" cy="-59" rx="21" ry="10"/></g>
${windows([12, 47, 83], 84, '#c7cfa6', 34)}
<rect x="131" y="78" width="46" height="82" rx="4" fill="#a89970" stroke="#737557" stroke-width="3"/>
<path d="M135 100h38m-38 9h38m-38 9h38m-38 9h38m-38 9h38" stroke="#c8bc90" stroke-width="3"/>
<rect x="28" y="57" width="70" height="17" rx="3" fill="#f9f0d6"/><text x="63" y="70" text-anchor="middle" font-family="monospace" font-size="11" fill="#7c805c" letter-spacing="2">MAKE</text>
<rect x="-21" y="130" width="29" height="30" rx="2" fill="#b99872" stroke="#887658" stroke-width="2"/><path d="m-19 134 25 23m0-23-25 23" stroke="#d8be90" stroke-width="3"/>
<use href="#bush" x="181" y="147"/>`;

const bookstore = `<ellipse cx="90" cy="165" rx="107" ry="19" fill="#84967d" opacity=".16"/>
<rect x="6" y="47" width="168" height="115" rx="4" fill="#eedacb" stroke="#827568" stroke-width="3"/>
<path d="m-10 46 39-50h123l37 50v12H-10Z" fill="#b77d7c" stroke="#846569" stroke-width="3"/>
<path d="M21 10h141M9 28h165M-2 46h184" stroke="#d7a29a" stroke-width="4"/>
<rect x="39" y="20" width="100" height="27" rx="3" fill="#fff3d8" stroke="#9a8472" stroke-width="2"/><text x="89" y="39" text-anchor="middle" font-family="Georgia,serif" font-size="17" fill="#8b6e64" letter-spacing="3">PAGES</text>
<rect x="21" y="85" width="68" height="58" fill="#8ea99c" stroke="#7f7b66" stroke-width="3"/>
<path d="M28 123h54m-48 3v15m8-19v19m9-13v13m10-22v22m10-14v14" stroke="#edd5b5" stroke-width="5"/>
<path d="M104 162V96a24 24 0 0 1 48 0v66" fill="#b7b899" stroke="#7f7b66" stroke-width="3"/><rect x="111" y="91" width="34" height="38" rx="14" fill="#e9d4ae"/><circle cx="143" cy="142" r="2" fill="#736d58"/>
<path d="M11 78h158l-7-15H18Z" fill="#faf0dc" stroke="#9c8b76" stroke-width="2"/>
<path d="m30 64-3 14m29-14-1 14m29-14v14m29-14 2 14m25-14 4 14" stroke="#c7948b" stroke-width="11"/>
<rect x="-8" y="145" width="28" height="17" rx="3" fill="#c69f7e"/>${flower(-3, 136)}${flower(10, 134, '#e6c16e')}<use href="#bush" x="154" y="150"/>`;

const board = `<ellipse cx="53" cy="102" rx="69" ry="12" fill="#84967d" opacity=".16"/>
<path d="M11 98V17m85 81V17" stroke="#9a805d" stroke-width="9"/><path d="M11 98V17m85 81V17" stroke="#c0a47e" stroke-width="4"/>
<rect x="0" y="5" width="108" height="75" rx="3" fill="#b6c0a0" stroke="#8b795b" stroke-width="6"/>
<path d="M-9 8 14-8h78l24 16Z" fill="#9b9d72" stroke="#7b805b" stroke-width="3"/>
<rect x="12" y="19" width="31" height="41" transform="rotate(-6 12 19)" fill="#fff4d8"/><rect x="49" y="17" width="42" height="26" transform="rotate(4 49 17)" fill="#f0dec1"/><rect x="58" y="49" width="29" height="20" transform="rotate(-3 58 49)" fill="#e2b9a1"/>
<path d="M19 30h15m-15 7h16m-16 7h11m48-19H57m0 7h23" stroke="#b3ac8b" stroke-width="2"/>
${flower(-9, 88, '#dcb967')}${flower(103, 88)}<use href="#bush" x="87" y="90"/>`;

const station = `<ellipse cx="99" cy="156" rx="125" ry="19" fill="#84967d" opacity=".16"/>
<path d="M-18 158h230m-230 9h230" stroke="#90958a" stroke-width="4"/><path d="M-10 157v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14m19-14v14" stroke="#a4a28d" stroke-width="4"/>
<rect x="7" y="43" width="184" height="99" rx="3" fill="#e5e5d8" stroke="#6b7c7b" stroke-width="3"/>
<path d="M-9 44 20 10h159l28 34v12H-9Z" fill="#8caaa7" stroke="#667f7e" stroke-width="3"/>
<path d="M11 25h178M-1 43h201" stroke="#b0c5ba" stroke-width="4"/>
<rect x="76" y="-5" width="48" height="66" rx="2" fill="#eff0df" stroke="#6b7c7b" stroke-width="3"/><path d="m69-3 31-21 31 21Z" fill="#8caaa7" stroke="#667f7e" stroke-width="3"/>
<circle cx="100" cy="20" r="13" fill="#fffae6" stroke="#84968d" stroke-width="2"/><path d="M100 11v9l7 4" fill="none" stroke="#84968d" stroke-width="2"/>
${windows([25, 146], 79, '#bed1be', 31)}
<path d="M78 142V96a22 22 0 0 1 44 0v46" fill="#96aca1" stroke="#6b7c7b" stroke-width="3"/>
<rect x="53" y="141" width="94" height="8" rx="2" fill="#c5c9b2"/>
<use href="#bush" x="-8" y="130"/><use href="#bush" x="179" y="130"/>`;

const trees = [
  [80, 80, 1.2], [145, 108, .9], [205, 60, 1], [332, 105, 1.25], [391, 148, .85],
  [700, 62, 1], [779, 123, 1.15], [878, 82, 1.25], [966, 145, 1], [1054, 215, .9],
  [103, 254, 1.1], [87, 359, .85], [409, 331, 1.25], [1015, 345, 1.2],
  [97, 586, 1.2], [137, 684, .9], [399, 699, 1.1], [478, 804, .8],
  [641, 670, .8], [670, 786, 1.1], [1003, 655, .9], [966, 755, 1], [84, 770, 1.1], [252, 817, .8],
];

export const cityArtwork = `
<defs>
  <pattern id="grass-pattern" width="44" height="38" patternUnits="userSpaceOnUse"><path d="m8 12 2-4 2 4m20 18 2-4 2 4" fill="none" stroke="var(--grass-detail)" stroke-width="1.5" opacity=".55"/></pattern>
  <pattern id="water-pattern" width="56" height="36" patternUnits="userSpaceOnUse"><path d="M7 14q5 4 10 0m13 15q5 4 10 0" fill="none" stroke="var(--wave)" stroke-width="2" opacity=".5"/></pattern>
  <pattern id="road-pattern" width="28" height="24" patternUnits="userSpaceOnUse"><path d="M0 12h28M14 0v12M0 12v12m28-12v12" fill="none" stroke="#c8bfa4" stroke-width=".75" opacity=".45"/></pattern>
  <g id="tree-round"><ellipse cy="8" rx="25" ry="10" fill="#5e7961" opacity=".12"/><rect x="-5" y="-33" width="10" height="42" rx="2" fill="#9b8a65"/><path d="M-30-40c-12-17-2-36 14-37 2-20 33-24 41-4 21-2 33 25 17 38 5 19-22 28-33 16-16 15-43 6-39-13Z" fill="var(--tree-dark)" stroke="var(--tree-outline)" stroke-width="2.5"/><path d="M-20-57c-3-12 14-21 23-14 10-15 32-2 26 9" fill="none" stroke="var(--tree-light)" stroke-width="9" stroke-linecap="round"/></g>
  <g id="tree-pine"><ellipse cy="7" rx="22" ry="8" fill="#5e7961" opacity=".12"/><rect x="-4" y="-30" width="8" height="39" fill="#9b8a65"/><path d="m0-91-24 36h11l-20 30h15l-23 28h82L18-25h15L13-55h11Z" fill="var(--pine)" stroke="var(--tree-outline)" stroke-width="2.5" stroke-linejoin="round"/><path d="m0-81-12 21H0m-1 14-17 18H-1m1 13L-23-1H0" fill="var(--tree-light)" opacity=".55"/></g>
  <g id="bush"><ellipse cx="13" cy="9" rx="22" ry="6" fill="#66775c" opacity=".1"/><path d="M-8 8c-7-13 9-25 19-16 6-16 28-9 26 7 13 6 6 15-3 15H0Z" fill="var(--bush)" stroke="var(--tree-outline)" stroke-width="2"/></g>
  <g id="flower"><path d="M3 12V2m0 6 6-3" stroke="#7c946c" stroke-width="2"/><path d="M-2-3H3v-5h5v5h5v5H8v5H3V2h-5Z" fill="currentColor"/><rect x="3" y="-3" width="5" height="5" fill="#f7e6a9"/></g>
  <g id="bench"><ellipse cx="27" cy="20" rx="35" ry="6" fill="#74806b" opacity=".14"/><path d="M5 12v13m42-13v13" stroke="#657367" stroke-width="4"/><rect x="-2" y="1" width="58" height="7" rx="2" fill="#b99c74"/><rect x="-2" y="11" width="58" height="7" rx="2" fill="#cbb48c"/><path d="M5 1v16m42-16v16" stroke="#8c866c" stroke-width="2"/></g>
  <g id="cloud"><path d="M-36 15c-23 0-25-26-5-32-2-23 29-29 40-12 15-17 42-7 41 11 25-5 36 32 8 33Z" fill="var(--cloud)"/></g>
</defs>
<g class="scene-layer">
  <rect width="1200" height="880" fill="var(--map-ground)"/>
  <rect width="1200" height="880" fill="url(#grass-pattern)"/>
  <path d="M1101-40c-109 120-13 204-60 290s-94 119-71 230 32 178-84 278l-83 162h438V-40Z" fill="var(--river-bank)"/>
  <path d="M1127-40c-109 120-13 204-60 290s-94 119-71 230 32 178-84 278l-83 162h412V-40Z" fill="var(--map-water)"/>
  <path d="M1127-40c-109 120-13 204-60 290s-94 119-71 230 32 178-84 278l-83 162h412V-40Z" fill="url(#water-pattern)"/>
  <path d="M1095 60q-19 29-11 49m-63 243q-12 26-7 50m39 206q-6 26-18 40m-103 137-18 34" fill="none" stroke="var(--wave)" stroke-width="4" stroke-linecap="round" opacity=".55"/>
  <path d="M565 10v397q0 53-52 53H86m479-53q0 53 55 53h465M565 460v300q0 35-36 35H146m419-61q0 61 60 61h331M246 365v95m30 242v93m510-345v-34m15 266v113" fill="none" stroke="var(--road-edge)" stroke-width="55" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M565 10v397q0 53-52 53H86m479-53q0 53 55 53h465M565 460v300q0 35-36 35H146m419-61q0 61 60 61h331M246 365v95m30 242v93m510-345v-34m15 266v113" fill="none" stroke="var(--map-road)" stroke-width="47" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M565 10v397q0 53-52 53H86m479-53q0 53 55 53h465M565 460v300q0 35-36 35H146m419-61q0 61 60 61h331M246 365v95m30 242v93m510-345v-34m15 266v113" fill="none" stroke="url(#road-pattern)" stroke-width="47" stroke-linecap="round" stroke-linejoin="round"/>
  <g transform="translate(1000 440)"><path d="M-28 10h116v43H-28Z" fill="#b8a27b" stroke="#8d8f73" stroke-width="3"/><path d="M-28 6h116m-116 48h116M-16 10v43m16-43v43m16-43v43m16-43v43m16-43v43m16-43v43m16-43v43" stroke="#e0c89c" stroke-width="4"/><path d="M-29 4v-9m116 9v-9m-116 71v-9m116 9v-9" stroke="#8d8f73" stroke-width="6"/></g>
  <g class="city-stars" fill="#fff0be" opacity="0"><path d="m110 170 3 8 8 3-8 3-3 8-3-8-8-3 8-3Zm786 408 3 8 8 3-8 3-3 8-3-8-8-3 8-3Zm-149-464 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z"/><circle cx="367" cy="76" r="2"/><circle cx="1107" cy="369" r="2"/><circle cx="125" cy="725" r="2"/></g>
  ${trees.map(([x, y, scale], index) => tree(x, y, scale, index % 3 === 0 ? 'pine' : 'round')).join('')}
  <g transform="translate(550 453)"><ellipse cy="29" rx="66" ry="25" fill="#84967d" opacity=".2"/><ellipse rx="64" ry="42" fill="#d2d1b6" stroke="#a3ad92" stroke-width="3"/><ellipse cy="-4" rx="52" ry="32" fill="#b6cec2" stroke="#849b8b" stroke-width="3"/><ellipse cy="-7" rx="39" ry="23" fill="#a2c6bc"/><ellipse class="fountain-ripple" cy="-7" rx="25" ry="14" fill="none" stroke="#f4f3d9" stroke-width="2"/><path d="M0-7v-29m-13 13q-1-17 13-16 14-1 13 16" fill="none" stroke="#dce6d1" stroke-width="5" stroke-linecap="round"/><ellipse cy="-40" rx="8" ry="5" fill="#dce6d1"/></g>
  ${lamp(355, 466)}${lamp(657, 466)}${lamp(525, 345)}${lamp(524, 701)}${lamp(890, 795)}${lamp(166, 795)}
  <use href="#bench" x="348" y="407"/><use href="#bench" x="652" y="530"/><use href="#bench" x="628" y="311"/>
  <path d="m148 498 11-9 10 9m496-410 10-8 10 8" fill="none" stroke="#788c78" stroke-width="2" stroke-linecap="round"/>
  <g transform="translate(718 592) rotate(-7)"><ellipse rx="45" ry="27" fill="#cdd7b7"/><use href="#bush" x="-31" y="-13"/><use href="#bush" x="5" y="-6"/>${flower(-13, -5)}${flower(8, 13, '#e5c97e')}${flower(-28, 15, '#e5c97e')}</g>
  ${landmark('research', 482, 125, research, 200, 103, 188)}
  ${landmark('about', 157, 224, house, 178, 89, 174)}
  ${landmark('projects', 713, 292, workshop, 180, 97, 178)}
  ${landmark('updates', 414, 521, board, 117, 54, 186)}
  ${landmark('notes', 184, 556, bookstore, 181, 90, 174)}
  ${landmark('links', 740, 624, station, 187, 99, 174)}
  <g transform="translate(358 499)"><ellipse cy="11" rx="8" ry="3" fill="#5f7965" opacity=".2"/><path d="M-3 1v10m6-10v10" stroke="#637268" stroke-width="3"/><rect x="-6" y="-12" width="12" height="17" rx="3" fill="#d39b78"/><circle cy="-18" r="6" fill="#e6c7a0"/><path d="M-6-20q4-10 12 0" fill="#6c6556"/></g>
  <g transform="translate(933 530)"><ellipse cy="13" rx="14" ry="4" fill="#5f7965" opacity=".15"/><path d="M-9 9q-7-14 4-18l8 7 9 5-1 10H-9Z" fill="#e2c896" stroke="#a78e66" stroke-width="2"/><path d="m-6-7-2-9 8 5m11 13 5-7" fill="none" stroke="#a78e66" stroke-width="2"/><circle cx="-2" cy="-2" r="1.5" fill="#706e56"/></g>
  <g class="map-cloud cloud-one" opacity=".72"><use href="#cloud" transform="translate(171 145) scale(.78)"/></g>
  <g class="map-cloud cloud-two" opacity=".6"><use href="#cloud" transform="translate(946 57) scale(.95)"/></g>
  <g transform="translate(1090 724)" fill="none" stroke="var(--compass)" stroke-width="2" opacity=".6"><circle r="27"/><path d="M0-39v78m-39-39h78m-78 0 29-10L0-39 10-10 39 0 10 10 0 39-10 10Z"/><path d="m0-27-7 27h14Z" fill="var(--compass)" stroke="none"/><text y="-48" text-anchor="middle" fill="var(--compass)" stroke="none" font-family="Georgia,serif" font-size="14">N</text></g>
</g>`;
