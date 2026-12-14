import { constructionLabels, sceneHash, type CityRecord, type ConstructionStage, type Floor, type Room, type ScenePath } from '../data/interiors';
import { element, renderRecord } from './render-record';

const dateFormat = new Intl.DateTimeFormat('en', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const roomLabels = { timeline: 'Photo wall', skills: 'Workshop', agency: 'Service controls', authorization: 'Service access', biweekly: 'Period calendar', 'module-catalog': 'Report exports', network: 'Traffic monitor', camera: 'Camera service', 'mail-bridge': 'Codex × agy', companion: 'Habitat', 'experiment-console': 'Server operations', roadmaps: 'Diagram editor', 'report-builder': 'Report assembly', 'draft-workbench': 'Draft & TeX', 'polish-workbench': 'Polish & TeX', record: 'Record room', reserved: 'Reserved' } as const;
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
  private basement: { go: (floor: Floor, smooth: boolean) => ScenePath; dispose: () => void } | null = null;
  building: CityRecord | null = null;
  path: ScenePath | null = null;

  constructor(private stage: HTMLElement, reduced: () => boolean, private onFloorScroll: (path: ScenePath) => void) {
    this.content = stage.querySelector('#interior-content')!;
    this.breadcrumb = stage.querySelector('#interior-path')!;
    this.floors = stage.querySelector('#floor-links')!;
    this.reduced = reduced;
  }

  show(building: CityRecord, path: ScenePath, focus = true): ScenePath {
    const floor = building.floors.find((item) => item.slug === path.floor) ?? building.floors[0];
    const room = floor?.rooms.find((item) => item.slug === path.room);
    if (this.basement && this.building === building && floor && !room) {
      return this.basement.go(floor, true);
    }
    this.basement?.dispose();
    this.basement = null;
    this.stopPlayback?.();
    this.stopPlayback = null;
    this.closeRoom?.();
    this.closeRoom = null;
    this.building = building;
    this.stage.dataset.interiorView = building.layout === 'board' ? 'board' : room?.kind ?? 'basement';
    this.stage.style.setProperty('--room-accent', building.accent);
    this.floors.replaceChildren(...building.floors.map((item) =>
      sceneLink(item.title, { building: building.id, floor: item.slug }, 'floor-link')));
    const location = this.setLocation(building, floor, room);

    this.content.replaceChildren();
    if (building.layout === 'board') {
      this.showBoard(building);
    } else if (room && floor) {
      if (room.kind === 'timeline') this.showWall(room);
      else if (room.kind === 'skills') this.showSkills(room);
      else if (room.kind === 'agency') this.showAgency(room);
      else if (room.kind === 'authorization') this.showAuthorization(room);
      else if (room.kind === 'biweekly') this.showBiweekly(room);
      else if (room.kind === 'module-catalog') this.showModuleCatalog(room);
      else if (room.kind === 'network') this.showNetwork(room);
      else if (room.kind === 'camera') this.showCamera(room);
      else if (room.kind === 'mail-bridge') this.showMailBridge(room);
      else if (room.kind === 'companion') this.showCompanion();
      else if (room.kind === 'experiment-console') this.showExperimentConsole(room);
      else if (room.kind === 'roadmaps') this.showRoadmaps(room);
      else if (room.kind === 'report-builder') this.showReportBuilder(room);
      else if (room.kind === 'draft-workbench') this.showDraftWorkbench(room);
      else if (room.kind === 'polish-workbench') this.showPolishWorkbench(room);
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
      const title = this.content.querySelector<HTMLElement>('h2, .basement-viewport');
      if (title) {
        if (title.matches('h2')) title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
    }
    return location;
  }

  private setLocation(building: CityRecord, floor?: Floor, room?: Room) {
    const path = { building: building.id, floor: floor?.slug, room: room?.slug };
    this.path = path;
    const trail: { title: string; path: ScenePath }[] = [{ title: building.name, path: { building: building.id } }];
    if (floor) trail.push({ title: floor.title, path: { building: building.id, floor: floor.slug } });
    if (room) trail.push({ title: room.kind === 'mail-bridge' ? 'Collaboration' : room.title, path });
    this.breadcrumb.replaceChildren(...trail.map((part, index) => {
      const current = index === trail.length - 1;
      const crumb = current ? element('span', 'interior-current', part.title) : sceneLink(part.title, part.path);
      if (current) crumb.setAttribute('aria-current', 'page');
      if (index === 0) crumb.id = 'interior-name';
      return crumb;
    }));
    for (const [index, link] of [...this.floors.children].entries()) {
      if (floor === building.floors[index]) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    return path;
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

  private showAuthorization(room: Room) {
    const view = element('section', 'authorization-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/authorization-ui').then(({ mountAuthorization }) => {
        if (view.isConnected) this.closeRoom = mountAuthorization(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'Authorization controls could not be loaded.')); });
    } else {
      view.append(element('p', 'section-lead', 'Local service authorization is available in the local preview.'));
    }
  }

  private showNetwork(room: Room) {
    const view = element('section', 'network-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('p', 'eyebrow', 'STUDIO / LOCAL NETWORK'), element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/network-ui').then(({ mountNetworkMonitor }) => {
        if (view.isConnected && this.path?.room === room.slug) this.closeRoom = mountNetworkMonitor(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'Network monitor could not be loaded.')); });
    } else {
      view.append(element('p', 'section-lead', 'Local Clash Verge traffic monitoring and split-tunnel auditing are available in the local preview.'));
    }
  }

  private showCamera(room: Room) {
    const view = element('section', 'camera-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('p', 'eyebrow', 'STUDIO / LOCAL CAMERA SERVICE'), element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/camera-ui').then(({ mountCameraService }) => {
        if (view.isConnected && this.path?.room === room.slug) this.closeRoom = mountCameraService(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'Camera service console could not be loaded.')); });
    } else {
      view.append(element('p', 'section-lead', 'Local Yawcam Ai camera service controls and USB webcam preview are available in the local preview.'));
    }
  }

  private showMailBridge(room: Room) {
    const view = element('section', 'mail-bridge-room');
    const intro = element('div', 'interior-lead');
    const agents = element('div', 'mw-agents');
    agents.append(element('span', 'mw-codex', 'Codex'), element('span', 'mw-pair', '×'), element('span', 'mw-agy', 'agy'));
    intro.append(element('h2', '', '任务协作'), agents);
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/mail-bridge-ui').then(({ mountMailBridge }) => {
        if (view.isConnected && this.path?.room === room.slug) this.closeRoom = mountMailBridge(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', '无法载入任务协作时间轴。')); });
    } else {
      view.append(element('p', 'section-lead', '在本机预览中查看 Codex 与 agy 的协作时间轴、邮件和交接记录。'));
    }
  }

  private showBiweekly(room: Room) {
    const view = element('section', 'biweekly-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/biweekly-ui').then(({ mountBiweekly }) => {
        if (view.isConnected) this.closeRoom = mountBiweekly(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The calendar could not be loaded.')); });
    }
  }

  private showModuleCatalog(room: Room) {
    const view = element('section', 'module-catalog-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/module-catalog-ui').then(({ mountModuleCatalog }) => {
        if (view.isConnected) this.closeRoom = mountModuleCatalog(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', 'section-lead', 'The route catalogue could not load.')); });
    } else view.append(element('p', 'section-lead', 'Reports are available in the local preview.'));
  }

  private showExperimentConsole(room: Room) {
    const view = element('section', 'experiment-console-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/experiment-console-ui').then(({ mountExperimentConsole }) => {
        if (view.isConnected) this.closeRoom = mountExperimentConsole(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The experiment console could not be loaded.')); });
    } else view.append(element('p', 'section-lead', 'The local preview provides the live console.'));
  }

  private showRoadmaps(room: Room) {
    const view = element('section', 'roadmap-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/roadmap-ui').then(({ mountRoadmaps }) => {
        if (view.isConnected) this.closeRoom = mountRoadmaps(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The roadmap editor could not be loaded.')); });
    } else view.append(element('p', 'section-lead', 'The roadmap editor and your drafts are available in the local preview.'));
  }

  private showReportBuilder(room: Room) {
    const view = element('section', 'report-builder-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/report-builder-ui').then(({ mountReportBuilder }) => {
        if (view.isConnected) this.closeRoom = mountReportBuilder(view);
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The report builder could not load.')); });
    } else view.append(element('p', 'section-lead', 'The report builder is available in the local preview.'));
  }

  private showDraftWorkbench(room: Room) {
    const view = element('section', 'draft-workbench-room polish-workbench-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/report-polish-ui').then(({ mountReportPolishWorkbench }) => {
        if (view.isConnected) this.closeRoom = mountReportPolishWorkbench(view, { embeddedInCity: true, stage: 'draft' });
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The drafting workbench could not load.')); });
    } else view.append(element('p', 'section-lead', 'The multi-skill drafting workbench and local TeX compiler are available in the local preview.'));
  }

  private showPolishWorkbench(room: Room) {
    const view = element('section', 'polish-workbench-room');
    const intro = element('div', 'interior-lead');
    intro.append(element('h2', '', room.title), element('p', '', room.description));
    view.append(intro);
    this.content.append(view);
    if (import.meta.env.DEV) {
      void import('../studio/report-polish-ui').then(({ mountReportPolishWorkbench }) => {
        if (view.isConnected) this.closeRoom = mountReportPolishWorkbench(view, { embeddedInCity: true, stage: 'polish' });
      }).catch(() => { if (view.isConnected) view.append(element('p', '', 'The polish workbench could not load.')); });
    } else view.append(element('p', 'section-lead', 'The multi-skill polish workbench and local TeX compiler are available in the local preview.'));
  }

  private showCompanion() {
    const view = element('section', 'companion-room');
    view.append(element('h2', '', 'Companion'));
    this.content.append(view);
    void import('../studio/companion-ui').then(({ mountCompanion }) => {
      if (view.isConnected) this.closeRoom = mountCompanion(view);
    }).catch(() => {
      if (view.isConnected) view.append(element('p', '', 'The companion room could not be loaded.'));
    });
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
    header.append(element('p', 'eyebrow', building.floors.length + (building.floors.length === 1 ? ' FLOOR' : ' FLOORS')));
    if (building.floors.length > 1) {
      const hint = element('p', 'basement-hint');
      hint.append(element('span', 'basement-keys', 'Scroll or use ↑ ↓'), element('span', 'basement-touch', 'Swipe to browse'));
      header.append(hint);
    }
    const viewport = element('div', 'basement-viewport');
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'region');
    viewport.setAttribute('aria-label', building.name + ' floors');
    const stack = element('div', 'basement-stack');
    const levels = building.floors.map((floor) => {
      const level = element('section', 'basement-level');
      level.dataset.floor = floor.slug;
      level.dataset.selected = String(floor === selected);
      level.dataset.reserved = String(!!floor.reserved);
      const path = { building: building.id, floor: floor.slug };
      const sign = sceneLink('', path, 'basement-sign');
      sign.setAttribute('aria-label', 'Select floor ' + floor.title);
      if (floor === selected) sign.setAttribute('aria-current', 'location');
      sign.append(element('strong', '', floor.title));
      const fixtures = element('div', 'basement-doors');
      for (const room of floor.rooms) {
        const doorway = sceneLink('', { ...path, room: room.slug }, 'basement-door');
        doorway.dataset.room = room.slug;
        doorway.dataset.kind = room.kind;
        doorway.dataset.stage = room.stage;
        const title = room.kind === 'mail-bridge' ? 'Collaboration' : room.title;
        doorway.setAttribute('aria-label', 'Enter room ' + title);
        doorway.title = room.kind === 'mail-bridge' ? 'Codex 与 agy 的工作轮次、邮件与交接记录' : room.description;
        const frame = element('span', 'basement-doorframe');
        frame.setAttribute('aria-hidden', 'true');
        frame.append(element('span', 'basement-lamp'), element('span', 'basement-handle'));
        doorway.append(element('strong', '', title), element('small', '', roomLabels[room.kind]), frame, stageSign(room.stage));
        fixtures.append(doorway);
      }
      const stairwell = element('div', 'basement-stairs');
      stairwell.setAttribute('aria-hidden', 'true');
      stairwell.innerHTML = stairs;
      level.append(sign, fixtures, stairwell);
      level.addEventListener('click', (event) => {
        if (this.path?.floor !== floor.slug && event.target instanceof Element && !event.target.closest('a')) location.hash = sceneHash(path);
      });
      return { floor, level, sign, center: 0 };
    });
    stack.append(...levels.map(({ level }) => level));
    viewport.append(stack);
    basement.append(header, viewport);
    this.content.append(basement);

    let current = selected;
    let destination: number | null = null;
    let wheelTarget: number | null = null;
    let frame = 0;
    let lastFrame = 0;
    let focusLine = 0;
    let lightReach = 1;
    const events = new AbortController();

    const select = (floor: Floor) => {
      if (current === floor) return this.path!;
      current = floor;
      for (const item of levels) {
        const active = item.floor === floor;
        item.level.dataset.selected = String(active);
        if (active) item.sign.setAttribute('aria-current', 'location');
        else item.sign.removeAttribute('aria-current');
      }
      return this.setLocation(building, floor);
    };
    const paint = () => {
      const focus = viewport.scrollTop + focusLine;
      let nearest = levels[0];
      let closest = Infinity;
      for (const item of levels) {
        const distance = Math.abs(item.center - focus);
        const light = Math.max(0, 1 - distance / lightReach);
        item.level.style.setProperty('--floor-light', light.toFixed(3));
        if (distance < closest) {
          nearest = item;
          closest = distance;
        }
      }
      // Keep the requested URL while a deliberate jump passes other floors.
      if (destination !== null) {
        if (Math.abs(viewport.scrollTop - destination) <= 1) destination = null;
        return;
      }
      if (nearest.floor !== current) this.onFloorScroll(select(nearest.floor));
    };
    const go = (floor: Floor, smooth: boolean) => {
      wheelTarget = null;
      const path = select(floor);
      const target = levels.find((item) => item.floor === floor)!;
      destination = Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, target.center - focusLine));
      viewport.scrollTo({ top: destination, behavior: smooth && !this.reduced() ? 'smooth' : 'instant' });
      paint();
      return path;
    };
    const measure = () => {
      const height = viewport.clientHeight;
      const firstHeight = levels[0].level.offsetHeight;
      const lastHeight = levels.at(-1)!.level.offsetHeight;
      focusLine = Math.round(height * .43);
      lightReach = Math.max(1, height * .5, firstHeight);
      // Give both ends of the stack room to reach the same focus line.
      viewport.style.paddingTop = Math.max(0, Math.round(focusLine - firstHeight / 2)) + 'px';
      viewport.style.paddingBottom = Math.max(0, Math.round(height - focusLine - lastHeight / 2)) + 'px';
      for (const item of levels) item.center = item.level.offsetTop + item.level.offsetHeight / 2;
      go(current, false);
    };
    const update = (time: number) => {
      frame = 0;
      if (wheelTarget !== null) {
        const remaining = wheelTarget - viewport.scrollTop;
        if (Math.abs(remaining) <= 1 || this.reduced()) {
          viewport.scrollTop = wheelTarget;
          wheelTarget = null;
        } else {
          const elapsed = Math.max(1, time - lastFrame);
          const step = Math.max(1, Math.abs(remaining) * (1 - Math.exp(-elapsed / 42)));
          viewport.scrollTop += Math.sign(remaining) * step;
          frame = requestAnimationFrame(update);
        }
      }
      lastFrame = time;
      paint();
    };
    const schedule = () => {
      if (frame) return;
      lastFrame = performance.now();
      frame = requestAnimationFrame(update);
    };
    viewport.addEventListener('scroll', schedule, { signal: events.signal, passive: true });
    const interrupt = () => {
      wheelTarget = null;
      if (destination === null) return;
      viewport.scrollTo({ top: viewport.scrollTop, behavior: 'instant' });
      destination = null;
      paint();
    };
    viewport.addEventListener('wheel', (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      if (destination !== null) interrupt();
      const limit = viewport.scrollHeight - viewport.clientHeight;
      if (this.reduced() || !event.cancelable || limit <= 0) {
        wheelTarget = null;
        return;
      }
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight
        : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      wheelTarget = Math.max(0, Math.min(limit, (wheelTarget ?? viewport.scrollTop) + event.deltaY * unit));
      schedule();
    }, { signal: events.signal, passive: false });
    for (const event of ['pointerdown', 'focusin']) {
      viewport.addEventListener(event, interrupt, { signal: events.signal, passive: true });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport, { box: 'border-box' });
    for (const { level } of levels) observer.observe(level);
    this.basement = { go, dispose: () => {
      events.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
    } };
  }

  private showReserved(room: Room) {
    const view = element('section', 'interior-lead');
    view.append(element('p', 'eyebrow', 'RESERVED'), element('h2', '', room.title), element('p', '', room.description));
    this.content.append(view);
  }

  private showSkills(room: Room) {
    const view = element('section', 'skills-workshop');
    const intro = element('div', 'interior-lead');
    intro.append(element('p', 'eyebrow', 'CODEX & ANTIGRAVITY / LOCAL SKILLS'), element('h2', '', room.title));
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

  private showWall(room: Room) {
    const header = element('header', 'wall-header');
    const title = element('div', '');
    title.append(element('p', 'eyebrow', 'PHOTO WALL'), element('h2', '', room.title), element('p', 'wall-description', room.description));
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
    this.basement?.dispose();
    this.basement = null;
    this.stopPlayback?.();
    this.stopPlayback = null;
    this.closeRoom?.();
    this.closeRoom = null;
    this.content.replaceChildren();
    this.path = null;
    this.building = null;
  }
}
