import { constructionLabels, sceneHash, type CityRecord, type ConstructionStage, type Floor, type Room, type ScenePath } from '../data/interiors';
import { districtLabels } from '../data/world';
import { element, renderRecord } from './render-record';

const dateFormat = new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const floorNumber = (floor: Floor) => 'B' + String(floor.level).padStart(2, '0');
const roomLabels = { timeline: 'Photo wall', skills: 'Workshop', agency: 'Service controls', record: 'Record room', reserved: 'Reserved' } as const;
const stairs = '<svg viewBox="0 0 84 164" aria-hidden="true" preserveAspectRatio="none"><path d="M5 155h12v-16h12v-16h12v-16h12V91h12V75h12m-72 63 67-83M7 115l63-78M8 146v-35m25 4V82m25 2V52m20 18V35M2 157h81"/><path d="M8 18h66m-52 0v13m39-13v13"/></svg>';

function stageSign(status: ConstructionStage) {
  const sign = element('span', 'interior-stage', constructionLabels[status]);
  sign.dataset.stage = status;
  sign.prepend(element('i', ''));
  sign.querySelector('i')?.setAttribute('aria-hidden', 'true');
  return sign;
}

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
  private closeRoom: (() => void) | null = null;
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
    this.closeRoom?.();
    this.closeRoom = null;
    this.building = building;
    const floor = building.floors.find((item) => item.slug === path.floor) ?? building.floors[0];
    const room = floor?.rooms.find((item) => item.slug === path.room);
    this.path = { building: building.id, floor: floor?.slug, room: room?.slug };
    this.stage.dataset.interiorView = building.layout === 'board' ? 'board' : room?.kind ?? 'basement';
    this.stage.style.setProperty('--room-accent', building.accent);
    this.stage.querySelector('#interior-district')!.textContent = districtLabels[building.district].toUpperCase();
    this.stage.querySelector('#interior-name')!.textContent = building.name;
    const trail: { title: string; path: ScenePath }[] = [{ title: building.name, path: { building: building.id } }];
    if (floor) trail.push({ title: floorNumber(floor) + ' ' + floor.title, path: { building: building.id, floor: floor.slug } });
    if (room) trail.push({ title: room.title, path: this.path });
    this.breadcrumb.replaceChildren(...trail.map((part, index) => {
      if (index === trail.length - 1) {
        const current = element('span', 'interior-current', part.title);
        current.setAttribute('aria-current', 'page');
        return current;
      }
      return sceneLink(part.title, part.path);
    }));
    this.floors.replaceChildren(...building.floors.map((item) => {
      const link = sceneLink('', { building: building.id, floor: item.slug }, 'floor-link');
      link.append(element('span', 'floor-number', floorNumber(item)), element('span', '', item.title));
      link.title = constructionLabels[item.stage];
      if (floor === item) link.setAttribute('aria-current', 'location');
      return link;
    }));

    this.content.replaceChildren();
    if (building.layout === 'board') {
      this.showBoard(building);
    } else if (room && floor) {
      if (room.kind === 'timeline') this.showWall(room, floor);
      else if (room.kind === 'skills') this.showSkills(room);
      else if (room.kind === 'agency') this.showAgency(room);
      else if (room.kind === 'reserved') this.showReserved(room);
      else {
        renderRecord(building, this.content);
        if (import.meta.env.DEV && building.id === 'projects' && floor.slug === 'records' && room.slug === 'archive') {
          const git = element('section', 'laboratory-git dispatch-git');
          const intro = this.content.querySelector('.section-intro');
          if (intro) intro.after(git);
          else this.content.prepend(git);
          void import('../studio/dispatch-git-ui').then(({ mountLaboratoryGit }) => {
            if (git.isConnected) this.closeRoom = mountLaboratoryGit(git);
          }).catch(() => { if (git.isConnected) git.append(element('p', 'dispatch-muted', 'Local Git activity is unavailable.')); });
        }
      }
    } else if (floor) {
      this.showBasement(building, floor);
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

  private showAgency(room: Room) {
    const view = element('section', 'agency-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/agency-ui').then(({ mountAgency }) => {
        if (view.isConnected) this.closeRoom = mountAgency(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'Service controls could not be loaded.')); });
    }
  }

  private showBoard(building: CityRecord) {
    const board = element('section', 'dispatch-board');
    const header = element('header', 'dispatch-header');
    header.append(element('h2', '', building.name), element('p', 'eyebrow', 'ACTIVITY · AGENDA · TRAINING'));
    board.append(header);
    this.content.append(board);
    if (import.meta.env.DEV) {
      void import('../studio/dispatch-ui').then(({ mountDispatch }) => {
        if (board.isConnected && this.building === building) this.closeRoom = mountDispatch(board);
      }).catch(() => { if (board.isConnected) board.append(element('p', '', 'The board could not load. Refresh to try again.')); });
    } else {
      board.append(element('p', 'section-lead', 'A board for working time, upcoming plans, and training records.'));
    }
  }

  floorInDirection(direction: -1 | 1) {
    const building = this.building;
    if (!building || !this.path || this.path.room) return null;
    const index = building.floors.findIndex((floor) => floor.slug === this.path?.floor);
    const next = building.floors[index + direction];
    return next ? { building: building.id, floor: next.slug } : null;
  }

  private showBasement(building: CityRecord, selected: Floor) {
    const basement = element('section', 'basement');
    const header = element('header', 'basement-header');
    const title = element('div', '');
    title.append(element('p', 'eyebrow', building.floors.length + (building.floors.length === 1 ? ' FLOOR' : ' FLOORS')), element('h2', '', 'Basement'));
    const controls = element('div', 'basement-controls');
    controls.append(element('span', '', 'Select floor'));
    for (const [direction, arrow, label] of [[-1, '↑', 'Move up one floor'], [1, '↓', 'Move down one floor']] as const) {
      const step = this.floorInDirection(direction);
      const control = step ? sceneLink(arrow, step, 'basement-step') : element('span', 'basement-step', arrow);
      control.setAttribute('aria-label', label);
      if (!step) control.setAttribute('aria-disabled', 'true');
      controls.append(control);
    }
    header.append(title, controls);
    const stack = element('div', 'basement-stack');
    stack.setAttribute('aria-label', 'Basement cross section');
    const start = Math.max(0, building.floors.indexOf(selected) - 1);
    for (const floor of building.floors.slice(start, start + 2)) {
      const level = element('section', 'basement-level');
      level.dataset.floor = floor.slug;
      level.dataset.selected = String(floor === selected);
      level.dataset.reserved = String(!!floor.reserved);
      level.dataset.stage = floor.stage;
      const path = { building: building.id, floor: floor.slug };
      const sign = sceneLink('', path, 'basement-sign');
      sign.setAttribute('aria-label', 'Select floor ' + floorNumber(floor) + ' ' + floor.title);
      if (floor === selected) sign.setAttribute('aria-current', 'location');
      sign.append(element('span', '', floorNumber(floor)), element('strong', '', floor.title));
      sign.append(stageSign(floor.stage));
      const fixtures = element('div', 'basement-doors');
      for (const room of floor.rooms) {
        const doorway = sceneLink('', { ...path, room: room.slug }, 'basement-door');
        doorway.dataset.room = room.slug;
        doorway.dataset.kind = room.kind;
        doorway.dataset.stage = room.stage;
        doorway.setAttribute('aria-label', 'Enter room ' + room.title);
        doorway.title = room.description;
        const frame = element('span', 'basement-doorframe');
        frame.setAttribute('aria-hidden', 'true');
        frame.append(element('span', 'basement-lamp'), element('span', 'basement-handle'));
        doorway.append(element('strong', '', room.title), element('small', '', roomLabels[room.kind]), frame, stageSign(room.stage));
        fixtures.append(doorway);
      }
      const stairwell = element('div', 'basement-stairs');
      stairwell.setAttribute('aria-hidden', 'true');
      stairwell.innerHTML = stairs;
      level.append(sign, fixtures, stairwell);
      level.addEventListener('click', (event) => {
        if (floor !== selected && event.target instanceof Element && !event.target.closest('a')) location.hash = sceneHash(path);
      });
      stack.append(level);
    }
    basement.append(header, stack);
    this.content.append(basement);
  }

  private showReserved(room: Room) {
    const view = element('section', 'interior-lead');
    view.append(element('p', 'eyebrow', 'RESERVED'), element('h2', '', room.title), element('p', '', room.description));
    this.content.append(view);
  }

  private showSkills(room: Room) {
    const view = element('section', 'skills-workshop');
    const intro = element('div', 'interior-lead');
    intro.append(element('p', 'eyebrow', 'CODEX / LOCAL SKILLS'), element('h2', '', room.title));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/skills-ui').then(({ mountSkillsWorkshop }) => {
        if (view.isConnected && this.path?.room === room.slug) this.closeRoom = mountSkillsWorkshop(view);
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
    this.closeRoom?.();
    this.closeRoom = null;
    this.path = null;
    this.building = null;
  }
}
