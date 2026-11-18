import { sceneHash, type CityRecord, type Floor, type Room, type ScenePath } from '../data/interiors';
import { element, renderRecord } from './render-record';

const dateFormat = new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const floorNumber = (floor: Floor) => String(floor.level).padStart(2, '0');

function sceneLink(text: string, path: ScenePath, className = '') {
  const link = element('a', className, text);
  link.href = sceneHash(path);
  return link;
}

export class Interior {
  private content: HTMLElement;
  private breadcrumb: HTMLElement;
  private floors: HTMLElement;
  private reduced: () => boolean;
  private stopPlayback: (() => void) | null = null;
  building: CityRecord | null = null;
  path: ScenePath | null = null;

  constructor(private stage: HTMLElement, reduced: () => boolean) {
    this.content = stage.querySelector('#interior-content')!;
    this.breadcrumb = stage.querySelector('#interior-path')!;
    this.floors = stage.querySelector('#floor-links')!;
    this.reduced = reduced;
  }

  show(building: CityRecord, path: ScenePath, focus = true): ScenePath {
    this.stopPlayback?.();
    this.stopPlayback = null;
    this.building = building;
    const floor = building.floors.find((item) => item.slug === path.floor);
    const room = floor?.rooms.find((item) => item.slug === path.room);
    this.path = { building: building.id, floor: floor?.slug, room: room?.slug };
    this.stage.dataset.interiorView = room?.kind ?? (floor ? 'floor' : 'lobby');
    this.stage.style.setProperty('--room-accent', building.accent);
    this.stage.querySelector('#interior-district')!.textContent = building.district === 'research' ? 'RESEARCH' : 'AFTER HOURS';
    this.stage.querySelector('#interior-name')!.textContent = building.name;
    const trail: { title: string; path: ScenePath }[] = [{ title: building.name, path: { building: building.id } }];
    if (floor) trail.push({ title: floor.title, path: { building: building.id, floor: floor.slug } });
    if (room) trail.push({ title: room.title, path: this.path });
    this.breadcrumb.replaceChildren(...trail.map((part, index) => {
      if (index === trail.length - 1) {
        const current = element('span', 'interior-current', part.title);
        current.setAttribute('aria-current', 'page');
        return current;
      }
      return sceneLink(part.title, part.path);
    }));
    this.floors.replaceChildren(...[...building.floors].reverse().map((item) => {
      const link = sceneLink('', { building: building.id, floor: item.slug }, 'floor-link');
      link.append(element('span', 'floor-number', floorNumber(item)), element('span', '', item.title));
      if (floor === item) link.setAttribute('aria-current', 'location');
      return link;
    }));

    this.content.replaceChildren();
    if (room && floor) {
      if (room.kind === 'timeline') this.showWall(room, floor);
      else if (room.kind === 'skills') this.showSkills(room);
      else renderRecord(building, this.content);
    } else if (floor) {
      this.showFloor(building, floor);
    } else {
      this.showLobby(building);
    }
    this.content.scrollTop = 0;
    if (focus) {
      const title = this.content.querySelector<HTMLElement>('h2');
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
    }
    return this.path;
  }

  private showLobby(building: CityRecord) {
    const lobby = element('section', 'building-lobby');
    const guide = element('div', 'interior-lead');
    guide.append(element('p', 'eyebrow', 'BUILDING LOBBY'), element('h2', '', building.category), element('p', '', building.introduction));
    const floors = element('div', 'lobby-floors');
    for (const floor of [...building.floors].reverse()) {
      const link = sceneLink('', { building: building.id, floor: floor.slug }, 'lobby-floor');
      link.append(element('span', 'floor-number', floorNumber(floor)), element('strong', '', floor.title), element('span', 'floor-summary', floor.description), element('span', 'floor-arrow', '↗'));
      floors.append(link);
    }
    lobby.append(guide, floors);
    this.content.append(lobby);
  }

  private showFloor(building: CityRecord, floor: Floor) {
    const entrance = element('section', 'floor-entrance');
    const guide = element('div', 'interior-lead');
    guide.append(element('p', 'eyebrow', 'FLOOR ' + floorNumber(floor)), element('h2', '', floor.title), element('p', '', floor.description));
    const doors = element('div', 'room-doors');
    for (const room of floor.rooms) {
      const link = sceneLink('', { building: building.id, floor: floor.slug, room: room.slug }, 'room-door');
      link.append(
        element('span', 'eyebrow', room.kind === 'timeline' ? 'PHOTO WALL' : room.kind === 'skills' ? 'WORKSHOP' : 'RECORD ROOM'),
        element('strong', '', room.title),
        element('span', 'door-description', room.description),
        element('span', 'door-enter', 'Enter →'),
      );
      doors.append(link);
    }
    entrance.append(guide, doors);
    this.content.append(entrance);
  }

