export type PlaceId = 'about' | 'research' | 'projects' | 'notes' | 'updates' | 'links';

export interface ContentCard {
  label: string;
  title: string;
  text: string;
  tags?: string[];
  href?: string;
  linkText?: string;
}

export interface CityPlace {
  id: PlaceId;
  number: string;
  name: string;
  english: string;
  category: string;
  icon: string;
  accent: string;
  summary: string;
  introduction: string;
  x: number;
  y: number;
  cards: ContentCard[];
}

// Public identity and links remain intentionally unfilled until supplied by the owner.
export const profile = {
  name: 'White Night',
  cityName: 'White Night City',
  description: 'A flame in the dark. A branch in the light. The personal world of White Night.',
  github: '',
  email: '',
  scholar: '',
};

export const places: CityPlace[] = [
  {
    id: 'about', number: '01', name: 'The Observer', english: 'IDENTITY', category: 'Identity', icon: 'home', accent: '#b7b3a8', x: .135, y: .63,
    summary: 'The person behind the city.',
    introduction: 'I am White Night. This is a place for the questions I keep returning to, the things I build, and the thoughts I decide to leave behind.',
    cards: [
      { label: 'PERSONAL RECORD', title: 'Observe. Build. Reconsider.', text: 'This world is a personal homepage. Its districts hold research, projects, notes, and the occasional trace of everyday life. Take whichever route interests you.', tags: ['Research', 'Projects', 'Notes'] },
      { label: 'RECORD INCOMPLETE', title: 'A little more, in time.', text: 'A full biography, background, and public contact details will be added here. Until then, the city can speak for itself.' },
    ],
  },
  {
    id: 'research', number: '02', name: 'The Observatory', english: 'RESEARCH', category: 'Research', icon: 'research', accent: '#9eafb7', x: .315, y: .48,
    summary: 'Questions worth staying with.',
    introduction: 'A record of problems, ideas, and the work of understanding them. Research interests and academic publications will be collected here as they are prepared.',
    cards: [
      { label: 'RESEARCH INTERESTS', title: 'An open question.', text: 'Specific research areas have not yet been added. This record is reserved for the questions, methods, and challenges that define the work.', tags: ['To be added'] },
      { label: 'SELECTED PUBLICATIONS', title: 'The written evidence.', text: 'Publications will appear here with their abstracts, papers, code, and supporting material.', tags: ['Being compiled'] },
    ],
  },
  {
    id: 'projects', number: '03', name: 'The Workshop', english: 'PROJECTS', category: 'Projects', icon: 'projects', accent: '#b49b78', x: .49, y: .66,
    summary: 'Ideas, made tangible.',
    introduction: 'A collection of things made by hand and by code. The useful ones, the difficult ones, and the experiments that changed the next attempt.',
    cards: [
      { label: '2026 / IN PROGRESS', title: 'White Night City', text: 'This personal world. A two-dimensional city suspended between daylight and darkness, with a flame and a bare tree occupying the same place.', tags: ['Personal site', '2D world', 'Ongoing'], href: '/', linkText: 'Return to the city' },
      { label: 'UNASSIGNED', title: 'Space for the next attempt.', text: 'Further projects will be documented here, including the reason they began, the choices that shaped them, and what remains unresolved.' },
    ],
  },
  {
    id: 'notes', number: '04', name: 'The Archive', english: 'FIELD NOTES', category: 'Field notes', icon: 'notes', accent: '#a7a5b4', x: .65, y: .43,
    summary: 'Fragments kept from disappearing.',
    introduction: 'Working notes, things read, questions left open. A place to think in writing, without requiring every thought to be finished.',
    cards: [
      { label: '17 NOV 2026 / CITY JOURNAL', title: 'First Light', text: 'A few words on a city between two states: a candle in the dark, a branch in the daylight, and the space they share.', tags: ['On this world'], href: '/notes/first-light/', linkText: 'Read the entry' },
    ],
  },
  {
    id: 'updates', number: '05', name: 'The Bulletin', english: 'TRANSMISSIONS', category: 'Updates', icon: 'updates', accent: '#a4ada4', x: .79, y: .62,
    summary: 'Recent changes. Brief signals.',
    introduction: 'Small developments do not always need a long account. Some only need a date, a sentence, and a place to be found.',
    cards: [
      { label: '17 NOV 2026 / WORLD UPDATE', title: 'Duality.', text: 'The city enters its second form: an English interface, a quieter world, and two complementary states of light.', tags: ['Version 0.2'] },
    ],
  },
  {
    id: 'links', number: '06', name: 'The Outpost', english: 'OUTBOUND', category: 'Contact', icon: 'links', accent: '#91a4b2', x: .925, y: .50,
    summary: 'A way beyond the city.',
    introduction: 'Public work, external profiles, and a way to get in touch. Connections to the world beyond this one.',
    cards: [
      { label: 'GITHUB', title: 'Code & open source', text: profile.github ? 'Public repositories and ongoing work.' : 'The public GitHub profile has not yet been added.', ...(profile.github ? { href: profile.github, linkText: 'Open GitHub' } : {}) },
      { label: 'CONTACT', title: 'Leave a signal.', text: profile.email || 'A public contact address will be added here.', ...(profile.email ? { href: `mailto:${profile.email}`, linkText: 'Send an email' } : {}) },
    ],
  },
];
