// Builds the menu file for the static demo: runs the real server once on an empty database and saves its answer.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const port = 3013;
const root = fileURLToPath(new URL('..', import.meta.url));
const server = spawn(process.execPath, [join(root, 'src', 'server.js')], { env: { ...process.env, PORT: String(port), DATABASE_PATH: join(mkdtempSync(join(tmpdir(), 'nejiu-demo-')), 'demo.db') }, stdio: ['ignore', 'ignore', 'inherit'] });
try {
  let response;
  for (let attempt = 0; attempt < 100 && !response; attempt += 1) {
    try { response = await fetch(`http://127.0.0.1:${port}/api/products`); } catch { await sleep(100); }
  }
  const { products } = await response.json();
  if (!products?.length) throw new Error('Menu kosong');
  mkdirSync(join(root, 'public', 'demo'), { recursive: true });
  writeFileSync(join(root, 'public', 'demo', 'products.json'), JSON.stringify({ demo: true, products }));
  console.log(`Demo: ${products.length} menu`);
} finally {
  server.kill();
}
