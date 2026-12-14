import { defineConfig } from 'astro/config';

const YAWCAM_PROXY_RE = /^\/(?:studio\/camera-embed(?:\/|$)|api(?:\/|$)|ws(?:\/|$)|stream(?:\/|$)|vod(?:\/|$)|images\/|actuator\/|assets\/|app-env\.js$|logo(?:192|512)?\.png$|notification-logo\.png$|manifest\.webmanifest$)/;
const YAWCAM_WS_RE = /^\/(?:studio\/camera-embed\/)?ws(?:\/|$)/;

const yawcamReverseProxyPlugin = {
  name: 'wnc-camera-reverse-proxy',
  configureServer(server) {
    let proxyModPromise = null;
    const loadProxy = () => (proxyModPromise ??= import('./src/studio/camera-proxy.ts'));

    // Auto-ensure Yawcam Ai stays running silently in the background when dev server boots.
    if (process.env.WNC_DISABLE_CAMERA_PROBE !== '1') {
      void import('./src/studio/camera-service.ts')
        .then(({ ensureYawcamBackgroundRunning }) => ensureYawcamBackgroundRunning())
        .catch(() => {});
    }
    // Auto-ensure 163 Mail Reply Bridge stays running when the user enables autoStart in Observer -> Mail Bridge.
    if (process.env.WNC_DISABLE_MAIL_BRIDGE_AUTOSTART !== '1') {
      void import('./src/studio/mail-bridge-service.ts')
        .then(({ ensureMailBridgeBackgroundRunning }) => ensureMailBridgeBackgroundRunning())
        .catch(() => {});
    }

    server.middlewares.use((req, res, next) => {
      const rawUrl = req.url || '';
      const qIdx = rawUrl.indexOf('?');
      const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
      if (!YAWCAM_PROXY_RE.test(pathname)) {
        next();
        return;
      }
      void loadProxy().then(({ handleCameraProxyHttp }) => {
        if (!handleCameraProxyHttp(req, res)) next();
      }).catch(() => next());
    });
    if (server.httpServer && typeof server.httpServer.prependListener === 'function') {
      server.httpServer.prependListener('upgrade', (req, socket, head) => {
        const rawUrl = req.url || '';
        const qIdx = rawUrl.indexOf('?');
        const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        if (!YAWCAM_WS_RE.test(pathname)) return;
        void loadProxy().then(({ handleCameraProxyUpgrade }) => {
          handleCameraProxyUpgrade(req, socket, head);
        }).catch(() => socket.destroy());
      });
    }
  },
};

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
        injectRoute({ pattern: '/studio/network.json', entrypoint: './src/studio/network-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/network-bridge.json', entrypoint: './src/studio/network-bridge-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/network-rules/[kind]', entrypoint: './src/studio/network-rules-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/camera.json', entrypoint: './src/studio/camera-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/camera-archive.json', entrypoint: './src/studio/camera-archive-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/camera-recording', entrypoint: './src/studio/camera-recording-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/camera-event-image', entrypoint: './src/studio/camera-event-image-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/mail-bridge.json', entrypoint: './src/studio/mail-bridge-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/dispatch.json', entrypoint: './src/studio/dispatch-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/companion.json', entrypoint: './src/studio/companion-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/companion-asset/[name]', entrypoint: './src/studio/companion-asset-api.ts', prerender: false });
        injectRoute({ pattern: '/studio/companion-upload', entrypoint: './src/studio/companion-upload-api.ts', prerender: false });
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
  vite: { plugins: [yawcamReverseProxyPlugin] },
  devToolbar: { enabled: false },
  server: { host: '127.0.0.1', port: 4321 },
});
