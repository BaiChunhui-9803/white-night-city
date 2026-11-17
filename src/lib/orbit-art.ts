// All celestial marks are SVG strokes. There are no images, textures, gradients or volume shading.
export const moonPhases = [
  { value: .5, label: 'FULL MOON' },
  { value: .66, label: 'WANING GIBBOUS' },
  { value: .83, label: 'WANING CRESCENT' },
  { value: 0, label: 'NEW MOON' },
  { value: .17, label: 'WAXING CRESCENT' },
  { value: .33, label: 'WAXING GIBBOUS' },
];

function calibrationMarks(radius: number, count: number, offset = 0) {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i * 360 / count + offset) * Math.PI / 180;
    const length = i % 3 === 0 ? 5 : 2.5;
    const x1 = Math.sin(angle) * radius;
    const y1 = Math.cos(angle) * radius;
    const x2 = Math.sin(angle) * (radius + length);
    const y2 = Math.cos(angle) * (radius + length);
    return `<path d="M${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}"/>`;
  }).join('');
}

function astralNode(x: number, y: number, size: number) {
  return `<path d="M${x - size} ${y}Q${x - 1} ${y - 1} ${x} ${y - size}Q${x + 1} ${y - 1} ${x + size} ${y}Q${x + 1} ${y + 1} ${x} ${y + size}Q${x - 1} ${y + 1} ${x - size} ${y}Z" fill="none" stroke="var(--glyph-stroke)" stroke-width=".65"/>`;
}

export function moonArtwork(index: number) {
  const value = moonPhases[index].value;
  const phase = value > .5 ? 1 - value : value;
  const terminator = Math.cos(phase * Math.PI * 2);
  const radius = 68;
  const rx = Math.max(.02, Math.abs(terminator) * radius);
  const outline = `M0 -${radius}A${radius} ${radius} 0 0 1 0 ${radius}A${rx.toFixed(3)} ${radius} 0 0 ${terminator >= 0 ? 0 : 1} 0 -${radius}Z`;
  return `<svg viewBox="0 0 190 210" class="celestial-object moon-object line-glyph" aria-hidden="true"><g transform="translate(95 98)"><circle r="72" fill="var(--glyph-surface)" class="glyph-occlusion"/><circle r="72" fill="none" stroke="var(--glyph-guide)" stroke-width=".55"/><g fill="none" stroke="var(--glyph-guide)" stroke-width=".55" opacity=".7">${calibrationMarks(77, 8, index * 7.5)}</g>${astralNode(56, -57, 5)}${astralNode(-60, 51, 3.5)}<g transform="rotate(${(index - 2.5) * 10}) ${value > .5 ? 'scale(-1 1)' : 'scale(1 1)'}" fill="none" stroke="var(--glyph-stroke)" stroke-linecap="round" stroke-linejoin="round"><circle r="68" stroke-width=".65" opacity="${value === 0 ? '.48' : '.2'}"/>${value > 0 ? `<path d="${outline}" stroke-width="1.3"/>` : '<path d="M-42-53a68 68 0 0 1 82-1" stroke-width=".85" opacity=".45"/>'}<path d="M-39-51a64 64 0 0 1 19-9m37 121a64 64 0 0 0 20-10" stroke-width=".5" opacity=".3"/></g><path d="M-4 86h8m-4-3v6" fill="none" stroke="var(--glyph-guide)" stroke-width=".6"/></g></svg>`;
}

export function solarArtwork(index: number) {
  return moonArtwork(index).replace('moon-object', 'solar-object');
}
