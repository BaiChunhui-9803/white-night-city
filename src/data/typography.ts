export const designFontFamilies = [
  {
    label: 'Serif', fallback: 'Georgia, serif',
    fonts: [
      ['cinzel', 'Cinzel'],
      ['cormorant-garamond', 'Cormorant Garamond'],
      ['dm-serif-text', 'DM Serif Text'],
      ['instrument-serif', 'Instrument Serif'],
      ['playfair-display', 'Playfair Display'],
      ['spectral', 'Spectral'],
    ],
  },
  {
    label: 'Sans serif', fallback: '"Segoe UI", sans-serif',
    fonts: [
      ['archivo-narrow', 'Archivo Narrow'],
      ['atkinson-hyperlegible-next', 'Atkinson Hyperlegible Next'],
      ['barlow', 'Barlow'],
      ['barlow-condensed', 'Barlow Condensed'],
      ['bricolage-grotesque', 'Bricolage Grotesque'],
      ['fahkwang', 'Fahkwang'],
      ['geist', 'Geist'],
      ['instrument-sans', 'Instrument Sans'],
      ['inter', 'Inter'],
      ['source-sans-3', 'Source Sans 3'],
    ],
  },
  {
    label: 'Fixed-width', fallback: 'Consolas, monospace',
    fonts: [
      ['ibm-plex-mono', 'IBM Plex Mono'],
      ['space-mono', 'Space Mono'],
    ],
  },
  {
    label: 'Chinese system fonts', fallback: 'sans-serif',
    fonts: [
      ['yahei', 'Microsoft YaHei'],
      ['dengxian', 'DengXian'],
      ['simsun', 'SimSun'],
      ['simhei', 'SimHei'],
      ['kaiti', 'KaiTi'],
      ['fangsong', 'FangSong'],
    ],
  },
] as const;

export const designFontRoles = [
  {
    label: 'Site defaults',
    roles: [
      { id: 'interface', label: 'Interface text', defaultFamily: 'ibm-plex-mono', fixed: true },
      { id: 'monospace', label: 'Monospace', defaultFamily: 'ibm-plex-mono', fixed: true },
      { id: 'chinese', label: 'Chinese fallback', defaultFamily: 'yahei', chineseOnly: true },
    ],
  },
  {
    label: 'City',
    roles: [
      { id: 'city-title', label: 'City title', defaultFamily: 'cinzel' },
      { id: 'han-white', label: '白 · Chinese title', defaultFamily: 'yahei', chineseOnly: true, size: { min: 48, max: 138, value: 84 } },
      { id: 'han-night', label: '夜 · Chinese title', defaultFamily: 'yahei', chineseOnly: true, size: { min: 48, max: 138, value: 84 } },
      { id: 'city-subtitle', label: 'City subtitle', defaultFamily: 'ibm-plex-mono' },
      { id: 'building-name', label: 'Building names', defaultFamily: 'cinzel', fixed: true },
      { id: 'district', label: 'District names', defaultFamily: 'ibm-plex-mono' },
      { id: 'brand', label: 'Header wordmark', defaultFamily: 'ibm-plex-mono' },
      { id: 'map-number', label: 'Map and plot numbers', defaultFamily: 'ibm-plex-mono' },
      { id: 'map-status', label: 'Street status', defaultFamily: 'ibm-plex-mono' },
      { id: 'shortcut', label: 'Keyboard shortcuts', defaultFamily: 'ibm-plex-mono' },
    ],
  },
  {
    label: 'Rooms',
    roles: [
      { id: 'interior-title', label: 'Interior titles', defaultFamily: 'cinzel' },
      { id: 'floor-number', label: 'Floor numbers', defaultFamily: 'ibm-plex-mono' },
      { id: 'floor-name', label: 'Floor names', defaultFamily: 'ibm-plex-mono' },
      { id: 'room-name', label: 'Door names', defaultFamily: 'ibm-plex-mono' },
      { id: 'room-status', label: 'Door and floor labels', defaultFamily: 'ibm-plex-mono' },
      { id: 'breadcrumb', label: 'Location trail', defaultFamily: 'ibm-plex-mono' },
    ],
  },
  {
    label: 'Controls',
    roles: [
      { id: 'navigation', label: 'Navigation and tabs', defaultFamily: 'ibm-plex-mono' },
      { id: 'button', label: 'Actions and links', defaultFamily: 'ibm-plex-mono' },
      { id: 'field', label: 'Fields and controls', defaultFamily: 'ibm-plex-mono' },
      { id: 'label', label: 'Small labels and tags', defaultFamily: 'ibm-plex-mono' },
      { id: 'feedback', label: 'Status and notices', defaultFamily: 'ibm-plex-mono' },
    ],
  },
  {
    label: 'Dashboards',
    roles: [
      { id: 'panel-heading', label: 'Panel headings', defaultFamily: 'cinzel' },
      { id: 'chart-label', label: 'Chart labels', defaultFamily: 'ibm-plex-mono' },
      { id: 'metrics', label: 'Metrics and counts', defaultFamily: 'ibm-plex-mono' },
      { id: 'date', label: 'Dates and times', defaultFamily: 'ibm-plex-mono' },
      { id: 'table-heading', label: 'Table headings', defaultFamily: 'ibm-plex-mono' },
      { id: 'table-text', label: 'Table text', defaultFamily: 'ibm-plex-mono' },
      { id: 'workout-title', label: 'Workouts and exercises', defaultFamily: 'ibm-plex-mono' },
    ],
  },
  {
    label: 'Records',
    roles: [
      { id: 'section-heading', label: 'Section headings', defaultFamily: 'cinzel' },
      { id: 'introduction', label: 'Introductions', defaultFamily: 'geist' },
      { id: 'card-title', label: 'Card titles', defaultFamily: 'geist' },
      { id: 'card-text', label: 'Card text', defaultFamily: 'geist' },
    ],
  },
  {
    label: 'Photo wall',
    roles: [
      { id: 'photo-title', label: 'Entry titles', defaultFamily: 'cinzel' },
      { id: 'photo-caption', label: 'Captions', defaultFamily: 'geist' },
    ],
  },
  {
    label: 'Reading',
    roles: [
      { id: 'page-title', label: 'Page titles', defaultFamily: 'cinzel' },
      { id: 'article-body', label: 'Article text', defaultFamily: 'geist' },
      { id: 'article-opening', label: 'Article opening', defaultFamily: 'cinzel' },
      { id: 'article-quote', label: 'Quotes', defaultFamily: 'cinzel' },
      { id: 'article-signature', label: 'Signature', defaultFamily: 'cinzel' },
    ],
  },
] as const;
