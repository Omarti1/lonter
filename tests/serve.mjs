import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

export async function serveBuild(prefix = '/lonter/') {
  const directory = resolve('dist');
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (!path.startsWith(prefix)) throw new Error('Outside app');
      const filename = resolve(join(directory, decodeURIComponent(path.slice(prefix.length) || 'index.html')));
      if (!filename.startsWith(directory + sep)) throw new Error('Outside app');
      const file = await stat(filename);
      if (!file.isFile()) throw new Error('Missing file');
      response.writeHead(200, { 'Content-Type': types[extname(filename)] ?? 'text/plain; charset=utf-8' });
      createReadStream(filename).pipe(response);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}${prefix}`,
    close: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
  };
}
