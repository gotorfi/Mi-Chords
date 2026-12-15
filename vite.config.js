import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const soundsDirectory = path.resolve(projectRoot, 'SOUNDS');

const soundFolderPlugin = {
  name: 'mi-chords-sounds-folder',
  configureServer(server) {
    server.middlewares.use('/SOUNDS', (request, response, next) => {
      if (!request.url) return next();
      let relativePath;
      try {
        relativePath = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).replace(/^\/+/, '');
      } catch {
        response.statusCode = 400;
        response.end('Invalid sound path');
        return;
      }
      const target = path.resolve(soundsDirectory, relativePath);
      if (target !== soundsDirectory && !target.startsWith(`${soundsDirectory}${path.sep}`)) {
        response.statusCode = 403;
        response.end('Forbidden');
        return;
      }
      fs.stat(target, (error, stat) => {
        if (error || !stat.isFile()) return next();
        const extension = path.extname(target).toLowerCase();
        const types = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac' };
        response.setHeader('Content-Type', types[extension] || 'application/octet-stream');
        response.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(target).pipe(response);
      });
    });
  },
  closeBundle() {
    if (!fs.existsSync(soundsDirectory)) return;
    const output = path.resolve(projectRoot, 'dist', 'SOUNDS');
    fs.rmSync(output, { recursive: true, force: true });
    fs.cpSync(soundsDirectory, output, { recursive: true });
  }
};

const repository = process.env.GITHUB_REPOSITORY || '';
const repositoryName = repository.split('/')[1] || '';
const isUserSite = repositoryName.endsWith('.github.io');
const base = process.env.GITHUB_ACTIONS === 'true' && repositoryName && !isUserSite
  ? `/${repositoryName}/`
  : '/';

export default defineConfig({
  base,
  plugins: [react(), soundFolderPlugin],
  build: {
    sourcemap: false,
    target: 'es2022'
  }
});
