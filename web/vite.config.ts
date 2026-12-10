import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import basicSsl from '@vitejs/plugin-basic-ssl';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// pnpm dev (SSL=1): one address that works however it's opened. Port 7722 takes both HTTP and HTTPS
// and passes each connection through untouched (a TLS handshake starts with byte 0x16): HTTPS to Vite,
// which listens on 7725 on this computer only, with a self-signed certificate; HTTP to a small server
// that hands localhost requests to Vite (browsers count localhost as secure) and sends other devices
// to HTTPS, since audio worklets need a secure page.
const DEV_PORT = 7722;
const VITE_PORT = 7725;
const isLocal = (host: string) => {
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name === 'localhost' || name.endsWith('.localhost') || name === '127.0.0.1' || name === '::1';
};

function frontDoor(): Plugin {
  return {
    name: 'retromidi-front-door',
    apply: 'serve',
    configureServer(server) {
      const vite = server.httpServer;
      if (!vite) return;
      const plain = http.createServer((req, res) => {
        if (isLocal(req.headers.host ?? '')) { vite.emit('request', req, res); return; }
        res.writeHead(307, { Location: `https://${req.headers.host ?? ''}${req.url ?? '/'}` }).end();
      });
      plain.on('upgrade', (req, socket, head) => vite.emit('upgrade', req, socket, head)); // hot reload
      plain.listen(0, '127.0.0.1');
      const door = net.createServer(client => {
        client.on('error', () => client.destroy());
        client.once('data', first => {
          client.pause();
          const port = first[0] === 0x16 ? VITE_PORT : (plain.address() as AddressInfo).port;
          const inner = net.connect(port, '127.0.0.1', () => { inner.write(first); client.pipe(inner).pipe(client); });
          inner.on('error', () => client.destroy());
          client.on('close', () => inner.destroy());
        });
      });
      door.listen(DEV_PORT);
      vite.on('close', () => { door.close(); plain.close(); });
      server.printUrls = () => {
        const lan = Object.values(os.networkInterfaces()).flat()
          .filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a!.address);
        server.config.logger.info(`  ➜  This computer: http://localhost:${DEV_PORT}/`);
        for (const ip of lan) server.config.logger.info(`  ➜  Other devices: https://${ip}:${DEV_PORT}/ (accept the certificate once)`);
      };
    },
  };
}

/** The About box's version line: the latest release tag and this build's commit. */
function versionLine(): string {
  const git = (...args: string[]) => {
    try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
  };
  const tag = git('describe', '--tags', '--abbrev=0').replace(/^v/, '');
  const sha = git('rev-parse', '--short=7', 'HEAD') || 'unknown';
  return tag ? `Version ${tag} (web build ${sha})` : `Web build ${sha}`;
}

export default defineConfig({
  plugins: process.env.SSL ? [basicSsl(), frontDoor()] : [],
  define: { __APP_VERSION__: JSON.stringify(versionLine()) },
  worker: { format: 'es' },
  server: {
    fs: { allow: ['..'] }, // assets/glyphs.txt is shared with the Mac app
    ...(process.env.SSL ? { host: '127.0.0.1', port: VITE_PORT, strictPort: true, hmr: { clientPort: DEV_PORT } } : {}),
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 120_000,
  },
});
