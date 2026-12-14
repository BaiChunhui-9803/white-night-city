import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dispatch, laboratoryPlaceholder, manuscript, places, type CityPlace } from '../data/world.ts';
import { researchProjects } from '../data/research-projects.ts';
import { authorizationScene, cameraScene, companionScene, constructionLabels, draftWorkbenchScene, mailBridgeScene, MAX_BASEMENT_FLOORS, moduleCatalogScene, networkScene, parseSceneHash, polishWorkbenchScene, reportBuilderScene, roadmapScene, sceneHash, type CityRecord, type Floor, type Room, type TimelineEntry } from '../data/interiors.ts';
import { schema } from './schema.ts';

export const contentDirectory = () => resolve(process.env.WNC_CONTENT_DIR ?? 'local-content');
const mediaDirectory = () => join(contentDirectory(), 'photos');
const mediaName = /^[a-f0-9-]{36}\.(?:jpg|png|webp)$/;
const citySchemaVersion = 28;

type RoomSeed = Omit<Room, 'entries' | 'stage'>;
type FloorSeed = Omit<Floor, 'rooms' | 'stage'> & { rooms: RoomSeed[] };
const timeline = (slug: string, title: string, description: string): RoomSeed => ({ slug, title, description, kind: 'timeline' });
const encounters: FloorSeed[] = [
  { slug: 'places', level: 1, title: 'Places', description: 'The places that stayed with me.', rooms: [
    timeline('city-walks', 'City walks', 'Streets, corners, and other places seen on foot.'),
    timeline('further-afield', 'Further afield', 'Notes and photographs from farther away.'),
  ] },
  { slug: 'discoveries', level: 2, title: 'Discoveries', description: 'Things encountered in ordinary days.', rooms: [
    timeline('small-things', 'Small things', 'A wall for details that could have gone unnoticed.'),
    timeline('exhibitions', 'Exhibitions', 'Objects, shows, and rooms worth remembering.'),
  ] },
  { slug: 'milestones', level: 3, title: 'Milestones', description: 'Personal achievements and memorable firsts.', rooms: [
    timeline('firsts', 'Firsts', 'A record of milestones, in the order they happened.'),
  ] },
];

const recordFloorTitles: Partial<Record<CityPlace['id'], string>> = {
  about: 'Personal profile',
  journal: 'Journal entries',
  books: 'Books & excerpts',
  creations: 'Network',
  links: 'Companion & connections',
  research: 'Academic background',
  questions: 'Research questions',
  publications: 'Papers & publications',
  projects: 'Experiments & servers',
  notes: 'Literature & notes',
  academic: 'Profiles & CV',
};

const futureFloorTitles: Partial<Record<CityPlace['id'], readonly string[]>> = {
  about: ['Personal stories'],
  journal: ['Reflections'],
  books: ['Reading notes'],
  interests: ['Photo collections', 'Photo essays'],
  creations: ['Creative experiments'],
  links: ['Other sites'],
  research: ['Research experience'],
  questions: ['Methods & ideas'],
  publications: ['Supporting material'],
  projects: ['Results & analysis'],
  notes: ['Derivations'],
  academic: ['Research contacts'],
};

function nameExistingFloors(db: DatabaseSync) {
  const update = db.prepare('UPDATE floors SET title = ? WHERE building_id = ? AND slug = ? AND title = ?');
  for (const [building, title] of Object.entries(recordFloorTitles)) update.run(title, building, 'records', 'Records');
  update.run('Codex skills', 'creations', 'skills', 'Skills');
  update.run('Site services', 'creations', 'services', 'Services');
}

