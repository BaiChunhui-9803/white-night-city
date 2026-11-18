import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archiveSkill, catalogue, createSkill, readSkill, restoreSkill, saveSkill } from '../src/studio/codex-skills.ts';
import { syncActivity } from '../src/studio/codex-activity.ts';
import { activityReport } from '../src/studio/skills-db.ts';

const work = resolve('work');
mkdirSync(work, { recursive: true });
using fixture = mkdtempDisposableSync(join(work, 'test-skills-'));
const userRoot = join(fixture.path, 'personal-skills');
const codexRoot = join(fixture.path, 'codex');
process.env.WNC_USER_SKILLS = userRoot;
process.env.WNC_CODEX_HOME = codexRoot;
process.env.WNC_CONTENT_DIR = join(fixture.path, 'content');

const markdown = '---\nname: fixture-reading\ndescription: Read this example.\n---\n\n# Fixture\n';
assert.throws(() => createSkill(markdown.replace('fixture-reading', '../outside')), /lowercase/);
assert.throws(() => createSkill('# Missing metadata'), /front matter/);
const id = createSkill(markdown);
const document = readSkill(id);
assert.equal(document.markdown, markdown);
assert.equal(document.scope, 'User');
assert.throws(() => createSkill(markdown), /already exists/);
const edited = markdown.replace('Read this example.', 'Review this fixture.');
saveSkill(id, document.revision, edited);
assert.equal(readSkill(id).description, 'Review this fixture.');
assert.throws(() => saveSkill(id, document.revision, markdown), /file changed/i);

const directory = join(userRoot, 'fixture-reading');
const file = join(directory, 'SKILL.md');
writeFileSync(join(directory, 'notes.txt'), 'Keep supporting resources.');
archiveSkill(id, readSkill(id).revision);
assert.equal(existsSync(file), false);
assert.equal(catalogue().find((skill) => skill.id === id).archived, true);
assert.equal(readSkill(id).markdown, edited);
restoreSkill(id);
assert.equal(readSkill(id).editable, true);
assert.equal(existsSync(join(directory, 'notes.txt')), true);

const builtIn = join(codexRoot, 'skills', '.system', 'builtin');
mkdirSync(builtIn, { recursive: true });
writeFileSync(join(builtIn, 'SKILL.md'), markdown.replace('fixture-reading', 'builtin'));
const modelSkill = catalogue().find((skill) => skill.name === 'builtin');
assert.equal(modelSkill.editable, false);
assert.throws(() => archiveSkill(modelSkill.id, readSkill(modelSkill.id).revision), /read-only/);

const now = new Date();
const record = (payload) => JSON.stringify({ type: 'event_msg', timestamp: now.toISOString(), payload }) + '\r\n';
const turn = (id) => record({ type: 'task_started', turn_id: id });
const read = (path, state = 'completed', type = 'read') => record({
  type: 'item_completed',
  item: { type: 'CommandExecution', status: state, exit_code: state === 'completed' ? 0 : 1, parsed_cmd: [{ type, path }] },
});
const sessions = join(codexRoot, 'sessions');
const archived = join(codexRoot, 'archived_sessions');
mkdirSync(sessions, { recursive: true });
mkdirSync(archived, { recursive: true });
const log = join(sessions, 'rollout-test-one.jsonl');
writeFileSync(log, turn('first') + read(file) + read(file) + read(file, 'failed') + read(file, 'completed', 'unknown'));
writeFileSync(join(archived, 'rollout-test-copy.jsonl'), turn('first') + read(file));
assert.equal((await syncActivity(now)).added, 1, 'Repeated reads and duplicated turns count once.');
assert.equal((await syncActivity(now)).added, 0, 'An unchanged sync is idempotent.');

const partial = turn('next') + read(file) + record({ type: 'task_complete' }) + read(file);
appendFileSync(log, partial.slice(0, -5));
assert.equal((await syncActivity(now)).added, 1);
appendFileSync(log, partial.slice(-5));
assert.equal((await syncActivity(now)).added, 0, 'A completed line outside a turn does not count.');
const result = activityReport(7, now);
assert.equal(result.total, 2);
assert.equal(result.activeSkills, 1);
assert.equal(result.ranking[0].name, 'fixture-reading');
console.log('Skills tests passed: scoped CRUD, revision protection, reversible archive, read-only sources, and incremental deduplicated activity.');
