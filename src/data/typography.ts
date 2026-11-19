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
      { id: 'city-title', label: 'City title', defaultFamily: 'cinzel', selector: 'use[href="#city-lettering"]' },
      { id: 'interior-title', label: 'Interior titles', defaultFamily: 'cinzel', selector: '.interior-lead > h2, .wall-header h2, .basement-header h2' },
      { id: 'panel-heading', label: 'Panel headings', defaultFamily: 'cinzel',
        selector: '.module-sidebar h2, .workshop-editor h3, .skill-activity-heading h3, .skill-timeline h3, .layout-editor form h2, .dispatch-content :is(h3, h4)' },
    ],
  },
  {
    label: 'Records',
    roles: [
      { id: 'section-heading', label: 'Section headings', defaultFamily: 'cinzel', selector: '.section-intro h2, .article-prose h2' },
      { id: 'introduction', label: 'Introductions', defaultFamily: 'geist',
        selector: '#selected-summary, .section-lead, .reading-welcome > p:not(.eyebrow), .reading-district > header > p:last-child, .interior-lead > p:not(.eyebrow), .wall-description, .article-subtitle' },
      { id: 'card-title', label: 'Card titles', defaultFamily: 'geist', selector: '.content-card h3, .repo-heading h4' },
      { id: 'card-text', label: 'Card text', defaultFamily: 'geist', selector: '.content-card > p, .repo-history a' },
    ],
  },
  {
    label: 'Photo wall',
    roles: [
      { id: 'photo-title', label: 'Entry titles', defaultFamily: 'cinzel', selector: '.timeline-caption h3' },
      { id: 'photo-caption', label: 'Captions', defaultFamily: 'geist', selector: '.timeline-caption p' },
    ],
  },
  {
    label: 'Reading',
    roles: [
      { id: 'page-title', label: 'Page titles', defaultFamily: 'cinzel', selector: '.reading-welcome h1, .article-header h1, .not-found h1, .layout-editor h1, .photo-studio h1' },
      { id: 'article-body', label: 'Article text', defaultFamily: 'geist', selector: '.article-prose' },
      { id: 'article-opening', label: 'Article opening', defaultFamily: 'cinzel', selector: '.article-opening' },
      { id: 'article-quote', label: 'Quotes', defaultFamily: 'cinzel', selector: '.article-prose blockquote' },
      { id: 'article-signature', label: 'Signature', defaultFamily: 'cinzel', selector: '.article-signature' },
    ],
  },
] as const;