function seed(db: DatabaseSync) {
  const insertBuilding = db.prepare('INSERT INTO buildings VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const insertFloor = db.prepare('INSERT INTO floors (building_id,slug,level,title,description) VALUES (?,?,?,?,?)');
  const insertRoom = db.prepare('INSERT INTO rooms (floor_id,slug,position,title,description,kind) VALUES (?,?,?,?,?,?)');
  for (const place of places.filter((item) => item.district !== 'neutral' && item.id !== manuscript.id)) {
    insertBuilding.run(place.id, Number(place.number), place.district, place.name, place.category, place.english, place.icon,
      place.accent, place.summary, place.introduction, JSON.stringify(place.cards));
    const floors: FloorSeed[] = place.id === 'interests' ? encounters : [{
      slug: 'records', level: 1, title: recordFloorTitles[place.id] ?? place.category, description: place.summary,
      rooms: [{ slug: 'archive', title: place.id === companionScene.building ? 'Personal connections' : place.category,
        description: place.summary, kind: 'record' }],
    }];
    for (const floor of floors) {
      const { lastInsertRowid } = insertFloor.run(place.id, floor.slug, floor.level, floor.title, floor.description);
      floor.rooms.forEach((room, index) => insertRoom.run(lastInsertRowid, room.slug, index, room.title, room.description, room.kind));
    }
  }
}

function addSkillsWorkshop(db: DatabaseSync) {
  db.exec("ALTER TABLE rooms ADD COLUMN workspace TEXT CHECK (workspace IN ('skills'))");
  const building = db.prepare("SELECT id FROM buildings WHERE id = 'creations'").get();
  if (!building) return;
  db.prepare("UPDATE buildings SET category = ?, summary = ? WHERE id = 'creations' AND category = 'Personal creations'")
    .run('Skills & personal builds', 'A workshop for Codex skills and personal projects.');
  db.prepare(`
    INSERT OR IGNORE INTO floors (building_id, slug, level, title, description)
    SELECT 'creations', 'skills', COALESCE(MAX(level), 0) + 1, 'Skills', 'Maintain local agent skills and review their activity.'
    FROM floors WHERE building_id = 'creations'
  `).run();
  db.prepare(`
    INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace)
    SELECT f.id, 'codex', COALESCE(MAX(r.position), -1) + 1, 'Skills Workshop', 'A local library and activity ledger for Codex skills.', 'record', 'skills'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = 'creations' AND f.slug = 'skills' GROUP BY f.id
  `).run();
}

function addCityLayout(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE buildings ADD COLUMN stage TEXT NOT NULL DEFAULT 'planned'
      CHECK (stage IN ('planned', 'construction', 'complete'));
    ALTER TABLE buildings ADD COLUMN floor_count INTEGER NOT NULL DEFAULT 2
      CHECK (floor_count BETWEEN 1 AND 99);
    UPDATE buildings SET stage = 'construction' WHERE id IN ('interests', 'creations');
    UPDATE buildings SET name = trim(substr(name, 5)) WHERE name LIKE 'The %' AND length(trim(substr(name, 5))) > 0;
    UPDATE buildings SET cards = replace(cards, 'The Cabinet', 'Cabinet') WHERE id = 'interests';
  `);
}

function addDispatchBoard(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE buildings_v4 (
      id TEXT PRIMARY KEY,
      ordinal INTEGER NOT NULL UNIQUE,
      district TEXT NOT NULL CHECK (district IN ('research', 'personal', 'neutral')),
      name TEXT NOT NULL, category TEXT NOT NULL, label TEXT NOT NULL, icon TEXT NOT NULL,
      accent TEXT NOT NULL, summary TEXT NOT NULL, introduction TEXT NOT NULL,
      cards TEXT NOT NULL CHECK (json_valid(cards)),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      floor_count INTEGER NOT NULL DEFAULT 2 CHECK (floor_count BETWEEN 1 AND 99),
      layout TEXT NOT NULL DEFAULT 'basement' CHECK (layout IN ('basement', 'board'))
    ) STRICT;
    INSERT INTO buildings_v4 (id, ordinal, district, name, category, label, icon, accent, summary, introduction, cards, stage, floor_count)
    SELECT id, ordinal, district, name, category, label, icon, accent, summary, introduction, cards, stage, floor_count FROM buildings;
    DROP TABLE buildings;
    ALTER TABLE buildings_v4 RENAME TO buildings;

    ALTER TABLE floors ADD COLUMN stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete'));
    ALTER TABLE rooms ADD COLUMN stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete'));
    UPDATE rooms SET stage = 'construction' WHERE kind = 'timeline' OR workspace = 'skills';
    UPDATE floors SET stage = 'construction' WHERE id IN (SELECT floor_id FROM rooms WHERE stage = 'construction');
  `);
  const ordinal = Number(db.prepare('SELECT COALESCE(MAX(ordinal), 0) AS ordinal FROM buildings').get()?.ordinal ?? 0) + 1;
  db.prepare(`
    INSERT INTO buildings (id, ordinal, district, name, category, label, icon, accent, summary, introduction, cards, stage, floor_count, layout)
    VALUES (?, ?, 'neutral', ?, ?, ?, ?, ?, ?, ?, ?, 'construction', 1, 'board')
  `).run(dispatch.id, ordinal, dispatch.name, dispatch.category, dispatch.english, dispatch.icon,
    dispatch.accent, dispatch.summary, dispatch.introduction, JSON.stringify(dispatch.cards));
}

function addAgency(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v5 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v5 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v5 RENAME TO rooms;
    INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, 'agency', COALESCE(MAX(r.position), -1) + 1, 'Agency', 'Manage automatic refresh and service activity.',
      'record', 'agency', 'complete'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = 'creations' AND f.slug = 'skills' GROUP BY f.id;
  `);
}

function moveAgency(db: DatabaseSync) {
  const room = db.prepare(`
    SELECT r.id FROM rooms r JOIN floors f ON f.id = r.floor_id
    WHERE f.building_id = 'creations' AND f.slug = 'skills' AND r.workspace = 'agency'
  `).get();
  if (!room) return;
  db.exec(`
    INSERT OR IGNORE INTO floors (building_id, slug, level, title, description, stage)
    SELECT 'creations', 'services', MAX(level) + 1, 'Services', 'Manage site refresh and service activity.', 'complete'
    FROM floors WHERE building_id = 'creations';
  `);
  const services = db.prepare("SELECT id FROM floors WHERE building_id = 'creations' AND slug = 'services'").get();
  if (!services) throw new Error('The Services floor is unavailable.');
  db.prepare(`
    UPDATE rooms SET floor_id = ?, position = (SELECT COALESCE(MAX(position), -1) + 1 FROM rooms WHERE floor_id = ?)
    WHERE id = ?
  `).run(services.id, services.id, room.id);
  db.exec(`
    UPDATE buildings SET floor_count = MAX(floor_count, (SELECT COUNT(*) FROM floors WHERE building_id = 'creations'))
    WHERE id = 'creations';
  `);
}

function addExperimentPanels(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v7 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'panels')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v7 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v7 RENAME TO rooms;
    INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, 'panel', COALESCE(MAX(r.position), -1) + 1, 'Panel', 'Experiment dashboards by repository and date.',
      'record', 'panels', 'complete'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = 'projects' AND f.slug = 'records' GROUP BY f.id;
  `);
}

