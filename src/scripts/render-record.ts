import type { CityPlace } from '../data/world';

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}
export function renderRecord(record: CityPlace, target: HTMLElement) {
  const intro = element('div', 'section-intro');
  const label = element('p', 'eyebrow', record.english);
  label.append(element('span', '', `${record.district === 'research' ? 'RESEARCH' : 'AFTER HOURS'} / ${record.number}`));
  intro.append(label, element('h2', '', record.category), element('p', 'section-lead', record.introduction));
  const cards = element('div', 'content-cards');
  const projects = record.id === 'projects' ? record.cards.filter((card) => card.activity) : [];
  const remaining = record.id === 'projects' ? record.cards.filter((card) => !card.activity) : record.cards;
  for (const card of remaining) {
    const article = element('article', 'content-card');
    article.append(element('span', 'card-label', card.label), element('h3', '', card.title), element('p', '', card.text));
    if (card.tags?.length) {
      const tags = element('div', 'tags');
      tags.append(...card.tags.map((tag) => element('span', '', tag)));
      article.append(tags);
    }
    if (card.href && /^(\/(?!\/)|https?:\/\/|mailto:)/i.test(card.href)) {
      const link = element('a', 'text-link', `${card.linkText ?? 'Read more'} ↗`);
      link.href = card.href;
      if (/^https?:\/\//i.test(card.href)) { link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      article.append(link);
    }
    if (card.activity) {
      const activity = document.createElement('repository-timeline');
      activity.dataset.repository = card.activity.repository;
      activity.dataset.commits = JSON.stringify(card.activity.commits);
      article.append(activity);
    }
    cards.append(article);
  }
  target.replaceChildren(intro);
  if (record.id === 'projects') {
    const catalog = document.createElement('repository-catalog');
    catalog.dataset.projects = JSON.stringify(projects);
    target.append(catalog);
  }
  if (remaining.length) target.append(cards);
}
