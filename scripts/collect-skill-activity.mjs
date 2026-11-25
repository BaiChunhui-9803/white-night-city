import { startAntigravitySkillCollector, syncAntigravitySkillActivity } from '../src/studio/antigravity-activity.ts';
import { startSkillCollector, syncActivity } from '../src/studio/codex-activity.ts';

if (process.argv.includes('--watch')) {
  console.log('Collecting local Codex and Antigravity skill evidence according to the Agency settings.');
  const stopCodex = startSkillCollector({
    keepAlive: true,
    onError: () => console.error('A Codex skill scan failed. The collector will retry.'),
  });
  const stopAntigravity = startAntigravitySkillCollector({
    keepAlive: true,
    onError: () => console.error('An Antigravity skill scan failed. The collector will retry.'),
  });
  const stop = () => { stopCodex(); stopAntigravity(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else {
  const [codex, antigravity] = await Promise.all([syncActivity(), syncAntigravitySkillActivity()]);
  console.log(JSON.stringify({
    recordsChanged: codex.added + antigravity.added,
    files: codex.files + antigravity.files,
    limited: codex.limited || antigravity.limited,
    codex,
    antigravity,
  }));
}
