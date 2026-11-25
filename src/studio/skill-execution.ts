import { createHash, randomUUID } from 'node:crypto';
import { skillTurnGroup, type SkillInvocationContext } from './codex-activity.ts';
import { installedSkills } from './codex-skills.ts';
import { activityDay, CODEX_PROVIDER, recordSkillExecution } from './skills-db.ts';
import type { SkillOutcome } from './skill-types.ts';

function saveExecution(name: string, method: string, outcome: SkillOutcome, context: SkillInvocationContext | undefined, now: Date) {
  const skill = installedSkills().find(({ summary }) => summary.name === name)?.summary;
  if (!skill) return false;
  const id = createHash('sha256').update(randomUUID()).digest('hex');
  const thread = context?.threadId ?? null;
  const turn = context?.turnId ?? null;
  const provider = context?.provider ?? CODEX_PROVIDER;
  recordSkillExecution({
    id, skillId: skill.id, skillName: skill.name, date: activityDay(now), at: now.getTime(),
    threadId: thread, turnId: turn, signal: 'skill-executed', outcome,
    group: thread && turn ? skillTurnGroup(turn, skill.id) : id,
    method,
  }, provider);
  return true;
}

export function saveXunjiExecution(outcome: SkillOutcome, context?: SkillInvocationContext, now = new Date()) {
  const method = context?.threadId
    ? context.provider === 'antigravity' ? 'xunji-antigravity-read' : 'xunji-codex-read'
    : 'xunji-dispatch-read';
  return saveExecution('xunji-all-skills', method, outcome, context, now);
}

export function saveEmailToSelfExecution(context: SkillInvocationContext, now = new Date()) {
  return saveExecution('email-to-self', 'mailmaster-self-send', 'success', context, now);
}
