import { startSkillCollector, syncActivity } from '../src/studio/codex-activity.ts';

if (process.argv.includes('--watch')) {
  console.log('Collecting local Codex skill evidence according to the Agency settings.');
  const stop = startSkillCollector({
    keepAlive: true,
    onError: () => console.error('A scan failed. The collector will retry.'),
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else {
  const { added, files, limited } = await syncActivity();
  console.log(JSON.stringify({ recordsChanged: added, files, limited }));
}
