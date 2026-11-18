import { portalDay } from '../src/data/dispatch.ts';
import { activeSkillContext } from '../src/studio/codex-activity.ts';
import { syncXunji } from '../src/studio/dispatch-xunji.ts';

const day = portalDay();
const context = await activeSkillContext();
const { fetched, cached, failed, activityRecorded } = await syncXunji({ from: day, to: day }, false, context);
console.log(JSON.stringify({ day, fetched, cached, failed, activityRecorded, conversationLinked: !!context.threadId, turnLinked: !!context.turnId }));
if (failed || activityRecorded === false) process.exitCode = 1;
