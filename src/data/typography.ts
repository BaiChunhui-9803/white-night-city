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
] as const;

export const designFontRoles = [
  {
    label: 'City',
    roles: [
      { id: 'city-title', label: 'City title', defaultFamily: 'cinzel' },
      { id: 'interior-title', label: 'Interior titles', defaultFamily: 'cinzel' },
      { id: 'panel-heading', label: 'Panel headings', defaultFamily: 'cinzel' },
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