function mergeExperimentPanels(db: DatabaseSync) {
  const rooms = db.prepare(`
    SELECT r.id, r.slug FROM rooms r JOIN floors f ON f.id = r.floor_id
    WHERE f.building_id = 'projects' AND f.slug = 'records'
      AND (r.slug = 'archive' OR (r.slug = 'panel' AND r.workspace = 'panels'))
  `).all();
  const panel = rooms.find(({ slug }) => slug === 'panel');
  if (!panel) return;
  const archive = rooms.find(({ slug }) => slug === 'archive');
  if (!archive) throw new Error('The Laboratory archive is unavailable.');
  db.prepare('UPDATE timeline_entries SET room_id = ? WHERE room_id = ?').run(archive.id, panel.id);
  db.prepare('DELETE FROM rooms WHERE id = ?').run(panel.id);
}

function addCompanionRoom(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v9 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'panels', 'companion')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v9 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v9 RENAME TO rooms;
    INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, 'companion', COALESCE(MAX(r.position), -1) + 1, 'Companion', 'A quiet room for a cat that grows with your plans.',
      'record', 'companion', 'construction'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = 'links' AND f.slug = 'records' GROUP BY f.id;
    UPDATE floors SET stage = 'construction' WHERE building_id = 'links' AND slug = 'records' AND stage = 'planned';
    UPDATE buildings SET stage = 'construction' WHERE id = 'links' AND stage = 'planned';
  `);
  const outpost = places.find(({ id }) => id === companionScene.building)!;
  db.prepare('UPDATE buildings SET category = ?, label = ?, summary = ?, introduction = ? WHERE id = ?')
    .run(outpost.category, outpost.english, outpost.summary, outpost.introduction, outpost.id);
}

function addBiweeklyRoom(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v10 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'panels', 'companion', 'biweekly')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v10 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v10 RENAME TO rooms;
    INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, 'biweekly', COALESCE(MAX(r.position), -1) + 1, 'Biweekly Calendar',
      'Set the shared dates for each period and review Codex activity and companion growth.',
      'record', 'biweekly', 'construction'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = 'creations' AND f.slug = 'services' GROUP BY f.id;
  `);
}

