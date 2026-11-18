export const schema = /* sql */ `
CREATE TABLE buildings (
  id TEXT PRIMARY KEY,
  ordinal INTEGER NOT NULL UNIQUE,
  district TEXT NOT NULL CHECK (district IN ('research', 'personal')),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  label TEXT NOT NULL,
  icon TEXT NOT NULL,
  accent TEXT NOT NULL,
  summary TEXT NOT NULL,
  introduction TEXT NOT NULL,
  cards TEXT NOT NULL CHECK (json_valid(cards))
) STRICT;

CREATE TABLE floors (
  id INTEGER PRIMARY KEY,
  building_id TEXT NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  level INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  UNIQUE (building_id, slug),
  UNIQUE (building_id, level)
) STRICT;

CREATE TABLE rooms (
  id INTEGER PRIMARY KEY,
  floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('record', 'timeline')),
  UNIQUE (floor_id, slug),
  UNIQUE (floor_id, position)
) STRICT;

CREATE TABLE timeline_entries (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  occurred_on TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL
) STRICT;
CREATE INDEX timeline_by_room ON timeline_entries(room_id, occurred_on DESC, id DESC);

CREATE TABLE photos (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES timeline_entries(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  alt TEXT NOT NULL,
  position INTEGER NOT NULL,
  UNIQUE (entry_id, position)
) STRICT;
`;
