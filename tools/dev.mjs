// npm run dev: the backend on :4000 and the frontend on :3000, in one terminal.
// Ctrl-C stops both. Each line says which one printed it.

import { spawn } from 'node:child_process';

const apiPort = process.env.API_PORT ?? '4000';
const env = {
  ...process.env,
  API_PORT: apiPort,
  // The frontend finds the backend here, and the backend sends browsers that open its own URL there.
  API_URL: process.env.API_URL ?? `http://127.0.0.1:${apiPort}`,
  WEB_URL: process.env.WEB_URL ?? 'http://localhost:3000',
};

const parts = [
  { name: 'api', color: 36, args: ['run', 'dev', '-w', '@dream-study/api'] },
  { name: 'web', color: 35, args: ['run', 'dev', '-w', '@dream-study/web'] },
];

const children = parts.map(({ name, color, args }) => {
  const child = spawn('npm', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const label = `\x1b[${color}m${name.padEnd(3)}\x1b[0m |`;
  for (const stream of [child.stdout, child.stderr]) {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) console.log(label, line);
    });
  }
  child.on('exit', (code) => {
    console.log(label, `stopped (${code ?? 'signal'})`);
    stopAll();
  });
  return child;
});

let stopping = false;
function stopAll() {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
}

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
