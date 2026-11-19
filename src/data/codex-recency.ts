const hour = 3_600_000;
const day = 24 * hour;
export const codexCheckInterval = hour;

const palette = [
  { span: hour, label: '≈1h', rgb: [248, 154, 143] },
  { span: day, label: '≈1d', rgb: [243, 235, 151] },
  { span: 7 * day, label: '≈7d', rgb: [157, 239, 160] },
  { span: 30 * day, label: '≈1mo', rgb: [158, 235, 237] },
  { span: 365 * day, label: '≈1y', rgb: [225, 218, 235] },
];
const cssColor = (values: number[]) => 'rgb(' + values.join(', ') + ')';
export const recencyScale = palette.map(({ label, rgb }) => ({ label, color: cssColor(rgb) }));

function ageLabel(ms: number) {
  for (const [span, unit] of [[365 * day, 'y'], [30 * day, 'mo'], [day, 'd'], [hour, 'h'], [60_000, 'm']] as const) {
    if (ms >= span) return Math.floor(ms / span) + unit + ' ago';
  }
  return 'Just now';
}

export function codexRecency(at: number, now: number) {
  const elapsed = Math.max(0, now - at);
  const next = palette.findIndex(({ span }) => elapsed <= span);
  const label = ageLabel(elapsed);
  if (next === 0) return { label, color: recencyScale[0].color };
  if (next < 0) return { label, color: recencyScale[recencyScale.length - 1].color };
  const before = palette[next - 1], after = palette[next];
  const mix = Math.log(elapsed / before.span) / Math.log(after.span / before.span);
  return { label, color: cssColor(before.rgb.map((channel, i) => Math.round(channel + (after.rgb[i] - channel) * mix))) };
}