function addExperimentConsoleRoom(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v11 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'panels', 'companion', 'biweekly', 'experiment-console')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v11 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v11 RENAME TO rooms;
    INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, 'servers', COALESCE(MAX(r.position), -1) + 1, 'Experiment Console',
      'Check server resources, dispatch experiments, and review execution history.',
      'record', 'experiment-console', 'construction'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = 'projects' AND f.slug = 'records' GROUP BY f.id;
  `);
}

function addManuscript(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v14 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v14 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v14 RENAME TO rooms;
  `);
  const ordinal = Number(db.prepare('SELECT COALESCE(MAX(ordinal), 0) AS ordinal FROM buildings').get()?.ordinal) + 1;
  db.prepare(`INSERT OR IGNORE INTO buildings (id, ordinal, district, name, category, label, icon, accent, summary, introduction, cards, stage, floor_count, layout)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,'construction',1,'basement')`).run(manuscript.id, ordinal, manuscript.district, manuscript.name,
    manuscript.category, manuscript.english, manuscript.icon, manuscript.accent, manuscript.summary, manuscript.introduction, JSON.stringify(manuscript.cards));
  db.prepare(`INSERT OR IGNORE INTO floors (building_id, slug, level, title, description, stage)
    VALUES (?, ?, 1, 'Research planning', ?, 'construction')`).run(manuscript.id, roadmapScene.floor, manuscript.summary);
  db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT id, ?, 0, 'Research Roadmaps', 'Map your motivation, questions and evidence as you plan a paper.', 'record', 'roadmaps', 'construction'
    FROM floors WHERE building_id = ? AND slug = ?`).run(roadmapScene.room, manuscript.id, roadmapScene.floor);
}

function addReportRooms(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v16 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v16 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v16 RENAME TO rooms;
    CREATE TABLE IF NOT EXISTS city_updates (route TEXT PRIMARY KEY, updated_ms INTEGER NOT NULL) STRICT;
  `);
  const insert = db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, ?, COALESCE(MAX(r.position), -1) + 1, ?, ?, 'record', ?, 'complete'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id WHERE f.building_id = ? AND f.slug = ? GROUP BY f.id`);
  insert.run(moduleCatalogScene.room, 'Route Catalogue', 'Browse registered views and combine selected modules into a report.', 'module-catalog',
    moduleCatalogScene.building, moduleCatalogScene.floor);
  insert.run(reportBuilderScene.room, 'Report Builder', 'Arrange material from the resource tray for export.', 'report-builder',
    reportBuilderScene.building, reportBuilderScene.floor);
}

function updateAgentLabels(db: DatabaseSync) {
  db.prepare("UPDATE floors SET title = 'Agent skills' WHERE building_id = 'creations' AND slug = 'skills' AND title = 'Codex skills'").run();
  db.prepare("UPDATE rooms SET description = 'A local library and activity ledger for Codex and Antigravity skills.' WHERE workspace = 'skills' AND description = 'A local library and activity ledger for Codex skills.'").run();
  db.prepare("UPDATE buildings SET summary = 'A workshop for agent skills and personal projects.' WHERE id = 'creations' AND summary = 'A workshop for Codex skills and personal projects.'").run();
  db.prepare("UPDATE rooms SET description = 'Set the shared dates for each period and review agent activity and companion growth.' WHERE workspace = 'biweekly' AND description = 'Set the shared dates for each period and review Codex activity and companion growth.'").run();
}

function addAuthorizationRoom(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v18 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'authorization', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v18 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v18 RENAME TO rooms;
  `);
  db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, ?, COALESCE(MAX(r.position), -1) + 1, ?, ?, 'record', ?, 'complete'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id WHERE f.building_id = ? AND f.slug = ? GROUP BY f.id`)
    .run(
      authorizationScene.room,
      'Authorization',
      'Manage encrypted local service credentials, inspect token status, and sign in to refresh access.',
      'authorization',
      authorizationScene.building,
      authorizationScene.floor,
    );
}

function addPolishWorkbenchFloor(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v20 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'authorization', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder', 'polish-workbench')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v20 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v20 RENAME TO rooms;
  `);
  db.prepare(`INSERT OR IGNORE INTO floors (building_id, slug, level, title, description, stage)
    SELECT ?, ?, COALESCE(MAX(level), 0) + 1, 'Draft polishing & assembly',
      'Compare external LLM polish variants, mount linked repositories and panels, and compile local TeX without an LLM.',
      'construction'
    FROM floors WHERE building_id = ?`).run(polishWorkbenchScene.building, polishWorkbenchScene.floor, polishWorkbenchScene.building);
  db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, ?, COALESCE(MAX(r.position), -1) + 1, 'Polish Workbench',
      'Paragraph-by-paragraph polish comparison, custom editing, resource mounting, and zero-LLM local TeX/PDF assembly.',
      'record', 'polish-workbench', 'construction'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = ? AND f.slug = ? GROUP BY f.id`)
    .run(polishWorkbenchScene.room, polishWorkbenchScene.building, polishWorkbenchScene.floor);
  db.prepare(`UPDATE buildings SET floor_count = MAX(floor_count, (SELECT COUNT(*) FROM floors WHERE building_id = ?)),
    cards = ? WHERE id = ?`)
    .run(polishWorkbenchScene.building, JSON.stringify(manuscript.cards), polishWorkbenchScene.building);
}

function rebuildStudioNetworkFloor(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v21 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'authorization', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder', 'polish-workbench', 'network')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v21 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v21 RENAME TO rooms;
  `);
  const floorTitle = 'Network';
  const floorDescription = 'Monitor local Clash Verge split-tunneling, per-process traffic attribution, routing anomalies, and Global Extend Script rules.';
  const roomTitle = 'Traffic Monitor';
  const roomDescription = 'Audit Clash Verge routing chains, inspect Direct vs Proxy traffic by app, flag split-tunnel anomalies, and synthesize Global Extend Script rules.';
  db.prepare(`UPDATE floors SET title = ?, description = ?, stage = 'construction' WHERE building_id = ? AND slug IN ('records', ?)`)
    .run(floorTitle, floorDescription, networkScene.building, networkScene.floor);
  const floor = db.prepare(`SELECT id FROM floors WHERE building_id = ? AND slug IN ('records', ?) ORDER BY CASE WHEN slug = ? THEN 0 ELSE 1 END LIMIT 1`)
    .get(networkScene.building, networkScene.floor, networkScene.floor) as { id?: number } | undefined;
  if (typeof floor?.id === 'number') {
    const existingMonitor = db.prepare('SELECT id FROM rooms WHERE floor_id = ? AND slug = ?').get(floor.id, networkScene.room) as { id?: number } | undefined;
    const existingArchive = db.prepare("SELECT id FROM rooms WHERE floor_id = ? AND slug = 'archive'").get(floor.id) as { id?: number } | undefined;
    if (existingMonitor && typeof existingMonitor.id === 'number') {
      db.prepare(`UPDATE rooms SET title = ?, description = ?, workspace = 'network', stage = 'construction' WHERE id = ?`)
        .run(roomTitle, roomDescription, existingMonitor.id);
    } else if (existingArchive && typeof existingArchive.id === 'number') {
      db.prepare(`UPDATE rooms SET slug = ?, title = ?, description = ?, workspace = 'network', stage = 'construction' WHERE id = ?`)
        .run(networkScene.room, roomTitle, roomDescription, existingArchive.id);
    } else {
      db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
        SELECT ?, ?, COALESCE(MAX(position), -1) + 1, ?, ?, 'record', 'network', 'construction'
        FROM rooms WHERE floor_id = ?`)
        .run(floor.id, networkScene.room, roomTitle, roomDescription, floor.id);
    }
  }
  const studio = places.find((item) => item.id === networkScene.building);
  if (studio) {
    db.prepare(`UPDATE buildings SET category = ?, summary = ?, introduction = ?, cards = ? WHERE id = ?`)
      .run(studio.category, studio.summary, studio.introduction, JSON.stringify(studio.cards), studio.id);
  }
}

function addStudioCameraRoomAndRenameNetworkFloor(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v23 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'authorization', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder', 'polish-workbench', 'network', 'camera')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v23 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v23 RENAME TO rooms;
  `);

  const floorDescription = 'Monitor local Clash Verge split-tunneling, per-process traffic, and local Yawcam Ai webcam surveillance.';
  const existingNetworkFloor = db.prepare('SELECT id FROM floors WHERE building_id = ? AND slug = ?')
    .get(networkScene.building, networkScene.floor) as { id?: number } | undefined;
  const legacyRecordsFloor = db.prepare("SELECT id FROM floors WHERE building_id = ? AND slug = 'records'")
    .get(networkScene.building) as { id?: number } | undefined;

  let floorId: number | undefined = existingNetworkFloor?.id;
  if (typeof floorId !== 'number' && typeof legacyRecordsFloor?.id === 'number') {
    db.prepare(`UPDATE floors SET slug = ?, title = 'Network', description = ?, stage = 'construction' WHERE id = ?`)
      .run(networkScene.floor, floorDescription, legacyRecordsFloor.id);
    floorId = legacyRecordsFloor.id;
  } else if (typeof floorId === 'number') {
    db.prepare(`UPDATE floors SET title = 'Network', description = ?, stage = 'construction' WHERE id = ?`)
      .run(floorDescription, floorId);
  }

  if (typeof floorId === 'number') {
    const camTitle = 'Camera Service';
    const camDesc = 'Control the local Yawcam Ai NVR, test USB cameras directly in browser, and scan LAN/VPN QR links for mobile viewing.';
    const existingCamera = db.prepare('SELECT id FROM rooms WHERE floor_id = ? AND slug = ?')
      .get(floorId, cameraScene.room) as { id?: number } | undefined;
    if (typeof existingCamera?.id === 'number') {
      db.prepare(`UPDATE rooms SET title = ?, description = ?, workspace = 'camera', stage = 'construction' WHERE id = ?`)
        .run(camTitle, camDesc, existingCamera.id);
    } else {
      db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
        SELECT ?, ?, COALESCE(MAX(position), -1) + 1, ?, ?, 'record', 'camera', 'construction'
        FROM rooms WHERE floor_id = ?`)
        .run(floorId, cameraScene.room, camTitle, camDesc, floorId);
    }
  }

  const studio = places.find((item) => item.id === networkScene.building);
  if (studio) {
    db.prepare(`UPDATE buildings SET category = ?, summary = ?, introduction = ?, cards = ? WHERE id = ?`)
      .run(studio.category, studio.summary, studio.introduction, JSON.stringify(studio.cards), studio.id);
  }
}

function addDraftWorkbenchFloor(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v25 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'authorization', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder', 'draft-workbench', 'polish-workbench', 'network', 'camera')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v25 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v25 RENAME TO rooms;
  `);

  const hasDrafting = db.prepare('SELECT id FROM floors WHERE building_id = ? AND slug = ?')
    .get(draftWorkbenchScene.building, 'drafting') as { id?: number } | undefined;
  if (typeof hasDrafting?.id !== 'number') {
    // Shift existing level >= 2 floors (e.g. polishing) down one level cleanly so drafting sits between planning (1) and polishing (3).
    db.prepare('UPDATE floors SET level = -level - 1 WHERE building_id = ? AND level >= 2').run(draftWorkbenchScene.building);
    db.prepare('UPDATE floors SET level = -level WHERE building_id = ? AND level < 0').run(draftWorkbenchScene.building);
    db.prepare(`INSERT OR IGNORE INTO floors (building_id, slug, level, title, description, stage)
      VALUES (?, 'drafting', 2, 'First-draft synthesis',
        'Compare multi-skill first drafts, blend candidate sections against writing briefs, and assemble local TeX without an LLM.',
        'construction')`)
      .run(draftWorkbenchScene.building);
  }

  db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
    SELECT f.id, 'workbench', COALESCE(MAX(r.position), -1) + 1, 'Drafting Workbench',
      'Paragraph-by-paragraph multi-skill first-draft comparison, custom synthesis, resource mounting, and zero-LLM local TeX/PDF assembly.',
      'record', 'draft-workbench', 'construction'
    FROM floors f LEFT JOIN rooms r ON r.floor_id = f.id
    WHERE f.building_id = ? AND f.slug = 'drafting' GROUP BY f.id`)
    .run(draftWorkbenchScene.building);

  db.prepare(`UPDATE buildings SET floor_count = MAX(floor_count, (SELECT COUNT(*) FROM floors WHERE building_id = ?)),
    cards = ? WHERE id = ?`)
    .run(draftWorkbenchScene.building, JSON.stringify(manuscript.cards), draftWorkbenchScene.building);
}

function mergeDraftingAndPolishingFloor(db: DatabaseSync) {
  const buildingId = polishWorkbenchScene.building;
  const draftingFloor = db.prepare("SELECT id, level FROM floors WHERE building_id = ? AND slug = 'drafting'")
    .get(buildingId) as { id?: number; level?: number } | undefined;

  if (typeof draftingFloor?.id === 'number') {
    db.prepare("DELETE FROM rooms WHERE floor_id = ? AND workspace = 'draft-workbench'").run(draftingFloor.id);
    const remaining = Number(db.prepare('SELECT COUNT(*) AS count FROM rooms WHERE floor_id = ?').get(draftingFloor.id)?.count ?? 0);
    if (remaining === 0) {
      const removedLevel = typeof draftingFloor.level === 'number' ? draftingFloor.level : 2;
      db.prepare('DELETE FROM floors WHERE id = ?').run(draftingFloor.id);
      db.prepare('UPDATE floors SET level = -(level - 1) WHERE building_id = ? AND level > ?').run(buildingId, removedLevel);
      db.prepare('UPDATE floors SET level = -level WHERE building_id = ? AND level < 0').run(buildingId);
    }
  }

  const polishingFloor = db.prepare('SELECT id FROM floors WHERE building_id = ? AND slug = ?')
    .get(buildingId, polishWorkbenchScene.floor) as { id?: number } | undefined;

  if (typeof polishingFloor?.id === 'number') {
    db.prepare(`UPDATE floors SET title = 'Drafting & polishing',
      description = 'Compare multi-skill first drafts and paragraph polish variants, mount linked repositories and panels, and compile local TeX without an LLM.',
      stage = 'construction' WHERE id = ?`).run(polishingFloor.id);

    const existingDraft = db.prepare('SELECT id FROM rooms WHERE floor_id = ? AND slug = ?')
      .get(polishingFloor.id, draftWorkbenchScene.room) as { id?: number } | undefined;

    if (typeof existingDraft?.id !== 'number') {
      // Shift existing rooms (e.g. Polish Workbench at 0 -> 1) so Drafting Workbench sits first on the left.
      db.prepare('UPDATE rooms SET position = -(position + 2) WHERE floor_id = ?').run(polishingFloor.id);
      db.prepare('UPDATE rooms SET position = -position - 1 WHERE floor_id = ? AND position < 0').run(polishingFloor.id);
      db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
        VALUES (?, ?, 0, 'Drafting Workbench',
          'Paragraph-by-paragraph multi-skill first-draft comparison, custom synthesis, resource mounting, and zero-LLM local TeX/PDF assembly.',
          'record', 'draft-workbench', 'construction')`)
        .run(polishingFloor.id, draftWorkbenchScene.room);
    }
  }

  db.prepare(`UPDATE buildings
    SET floor_count = CASE
          WHEN floor_count = 3 AND (SELECT COUNT(*) FROM floors WHERE building_id = ?) = 2 THEN 2
          ELSE MAX(floor_count, (SELECT COUNT(*) FROM floors WHERE building_id = ?))
        END,
        cards = ?
    WHERE id = ?`)
    .run(buildingId, buildingId, JSON.stringify(manuscript.cards), buildingId);
}

