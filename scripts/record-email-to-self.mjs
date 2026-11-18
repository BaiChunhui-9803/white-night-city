import { activeSkillContext } from '../src/studio/codex-activity.ts';
import { saveEmailToSelfExecution } from '../src/studio/skill-execution.ts';

if (process.argv[2] !== '--sent') throw new Error('Pass --sent after confirming the email was sent.');
const now = new Date();
const context = await activeSkillContext();
if (!saveEmailToSelfExecution(context, now)) throw new Error('The global email-to-self skill was not found.');
console.log(JSON.stringify({ recordedAt: now.toISOString(), conversationLinked: !!context.threadId, turnLinked: !!context.turnId }));
