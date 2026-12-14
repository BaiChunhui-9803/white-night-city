import type { RepositoryActivity } from './repository-activity.ts';

export type PlaceId = 'about' | 'journal' | 'books' | 'interests' | 'creations' | 'links' | 'research' | 'questions' | 'publications' | 'projects' | 'notes' | 'academic' | 'dispatch' | 'writing';
export type CityDistrict = 'personal' | 'research' | 'neutral';
export const districtLabels = { research: 'Research', personal: 'After hours', neutral: 'Dispatch' } as const;
export interface ContentCard { label: string; title: string; text: string; tags?: string[]; href?: string; linkText?: string; activity?: RepositoryActivity; }
export interface CityPlace {
  id: PlaceId; number: string; district: CityDistrict; name: string; english: string; category: string;
  icon: string; accent: string; summary: string; introduction: string; cards: ContentCard[];
}

export const laboratoryPlaceholder: ContentCard = {
  label: 'RESEARCH PROJECTS',
  title: 'Methods, implementations, results.',
  text: 'Confirmed research projects and repositories will appear here, including the problem, evaluation, and links to reproducible work.',
};

// No unconfirmed biography, achievements, interests or contact addresses are invented.
export const profile = {
  name: 'White Night', cityName: 'White Night City',
  description: 'A city that stays awake. Research, personal work, and the things in between. A personal world by White Night.',
  github: '', email: '', scholar: '', cv: '',
};

export const dispatch: CityPlace = {
  id: 'dispatch', number: '13', district: 'neutral', name: 'Dispatch', english: 'PLANNING & TIME',
  category: 'Planning & time', icon: 'compass', accent: '#c7b483',
  summary: 'A checkpoint for time, plans, and training.',
  introduction: 'The board at the boundary between research and after hours.',
  cards: [{ label: 'DISPATCH BOARD', title: 'Time, agenda, and training', text: 'Enter Dispatch to view the board.', href: '/#dispatch', linkText: 'Enter Dispatch' }],
};

export const manuscript: CityPlace = {
  id: 'writing', number: '14', district: 'research', name: 'Manuscript', english: 'PAPER WRITING',
  category: 'Paper writing', icon: 'notes', accent: '#c7af83',
  summary: 'Develop the reasoning behind a paper.',
  introduction: 'Connect research motivations, challenges, scientific questions, and supporting evidence.',
  cards: [
    { label: 'RESEARCH PLANNING', title: 'Research Roadmaps', text: 'Open the writing room to work on research diagrams.',
      href: '/#manuscript/planning/roadmaps', linkText: 'Open Research Roadmaps' },
    { label: 'FIRST-DRAFT SYNTHESIS', title: 'Drafting Workbench', text: 'Compare multi-skill first drafts, blend candidate sections against writing briefs, and compile local TeX without an LLM.',
      href: '/#manuscript/polishing/drafting', linkText: 'Open Drafting Workbench' },
    { label: 'DRAFT POLISHING', title: 'Polish Workbench', text: 'Compare multi-skill paragraph rewrites, mount linked repositories and panels, and compile local TeX without an LLM.',
      href: '/#manuscript/polishing/workbench', linkText: 'Open Polish Workbench' },
  ],
};