function addObserverMailBridgeRoom(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE rooms_v28 (
      id INTEGER PRIMARY KEY,
      floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
      slug TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
      workspace TEXT CHECK (workspace IN ('skills', 'agency', 'authorization', 'panels', 'companion', 'biweekly', 'experiment-console', 'roadmaps', 'module-catalog', 'report-builder', 'draft-workbench', 'polish-workbench', 'network', 'camera', 'mail-bridge')),
      stage TEXT NOT NULL DEFAULT 'planned' CHECK (stage IN ('planned', 'construction', 'complete')),
      UNIQUE (floor_id, slug), UNIQUE (floor_id, position)
    ) STRICT;
    INSERT INTO rooms_v28 SELECT id, floor_id, slug, position, title, description, kind, workspace, stage FROM rooms;
    DROP TABLE rooms;
    ALTER TABLE rooms_v28 RENAME TO rooms;
  `);

  const buildingId = mailBridgeScene.building;
  const floorTitle = 'Mail & profile';
  const floorDescription = 'Send 163 emails with automatic Antigravity folder filing, inspect cloud headers read-only, and audit remote reply session routing.';
  const roomTitle = 'Mail Bridge';
  const roomDescription = 'Send self-to-self 163 emails with automatic Antigravity filing, inspect cloud folder headers without changing unread flags, track Message-ID ↔ session bindings, and audit remote reply dispatches.';

  const floor = db.prepare('SELECT id FROM floors WHERE building_id = ? AND slug = ?')
    .get(buildingId, mailBridgeScene.floor) as { id?: number } | undefined;

  if (typeof floor?.id === 'number') {
    db.prepare(`UPDATE floors SET title = ?, description = ?, stage = 'construction' WHERE id = ?`)
      .run(floorTitle, floorDescription, floor.id);

    const existing = db.prepare('SELECT id FROM rooms WHERE floor_id = ? AND slug = ?')
      .get(floor.id, mailBridgeScene.room) as { id?: number } | undefined;

    if (typeof existing?.id === 'number') {
      db.prepare(`UPDATE rooms SET title = ?, description = ?, workspace = 'mail-bridge', stage = 'construction' WHERE id = ?`)
        .run(roomTitle, roomDescription, existing.id);
    } else {
      db.prepare(`INSERT OR IGNORE INTO rooms (floor_id, slug, position, title, description, kind, workspace, stage)
        SELECT ?, ?, COALESCE(MAX(position), -1) + 1, ?, ?, 'record', 'mail-bridge', 'construction'
        FROM rooms WHERE floor_id = ?`)
        .run(floor.id, mailBridgeScene.room, roomTitle, roomDescription, floor.id);
    }
  }

  const observer = places.find((item) => item.id === buildingId);
  if (observer) {
    db.prepare(`UPDATE buildings SET category = ?, label = ?, summary = ?, introduction = ?, cards = ?, stage = 'construction' WHERE id = ?`)
      .run(observer.category, observer.english, observer.summary, observer.introduction, JSON.stringify(observer.cards), observer.id);
  }
}

function database() {
  const directory = contentDirectory();
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'city.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
    if (db.prepare('PRAGMA user_version').get()?.user_version !== citySchemaVersion) {
      db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
      const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
      if (!Number.isInteger(version) || version < 0 || version > citySchemaVersion) throw new Error('Unsupported city database schema version.');
      if (version === 0) {
        db.exec(schema);
        seed(db);
      }
      if (version < 2) {
        addSkillsWorkshop(db);
      }
      if (version < 3) {
        addCityLayout(db);
      }
      if (version < 4) addDispatchBoard(db);
      if (version < 5) addAgency(db);
      if (version < 6) moveAgency(db);
      if (version < 7) addExperimentPanels(db);
      if (version < 8) mergeExperimentPanels(db);
      if (version < 9) addCompanionRoom(db);
      if (version < 10) addBiweeklyRoom(db);
      if (version < 11) addExperimentConsoleRoom(db);
      if (version < 12) nameExistingFloors(db);
      if (version < 13) db.exec("UPDATE buildings SET stage = 'construction' WHERE id = 'projects' AND stage = 'planned'");
      if (version < 14) addManuscript(db);
      if (version < 16) addReportRooms(db);
      if (version < 17) updateAgentLabels(db);
      if (version < 18) addAuthorizationRoom(db);
      if (version < 19) db.exec(`
        UPDATE rooms SET stage = 'construction'
        WHERE slug = 'archive' AND stage = 'planned' AND floor_id IN (
          SELECT id FROM floors WHERE building_id = 'projects' AND slug = 'records'
        );
      `);
      if (version < 20) addPolishWorkbenchFloor(db);
      if (version < 22) rebuildStudioNetworkFloor(db);
      if (version < 24) addStudioCameraRoomAndRenameNetworkFloor(db);
      if (version < 26) addDraftWorkbenchFloor(db);
      if (version < 27) mergeDraftingAndPolishingFloor(db);
      if (version < 28) addObserverMailBridgeRoom(db);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('The city migration would break an existing room reference.');
      db.exec(`PRAGMA user_version = ${citySchemaVersion}`);
      db.exec('COMMIT; PRAGMA foreign_keys = ON');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

type BuildingRow = Omit<CityRecord, 'number' | 'cards' | 'floors'> & { ordinal: number; cards: string; floor_count: number };
type FloorRow = Omit<Floor, 'rooms'> & { id: number; building_id: string };
type RoomRow = Omit<Room, 'entries'> & { id: number; floor_id: number };
type EntryRow = Omit<TimelineEntry, 'photos'> & { room_id: number };
type PhotoRow = { entry_id: number; file_name: string; alt: string };

function withReservedFloors(floors: Floor[], count: number, building: Pick<CityPlace, 'id' | 'name'>) {
  let level = Math.max(0, ...floors.map((floor) => floor.level));
  const configured = floors.length;
  const used = new Set(floors.map((floor) => floor.slug));
  while (floors.length < count) {
    level += 1;
    let slug = 'reserve-' + level;
    while (used.has(slug)) slug += '-floor';
    used.add(slug);
    const title = futureFloorTitles[building.id]?.[floors.length - configured] ?? (building.name + ' workspace');
    floors.push({
      level, slug, title, description: 'Space for ' + title.toLowerCase() + '.', reserved: true, stage: 'planned',
      rooms: [{ slug: 'reserved-room', title: 'Reserved room', description: 'This entrance is reserved for a future room.', kind: 'reserved', entries: [], stage: 'planned' }],
    });
  }
  return floors;
}

function buildingCards(building: CityPlace['id'], serialized: string): CityPlace['cards'] {
  const cards = (JSON.parse(serialized) as CityPlace['cards']).map((card) => {
    const path = card.href?.startsWith('/#') ? parseSceneHash(card.href.slice(1)) : null;
    return path ? { ...card, href: '/' + sceneHash(path) } : card;
  });
  if (building === companionScene.building) return [{ label: 'COMPANION', title: 'A quiet room',
    text: 'Visit a cat that grows as you complete your plans.', href: '/' + sceneHash(companionScene), linkText: 'Meet your companion' }, ...cards];
  if (building !== 'projects') return cards;
  const existing = cards.filter(({ label, title, text }) =>
    label !== laboratoryPlaceholder.label || title !== laboratoryPlaceholder.title || text !== laboratoryPlaceholder.text);
  return [...researchProjects, ...existing];
}

export function readCity() {
  const db = database();
  try {
    db.exec('BEGIN');
    const buildings = db.prepare('SELECT id, ordinal, district, name, category, label AS english, icon, accent, summary, introduction, cards, stage, floor_count, layout FROM buildings ORDER BY ordinal').all() as unknown as BuildingRow[];
    const floors = db.prepare('SELECT id, building_id, slug, level, title, description, stage FROM floors ORDER BY level').all() as unknown as FloorRow[];
    const rooms = db.prepare('SELECT id, floor_id, slug, title, description, stage, COALESCE(workspace, kind) AS kind FROM rooms ORDER BY position').all() as unknown as RoomRow[];
    const entries = db.prepare('SELECT id, room_id, occurred_on AS date, title, body AS text FROM timeline_entries ORDER BY occurred_on DESC, id DESC').all() as unknown as EntryRow[];
    const photos = db.prepare('SELECT entry_id, file_name, alt FROM photos ORDER BY position').all() as unknown as PhotoRow[];
    const records: CityRecord[] = buildings.map(({ ordinal, cards, floor_count, ...building }) => ({
      ...building,
      number: String(ordinal).padStart(2, '0'),
      cards: buildingCards(building.id, cards),
      floors: building.layout === 'board' ? [] : withReservedFloors(floors.filter((floor) => floor.building_id === building.id).map(({ id: floorId, building_id, ...floor }) => ({
        ...floor,
        rooms: rooms.filter((room) => room.floor_id === floorId).map(({ id: roomId, floor_id, ...room }) => ({
          ...room,
          entries: entries.filter((entry) => entry.room_id === roomId).map(({ room_id, ...entry }) => ({
            ...entry,
            photos: photos.filter((photo) => photo.entry_id === entry.id).map((photo) => ({ url: '/media/' + photo.file_name, alt: photo.alt })),
          })),
        })),
      })), floor_count, building),
    }));
    db.exec('COMMIT');
    const version = createHash('sha256').update(JSON.stringify(records)).digest('hex').slice(0, 12);
    return { records, version };
  } finally {
    db.close();
  }
}

export function readCityUpdates() {
  const db = database();
  try {
    return new Map(db.prepare('SELECT route, updated_ms FROM city_updates').all()
      .map((row) => [String(row.route), Number(row.updated_ms)]));
  } finally { db.close(); }
}

function noteCityUpdate(db: DatabaseSync, route: string) {
  db.prepare(`INSERT INTO city_updates VALUES (?,?) ON CONFLICT(route) DO UPDATE SET updated_ms=excluded.updated_ms`)
    .run(route, Date.now());
}

export function readPhoto(name: string) {
  if (!mediaName.test(name)) return null;
  const db = database();
  try {
    const photo = db.prepare('SELECT mime_type FROM photos WHERE file_name = ?').get(name);
    if (!photo) return null;
    return { bytes: readFileSync(join(mediaDirectory(), name)), type: String(photo.mime_type) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  } finally {
    db.close();
  }
}

export const MAX_PHOTO_SIZE = 8 * 1024 * 1024;
export const MAX_PHOTOS = 3;
export class ContentInputError extends Error {}

export function saveBuildingLayout(building: string, floorCount: number, stage: string) {
  if (!Number.isInteger(floorCount) || floorCount < 1 || floorCount > MAX_BASEMENT_FLOORS
    || !Object.hasOwn(constructionLabels, stage)) {
    throw new ContentInputError('Choose a valid floor count and construction stage.');
  }
  const db = database();
  try {
    db.exec('BEGIN IMMEDIATE');
    if (!db.prepare('SELECT id FROM buildings WHERE id = ?').get(building)) throw new ContentInputError('Building not found.');
    const minimum = Number(db.prepare('SELECT COUNT(*) AS count FROM floors WHERE building_id = ?').get(building)?.count ?? 0);
    if (floorCount < minimum) throw new ContentInputError('The building already has ' + minimum + ' configured floors.');
    const changed = db.prepare('UPDATE buildings SET floor_count = ?, stage = ? WHERE id = ? AND (floor_count <> ? OR stage <> ?)')
      .run(floorCount, stage, building, floorCount, stage);
    const path = parseSceneHash(building);
    if (changed.changes && path) noteCityUpdate(db, sceneHash({ building: path.building }));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}
export interface NewEntry {
  room: string; date: string; title: string; text: string; alt: string; files: Uint8Array[];
}
export function imageType(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes);
  if (buffer.subarray(0, 3).toString('hex') === 'ffd8ff') return { ext: 'jpg', type: 'image/jpeg' };
  if (buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { ext: 'png', type: 'image/png' };
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  throw new ContentInputError('Use JPEG, PNG, or WebP photographs.');
}

export function addTimelineEntry(input: NewEntry) {
  const [building, floor, room, extra] = input.room.split('/');
  if (!building || !floor || !room || extra !== undefined) throw new ContentInputError('Choose a photo wall.');
  const date = new Date(input.date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== input.date) {
    throw new ContentInputError('Enter a valid date.');
  }
  if (!input.title.trim() || input.title.length > 100 || input.text.length > 2000 || input.alt.length > 180) {
    throw new ContentInputError('A title is required. Please keep titles, descriptions, and captions within their limits.');
  }
  if (!input.files.length || input.files.length > MAX_PHOTOS || input.files.some((file) => !file.length || file.length > MAX_PHOTO_SIZE)) {
    throw new ContentInputError('Choose up to three photographs, each no larger than 8 MB.');
  }
  const files = input.files.map((bytes) => {
    const { type, ext } = imageType(bytes);
    return { name: randomUUID() + '.' + ext, type, bytes };
  });
  const db = database();
  const written: string[] = [];
  try {
    db.exec('BEGIN IMMEDIATE');
    const target = db.prepare('SELECT r.id FROM rooms r JOIN floors f ON f.id = r.floor_id WHERE f.building_id = ? AND f.slug = ? AND r.slug = ? AND r.kind = ?')
      .get(building, floor, room, 'timeline');
    if (typeof target?.id !== 'number') throw new ContentInputError('That photo wall is unavailable.');
    mkdirSync(mediaDirectory(), { recursive: true });
    const { lastInsertRowid } = db.prepare('INSERT INTO timeline_entries (room_id, occurred_on, title, body) VALUES (?,?,?,?)')
      .run(target.id, input.date, input.title.trim(), input.text.trim());
    const insert = db.prepare('INSERT INTO photos (entry_id,file_name,mime_type,alt,position) VALUES (?,?,?,?,?)');
    files.forEach((file, index) => {
      const path = join(mediaDirectory(), file.name);
      writeFileSync(path, file.bytes, { flag: 'wx' });
      written.push(path);
      insert.run(lastInsertRowid, file.name, file.type, input.alt.trim() || input.title.trim(), index);
    });
    const path = parseSceneHash(input.room);
    if (path) noteCityUpdate(db, sceneHash(path));
    db.exec('COMMIT');
  } catch (error) {
    for (const path of written) {
      try { unlinkSync(path); } catch { /* Preserve the original failure. */ }
    }
    throw error;
  } finally {
    db.close();
  }
  return input.room;
}
