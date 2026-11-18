import { createHash, randomUUID } from 'node:crypto';
import { skillTurnGroup, type SkillInvocationContext } from './codex-activity.ts';
import { installedSkills } from './codex-skills.ts';
import { activityDay, recordSkillExecution } from './skills-db.ts';
import type { SkillOutcome } from './skill-types.ts';

export function saveXunjiExecution(outcome: SkillOutcome, context?: SkillInvocationContext, now = new Date()) {
  const skill = installedSkills().find(({ summary }) => summary.name === 'xunji-all-skills')?.summary;
  if (!skill) return false;
  const id = createHash('sha256').update(randomUUID()).digest('hex');
  const thread = context?.threadId ?? null;
  const turn = context?.turnId ?? null;
  recordSkillExecution({
    id, skillId: skill.id, skillName: skill.name, date: activityDay(now), at: now.getTime(),
    threadId: thread, turnId: turn, signal: 'skill-executed', outcome,
    group: thread && turn ? skillTurnGroup(turn, skill.id) : id,
    method: thread ? 'xunji-codex-read' : 'xunji-dispatch-read',
  });
  return true;
}
