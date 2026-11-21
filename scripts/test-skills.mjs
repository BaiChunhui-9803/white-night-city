import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempDisposableSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { archiveSkill, catalogue, createSkill, readSkill, restoreSkill, saveSkill } from '../src/studio/codex-skills.ts';
import { skillTurnGroup, syncActivity } from '../src/studio/codex-activity.ts';
import { activityDay, activityReport, skillsDatabase } from '../src/studio/skills-db.ts';
import { saveEmailToSelfExecution, saveXunjiExecution } from '../src/studio/skill-execution.ts';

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
const threadId = '01a1eeff-7e1d-7363-b146-27ffba4e6a87';
const session = JSON.stringify({ type: 'session_meta', payload: { id: threadId } }) + '\r\n';
const read = (path, state = 'completed', type = 'read') => record({
  type: 'item_completed',
  item: { type: 'CommandExecution', status: state, exit_code: state === 'completed' ? 0 : 1, parsed_cmd: [{ type, path }] },
});
const sessions = join(codexRoot, 'sessions');
const archived = join(codexRoot, 'archived_sessions');
mkdirSync(sessions, { recursive: true });
mkdirSync(archived, { recursive: true });
const log = join(sessions, 'rollout-test-one.jsonl');
const old = skillsDatabase();
try {
  old.prepare('INSERT INTO skill_evidence (provider, evidence_id, signal, skill_id, skill_name, occurred_on) VALUES (?,?,?,?,?,?)')
    .run('codex', skillTurnGroup('first', id), 'skill-file-read', id, 'fixture-reading', activityDay(now));
} finally { old.close(); }

writeFileSync(log, session + turn('first') + read(file) + read(file) + read(file, 'failed') + read(file, 'completed', 'unknown'));
writeFileSync(join(archived, 'rollout-test-copy.jsonl'), session + turn('first') + read(file));
assert.equal((await syncActivity(now)).added, 1, 'Repeated reads and duplicated turns count once.');
assert.equal(activityReport(7, now).log.rows[0].at, now.getTime(), 'Date-only legacy rows gain precise event times.');
assert.equal(activityReport(7, now).log.rows[0].threadId, threadId);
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

function shell(command, output, status = 'completed', exitCode = 0) {
  return record({ type: 'item_completed', item: {
    type: 'CommandExecution', status, exit_code: exitCode, parsed_cmd: [{ type: 'unknown' }],
    command: ['powershell.exe', '-Command', command], aggregated_output: output,
  } });
}

const literal = "Get-Content -LiteralPath '" + file + "' | Select-Object -First 150";
const attachment = record({ type: 'item_completed', item: { type: 'UserMessage',
  content: [{ type: 'text', text: 'A mention alone is not counted.' }, { type: 'skill', name: 'fixture-reading', path: file }],
} });
appendFileSync(log, turn('no-output') + shell(literal, 'Unrelated output') + turn('sample-text') + shell("@'\n" + literal + "\n'@", edited)
  + turn('alternate-read') + shell(literal, edited) + attachment);
assert.equal((await syncActivity(now)).added, 2, 'Corroborated PowerShell read and attachment are separate evidence.');
const backfilled = activityReport(7, now, 'all', id);
assert.equal(backfilled.total, 3);
assert.ok(backfilled.log.rows.some((row) => row.turnId === 'alternate-read' && row.method === 'powershell-read'));
assert.equal(activityReport(7, now, 'skill-selected').total, 1);

const batchRead = `Get-Content -Raw -Encoding utf8 '${file}'; git status --short; rg --files -g 'AGENTS.md'`;
appendFileSync(log, turn('failed-batch-read') + shell(batchRead, edited + '\n## main\n', 'failed', 1)
  + turn('failed-batch-no-read') + shell(batchRead, 'Get-Content failed\n' + edited, 'failed', 1)
  + turn('unverified-later-read') + shell('Get-Date; ' + batchRead, edited, 'failed', 1));
const processed = skillsDatabase();
try {
  const stat = statSync(log);
  const key = createHash('sha256').update('rollout-test-one.jsonl').digest('hex');
  processed.prepare('UPDATE skill_capture_offsets SET byte_offset = ?, modified_ms = ?, parser_version = 0 WHERE file_key = ?')
    .run(stat.size, Math.trunc(stat.mtimeMs), key);
} finally { processed.close(); }
assert.equal((await syncActivity(now)).added, 1, 'An old cursor is replayed and the proven read in the failed batch is recovered.');
assert.equal((await syncActivity(now)).added, 0, 'The recovered evidence is deduplicated on later syncs.');
const recovered = activityReport(7, now, 'skill-file-read', id).log.rows;
assert.ok(recovered.some((row) => row.turnId === 'failed-batch-read' && row.method === 'powershell-read' && row.threadId === threadId));
assert.ok(!recovered.some((row) => ['failed-batch-no-read', 'unverified-later-read'].includes(row.turnId)));

const xunjiId = createSkill(markdown.replace('fixture-reading', 'xunji-all-skills'));
const xunjiFile = join(userRoot, 'xunji-all-skills', 'SKILL.md');
appendFileSync(log, turn('xunji-check') + read(xunjiFile));
assert.equal((await syncActivity(now)).added, 1);
assert.equal(saveXunjiExecution('success', { threadId, turnId: 'xunji-check' }, now), true);
const verified = activityReport(7, now, 'skill-executed', xunjiId);
assert.equal(verified.total, 1);
assert.equal(verified.log.rows[0].outcome, 'success');
const allXunji = activityReport(7, now, 'all', xunjiId);
assert.equal(allXunji.ranking.find((item) => item.id === xunjiId).count, 1, 'Two evidence sources do not duplicate a linked turn.');
assert.equal(allXunji.log.total, 2);
assert.ok(allXunji.log.rows.every((row) => row.threadId === threadId && row.turnId === 'xunji-check'));

const emailId = createSkill(markdown.replace('fixture-reading', 'email-to-self'));
const emailFile = join(userRoot, 'email-to-self', 'SKILL.md');
appendFileSync(log, turn('mail-check') + read(emailFile));
assert.equal((await syncActivity(now)).added, 1);
assert.equal(saveEmailToSelfExecution({ threadId, turnId: 'mail-check' }, now), true);
const email = activityReport(7, now, 'all', emailId);
assert.equal(email.ranking.find((item) => item.id === emailId).count, 1);
assert.equal(email.log.total, 2);
const receipt = email.log.rows.find((row) => row.signal === 'skill-executed');
assert.equal(receipt.method, 'mailmaster-self-send');
assert.equal(receipt.outcome, 'success');
assert.equal(receipt.at, now.getTime());
assert.equal(receipt.threadId, threadId);
assert.equal(receipt.turnId, 'mail-check');
console.log('Skills tests passed: CRUD, archive, restart-safe capture, historical enrichment, PowerShell corroboration, and linked execution receipts.');
