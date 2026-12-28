import { resolve } from "node:path";
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { loadEnv, type Plugin } from 'vite';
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
      // On a .env change Vite configures the replacement before it closes the old listener.
      vite.once('listening', () => door.listen(DEV_PORT));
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

/** GM.SF2's SHA-256, from golden.json: the page accepts only that exact file from a source. */
function soundFontHash(): string | null {
  const golden = JSON.parse(readFileSync(new URL('../tests/fixtures/golden.json', import.meta.url), 'utf8'));
  return typeof golden.sf2 === 'string' && /^[0-9a-f]{64}$/.test(golden.sf2) ? golden.sf2 : null;
}

/** Where the page fetches GM.SF2 from, best first: GM_SOURCE, one URL per line (the deploy sets it
 *  from a secret). https:// URLs only (a /path for the tests); other lines are skipped, named by
 *  number since build logs can be public. None, or no hash to check copies against: nowhere, and
 *  Windows 98 mode asks the visitor for the file. */
function soundFontSources(hash: string | null, localDev: boolean): string[] {
  // Vite hasn't loaded .env.development.local yet when this config runs. Keep it out of builds.
  const sources = process.env.GM_SOURCE
    ?? (localDev ? loadEnv('development', import.meta.dirname, 'GM_SOURCE').GM_SOURCE : undefined);
  const lines = (sources ?? '').split(/[\r\n]+/).map(s => s.trim()).filter(Boolean);
  if (lines.length && !hash) {
    console.warn('GM_SOURCE ignored: golden.json has no sf2 hash to check downloads against');
    return [];
  }
  return lines.filter((s, i) => {
    const ok = /^https:\/\/[^/\s]+\/\S*$/.test(s) || /^\/\S*$/.test(s);
    if (!ok) console.warn(`GM_SOURCE line ${i + 1} skipped: not an https:// URL`);
    return ok;
  });
}

export default defineConfig(({ command, mode }) => ({
  plugins: process.env.SSL ? [basicSsl(), frontDoor()] : [],
  define: {
    __SC55_HASHES__: JSON.stringify(Object.fromEntries(Array.from(
      readFileSync(resolve(import.meta.dirname, '../Sources/RetroMIDI/SoundCanvasROMs.swift'), 'utf8')
        .matchAll(/ROM\(name: "([^"]+)",\s*size: [\d_]+,\s*sha256: "([a-f0-9]{64})"/g),
      match => [match[2], match[1]]))),
    __ROLAND_SOURCES__: JSON.stringify((process.env.ROLAND_SOURCE ??
      (command === 'serve' && mode === 'development' ? loadEnv(mode, import.meta.dirname, 'ROLAND_SOURCE').ROLAND_SOURCE : '') ?? '')
      .split(/[\r\n]+/).map(line => line.trim()).filter(line => /^(https:\/\/|\/(?!\/))\S+/.test(line))),
    __APP_VERSION__: JSON.stringify(versionLine()),
    __SOUND_FONT_SOURCES__: JSON.stringify(soundFontSources(soundFontHash(), command === 'serve' && mode === 'development')),
    __SOUND_FONT_SHA256__: JSON.stringify(soundFontHash()),
  },
  worker: { format: 'es' },
  build: {
    ...(mode === "den" ? { outDir: "dist-den", copyPublicDir: false } : {}),
    rolldownOptions: {
      input: mode === "den" ? "den.html" : ["index.html", "den.html"],
      output: {
        // Keep spaces and uppercase extensions in the displayed names, out of deploy asset paths.
        assetFileNames({ names }) {
          const ext = names[0]?.match(/\.(mid|midi|rmi|kar|smf)$/i)?.[1];
          return ext ? `assets/sample-[hash].${ext.toLowerCase()}` : 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
  server: {
    fs: { allow: ['..'] }, // assets/glyphs.txt is shared with the Mac app
    ...(process.env.SSL ? { host: '127.0.0.1', port: VITE_PORT, strictPort: true, hmr: { clientPort: DEV_PORT } } : {}),
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    testTimeout: 120_000,
  },
}));
