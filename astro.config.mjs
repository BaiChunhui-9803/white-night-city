import { defineConfig } from 'astro/config';

const cityContent = {
  name: 'white-night-content',
  hooks: {
    'astro:server:setup': ({ server, logger }) => {
      if (!server.httpServer) return;
      let stop;
      let closed = false;
      server.httpServer.once('close', () => { closed = true; stop?.(); });
      void server.ssrLoadModule('/src/studio/agency-collectors.ts').then(({ startAgencyCollectors }) => {
        if (!closed) stop = startAgencyCollectors((service) => logger.warn(`Scheduled refresh for ${service} did not finish.`));
      }).catch(() => logger.warn('The Agency collectors could not start.'));
    },
    'astro:config:setup': ({ command, injectRoute }) => {
      const dev = command === 'dev';
      injectRoute({ pattern: '/media/[name]', entrypoint: './src/db/media.ts', prerender: !dev });
      if (dev) {
        injectRoute({ pattern: '/studio', entrypoint: './src/studio/index.astro', prerender: false });
        injectRoute({ pattern: '/studio/photos', entrypoint: './src/studio/photos.ts', prerender: false });
        injectRoute({ pattern: '/studio/layout', entrypoint: './src/studio/layout.astro', prerender: false });
        injectRoute({ pattern: '/studio/skills.json', entrypoint: './src/studio/skills-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/authorization.json', entrypoint: './src/studio/authorization-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/dispatch.json', entrypoint: './src/studio/dispatch-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/companion.json', entrypoint: './src/studio/companion-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/repositories.json', entrypoint: './src/studio/repositories-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/experiment-console.json', entrypoint: './src/studio/experiment-console-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/experiment-hub.json', entrypoint: './src/studio/experiment-hub-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/experiment-hub-asset', entrypoint: './src/studio/experiment-hub-asset.ts', prerender: false });
        injectRoute({ pattern: '/studio/roadmaps.json', entrypoint: './src/studio/roadmap-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/modules.json', entrypoint: './src/studio/module-catalog-api.ts', prerender: false });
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
