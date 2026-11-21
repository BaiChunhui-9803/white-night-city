const chineseSystemFonts = {
  label: 'Chinese system fonts', fallback: 'sans-serif',
  fonts: [
    ['yahei', 'Microsoft YaHei'],
    ['dengxian', 'DengXian'],
    ['simsun', 'SimSun'],
    ['simhei', 'SimHei'],
    ['kaiti', 'KaiTi'],
    ['fangsong', 'FangSong'],
  ],
} as const;

export const titleWebFontFamilies = [
  {
    label: 'Ink & calligraphy', fallback: 'sans-serif',
    fonts: [
      ['ma-shan-zheng', 'Ma Shan Zheng', '马善政楷书'],
      ['liu-jian-mao-cao', 'Liu Jian Mao Cao', '刘建毛草'],
      ['long-cang', 'Long Cang', '龙藏体'],
      ['zhi-mang-xing', 'Zhi Mang Xing', '治满行书'],
    ],
  },
  {
    label: 'Decorative serifs', fallback: 'sans-serif',
    fonts: [
      ['zcool-xiaowei', 'ZCOOL XiaoWei', '站酷小薇 LOGO 体'],
      ['hina-mincho', 'Hina Mincho', 'Hina Mincho · 纤细明朝'],
      ['kaisei-decol', 'Kaisei Decol', 'Kaisei Decol · 装饰明朝'],
      ['new-tegomin', 'New Tegomin', 'New Tegomin · 手绘明朝'],
    ],
  },
  {
    label: 'Graphic display', fallback: 'sans-serif',
    fonts: [
      ['zcool-qingke-huangyou', 'ZCOOL QingKe HuangYou', '站酷庆科黄油体'],
      ['dela-gothic-one', 'Dela Gothic One', 'Dela Gothic One · 超粗黑体'],
      ['rampart-one', 'Rampart One', 'Rampart One · 立体描边'],
      ['stick', 'Stick', 'Stick · 折线字'],
    ],
  },
] as const;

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
  chineseSystemFonts,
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
      { id: 'han-white', label: '白 · Chinese title', glyph: '白', defaultFamily: 'yahei', chineseOnly: true, size: { min: 48, max: 138, value: 76 } },
      { id: 'han-night', label: '夜 · Chinese title', glyph: '夜', defaultFamily: 'yahei', chineseOnly: true, size: { min: 48, max: 138, value: 76 } },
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

export function fontFamiliesFor(role: (typeof designFontRoles)[number]['roles'][number]) {
  if ('glyph' in role) return [...titleWebFontFamilies, chineseSystemFonts];
  if ('chineseOnly' in role) return [chineseSystemFonts];
  return designFontFamilies;
}