  private showSkills(room: Room) {
    const view = element('section', 'skills-workshop');
    const intro = element('div', 'interior-lead');
    intro.append(element('p', 'eyebrow', 'CODEX / LOCAL SKILLS'), element('h2', '', room.title));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/skills-ui').then(({ mountSkillsWorkshop }) => {
        if (view.isConnected) mountSkillsWorkshop(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The workshop could not load. Refresh to try again.')); });
    } else {
      intro.append(element('p', '', 'A workshop for maintaining a local skill library and reviewing its activity.'));
    }
  }

  private showWall(room: Room, floor: Floor) {
    const header = element('header', 'wall-header');
    const title = element('div', '');
    title.append(element('p', 'eyebrow', 'FLOOR ' + floorNumber(floor) + ' / PHOTO WALL'), element('h2', '', room.title), element('p', 'wall-description', room.description));
    header.append(title);
    this.content.append(header);
    if (!room.entries.length) {
      const empty = element('div', 'empty-wall');
      empty.append(element('span', 'empty-frame'), element('p', '', 'The wall is empty.'));
      this.content.append(empty);
      return;
    }

    const timeline = element('ol', 'photo-timeline');
    timeline.tabIndex = 0;
    timeline.setAttribute('aria-label', 'Dated photographs and stories');
    const slides = room.entries.map((entry) => {
      const item = element('li', 'timeline-entry');
      const metadata = element('div', 'timeline-caption');
      const date = element('time', '', dateFormat.format(new Date(entry.date + 'T00:00:00Z')));
      date.dateTime = entry.date;
      metadata.append(date, element('h3', '', entry.title));
      if (entry.text) metadata.append(element('p', '', entry.text));
      const gallery = element('div', 'timeline-photos');
      gallery.dataset.count = String(entry.photos.length);
      for (const photo of entry.photos) {
        const image = element('img', '');
        image.src = photo.url;
        image.alt = photo.alt;
        image.loading = 'lazy';
        image.decoding = 'async';
        gallery.append(image);
      }
      item.append(metadata, gallery);
      return item;
    });
    timeline.append(...slides);
    this.content.append(timeline);
    if (slides.length < 2) return;
    const controls = element('div', 'wall-controls');
    const previous = element('button', 'text-link', '↑');
    const play = element('button', 'text-link', 'Play timeline');
    const next = element('button', 'text-link', '↓');
    previous.type = next.type = play.type = 'button';
    previous.setAttribute('aria-label', 'Previous timeline entry');
    next.setAttribute('aria-label', 'Next timeline entry');
    controls.append(previous, play, next);
    header.append(controls);
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
      play.textContent = 'Play timeline';
    };
    const topOf = (node: HTMLElement) => node.getBoundingClientRect().top - timeline.getBoundingClientRect().top + timeline.scrollTop;
    const currentIndex = () => slides.reduce((best, slide, index) =>
      Math.abs(topOf(slide) - timeline.scrollTop) < Math.abs(topOf(slides[best]) - timeline.scrollTop) ? index : best, 0);
    const go = (delta: number, index = currentIndex()) => {
      const nextIndex = Math.max(0, Math.min(slides.length - 1, index + delta));
      timeline.scrollTo({ top: topOf(slides[nextIndex]), behavior: this.reduced() ? 'instant' : 'smooth' });
    };
    previous.addEventListener('click', () => { stop(); go(-1); });
    next.addEventListener('click', () => { stop(); go(1); });
    timeline.addEventListener('wheel', stop, { passive: true });
    timeline.addEventListener('keydown', stop);
    timeline.addEventListener('pointerdown', stop);
    play.addEventListener('click', () => {
      if (timer) { stop(); return; }
      let index = currentIndex();
      if (index === slides.length - 1) { index = 0; go(0, index); }
      play.textContent = 'Pause timeline';
      timer = setInterval(() => {
        if (index >= slides.length - 1) { stop(); return; }
        go(0, ++index);
      }, 4400);
    });
    this.stopPlayback = stop;
  }

  clear() {
    this.stopPlayback?.();
    this.stopPlayback = null;
    this.path = null;
    this.building = null;
  }
}
