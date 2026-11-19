import { defineConfig } from 'astro/config';

const cityContent = {
  name: 'white-night-content',
  hooks: {
    'astro:server:setup': ({ server, logger }) => {
      if (process.env.WNC_SKILL_AUTOCOLLECT === '0' || !server.httpServer) return;
      let stop;
      let closed = false;
      server.httpServer.once('close', () => { closed = true; stop?.(); });
      void server.ssrLoadModule('/src/studio/codex-activity.ts').then(({ startSkillCollector }) => {
        if (!closed) stop = startSkillCollector({ onError: () => logger.warn('The local skill activity scan did not finish.') });
      }).catch(() => logger.warn('The local skill activity collector could not start.'));
    },
    'astro:config:setup': ({ command, injectRoute }) => {
      const dev = command === 'dev';
      injectRoute({ pattern: '/media/[name]', entrypoint: './src/db/media.ts', prerender: !dev });
      if (dev) {
        injectRoute({ pattern: '/studio', entrypoint: './src/studio/index.astro', prerender: false });
        injectRoute({ pattern: '/studio/photos', entrypoint: './src/studio/photos.ts', prerender: false });
        injectRoute({ pattern: '/studio/layout', entrypoint: './src/studio/layout.astro', prerender: false });
        injectRoute({ pattern: '/studio/skills.json', entrypoint: './src/studio/skills-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/dispatch.json', entrypoint: './src/studio/dispatch-api.ts', prerender: false });
      }
    },
  },
};

export default defineConfig({
  output: 'static',
  integrations: [cityContent],
  devToolbar: { enabled: false },
  server: { host: '127.0.0.1', port: 4321 },
});
