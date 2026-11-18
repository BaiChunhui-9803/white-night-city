import type { CityPlace } from '../data/world';

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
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
  for (const card of record.cards) {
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
    cards.append(article);
  }
  target.replaceChildren(intro, cards);
}