export const places: CityPlace[] = [
  {
    id: 'about', number: '01', district: 'personal', name: 'Observer', english: 'MAIL BRIDGE & IDENTITY', category: 'Mail bridge & profile', icon: 'home', accent: '#b7b3a8',
    summary: '163 mail bridge, auto-filing, remote reply routing, and personal identity.',
    introduction: 'I am White Night. Observer houses the personal 163 SMTP/IMAP remote reply bridge — send and auto-file into Antigravity, inspect cloud headers read-only, and track session threads — alongside the after-hours personal profile.',
    cards: [
      { label: 'OBSERVER / 163 MAIL BRIDGE', title: '163 Mail & Remote Reply Bridge', text: 'Send self-to-self 163 emails with automatic Antigravity folder filing, inspect cloud folder headers read-only, track Message-ID ↔ session bindings, and audit remote reply dispatches.', tags: ['163 SMTP/IMAP', 'Antigravity', 'Local'], href: '/#observer/records/mailbox', linkText: 'Open Mail Bridge' },
      { label: 'AFTER HOURS / IDENTITY', title: 'Outside the abstract.', text: 'A place for a more personal introduction, the way I see things, and the details that do not fit an academic biography.', tags: ['Life', 'Perspective'] },
    ],
  },
  {
    id: 'journal', number: '02', district: 'personal', name: 'Journal', english: 'LIFE JOURNAL', category: 'Life journal', icon: 'notes', accent: '#a7a5b4',
    summary: 'Ordinary days. Lasting fragments.',
    introduction: 'A record of daily life, changes in perspective, and moments that might otherwise disappear. These entries belong to life, rather than a laboratory notebook.',
    cards: [
      { label: '17 NOV 2026 / CITY JOURNAL', title: 'First Light', text: 'An open window, a quiet street, and the first record left inside the city.', tags: ['On this world'], href: '/notes/first-light/', linkText: 'Read the entry' },
    ],
  },
  {
    id: 'books', number: '03', district: 'personal', name: 'Bookshelf', english: 'READING & THOUGHTS', category: 'Reading & thoughts', icon: 'notes', accent: '#a5afb4',
    summary: 'Pages kept for reasons of their own.',
    introduction: 'Personal reading, passages worth returning to, and the thoughts they leave behind. Academic literature notes live in the research notebook.',
    cards: [
      { label: 'PERSONAL READING', title: 'An unfilled shelf.', text: 'Books, excerpts, and reading notes will be collected here once selected. No reading list has been added yet.', tags: ['To be added'] },
    ],
  },
  {
    id: 'interests', number: '04', district: 'personal', name: 'Cabinet', english: 'ENCOUNTERS', category: 'Encounters', icon: 'branch', accent: '#bdaf8a',
    summary: 'Places, discoveries, and personal milestones.',
    introduction: 'A collection of things seen, noticed, and done. Each room keeps its own timeline.',
    cards: [
      { label: 'PHOTO WALLS', title: 'Encounters', text: 'Explore the floors of Cabinet to find personal photos and the stories that go with them.', href: '/#cabinet', linkText: 'Enter Cabinet' },
    ],
  },
  {
    id: 'creations', number: '05', district: 'personal', name: 'Studio', english: 'PERSONAL CREATIONS', category: 'Network, camera & services', icon: 'projects', accent: '#b49b78',
    summary: 'Network diagnostics, local camera surveillance, agent skills, and site services.',
    introduction: 'Personal systems and after-hours engineering: local Clash Verge traffic monitoring, Yawcam Ai webcam surveillance, agent skill maintenance, and site service controls.',
    cards: [
      { label: 'NETWORK / TRAFFIC MONITOR', title: 'Split-Tunnel Audit & Traffic Monitor', text: 'Inspect Clash Verge routing chains, per-process Direct vs Proxy attribution, anomalous split-tunneling, and Global Extend Script rules.', tags: ['Clash Verge', 'Mihomo', 'Local'], href: '/#studio/network/monitor', linkText: 'Open Traffic Monitor' },
      { label: 'NETWORK / CAMERA SERVICE', title: 'Local Camera & Yawcam Ai Service', text: 'Start and monitor the local Yawcam Ai NVR, preview USB webcams directly in browser, and scan LAN/VPN QR links for mobile viewing.', tags: ['Yawcam Ai', 'Webcam', 'Local'], href: '/#studio/network/camera', linkText: 'Open Camera Service' },
      { label: '2026 / PERSONAL BUILD', title: 'White Night City', text: 'Research and personal buildings hold the records of a city in perpetual night. A small cat guides each visit.', tags: ['Personal site', 'Ongoing'], href: '/', linkText: 'Return to the city' },
    ],
  },
  {
    id: 'links', number: '06', district: 'personal', name: 'Outpost', english: 'COMPANION & CONNECTIONS', category: 'Companion & connections', icon: 'links', accent: '#91a4b2',
    summary: 'A window lit for a growing companion.',
    introduction: 'Visit the companion room or browse connections beyond the city.',
    cards: [
      { label: 'ELSEWHERE', title: 'Other places.', text: 'Public personal links will be added here.' },
      { label: 'CONTACT', title: 'Leave a signal.', text: profile.email || 'A public contact address has not yet been added.', ...(profile.email ? { href: `mailto:${profile.email}`, linkText: 'Send an email' } : {}) },
    ],
  },
  {
    id: 'research', number: '07', district: 'research', name: 'Researcher', english: 'RESEARCH IDENTITY', category: 'Research profile', icon: 'research', accent: '#9eafb7',
    summary: 'The academic side of the same person.',
    introduction: 'An introduction to my research identity and academic background. Personal stories and interests live a few streets away in the same city.',
    cards: [
      { label: 'ACADEMIC PROFILE', title: 'Background & trajectory', text: 'Research role, affiliation, education, and academic experience will be added once the public biography is ready.', tags: ['To be added'] },
    ],
  },
  {
    id: 'questions', number: '08', district: 'research', name: 'Observatory', english: 'RESEARCH DIRECTIONS', category: 'Research directions', icon: 'compass', accent: '#a1b1b8',
    summary: 'Questions worth staying with.',
    introduction: 'The problems, ideas, and methods that define the research. A place to explain what is being investigated, why it matters, and what remains unresolved.',
    cards: [
      { label: 'RESEARCH INTERESTS', title: 'An open question.', text: 'Specific research directions will be added here, together with the underlying questions and methods.' },
    ],
  },
  {
    id: 'publications', number: '09', district: 'research', name: 'Library', english: 'PUBLICATIONS', category: 'Publications', icon: 'notes', accent: '#b8b6a7',
    summary: 'The published record.',
    introduction: 'Papers and academic outputs, with their abstracts and public supporting material.',
    cards: [
      { label: 'SELECTED PUBLICATIONS', title: 'Evidence, in writing.', text: 'The publication list is being compiled. Confirmed papers will be listed with venue, year, links, and code where available.', tags: ['Being compiled'] },
    ],
  },
  {
    id: 'projects', number: '10', district: 'research', name: 'Laboratory', english: 'EXPERIMENTS & CODE', category: 'Experiments & code', icon: 'projects', accent: '#b49b78',
    summary: 'Ideas tested against reality.',
    introduction: 'Research projects, implementations, experiment records, and open-source work. Personal creative builds belong to the studio down the street.',
    cards: [laboratoryPlaceholder],
  },
  {
    id: 'notes', number: '11', district: 'research', name: 'Notebook', english: 'RESEARCH NOTES', category: 'Research notes', icon: 'notes', accent: '#9faeb6',
    summary: 'The thinking behind the result.',
    introduction: 'Literature notes, derivations, experiment observations, and technical thinking. This is the research notebook; everyday reflection lives in the personal journal.',
    cards: [
      { label: 'WORKING MATERIAL', title: 'A notebook, still open.', text: 'Research notes and literature summaries will be added as they are prepared for public reading.', tags: ['To be added'] },
    ],
  },
  {
    id: 'academic', number: '12', district: 'research', name: 'Network', english: 'ACADEMIC LINKS', category: 'Academic links', icon: 'links', accent: '#91a4b2',
    summary: 'Connect through the work.',
    introduction: 'Academic profiles, a public CV, research code, and professional contact information.',
    cards: [
      { label: 'PROFILES & CV', title: 'The public academic record.', text: 'Scholar profiles and a public CV have not yet been added.' },
      { label: 'RESEARCH CODE', title: 'Open implementations.', text: profile.github ? 'Public repositories and research implementations.' : 'A research GitHub profile has not yet been supplied.', ...(profile.github ? { href: profile.github, linkText: 'Open GitHub' } : {}) },
    ],
  },
  dispatch, manuscript,
];
