import './prepare-agent.js';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const app = fileURLToPath(new URL('../examples/agent/', import.meta.url));
const { values, positionals } = parseArgs({
  options: { overlay: { type: 'string' } },
  allowPositionals: true,
});
if (values.overlay === '') throw new Error('--overlay needs a directory.');
const overlay = values.overlay && path.resolve(values.overlay);
const project = overlay || app;
// Rokid AIUI Studio keeps the first package it saw under a file name. A later upload with the
// same name is saved with the old checksum, and the glasses then keep the old build.
const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const output = path.resolve(
  positionals[0] || `${overlay ? 'seoul-cn' : 'seoul-guide'}-${stamp}.aix`,
);
const stage = await mkdtemp(path.join(tmpdir(), 'seoul-guide-'));
try {
  // Never use the English project's local credentials for an overlay.
  const local = path.join(project, 'configuration.local.js');
  await copyFile(
    overlay || existsSync(local) ? local : path.join(app, 'configuration.js'),
    path.join(stage, 'configuration.js'),
  );
  // Each build uses a fresh staging directory but shares the project's AIX identity.
  const identityDirectory = path.join(project, '.aix');
  await mkdir(identityDirectory, { recursive: true });
  await symlink(identityDirectory, path.join(stage, '.aix'), 'junction');
  for (const name of ['app.js', 'package.json', 'pages', 'workers', 'assets', 'lib/agora-aiui']) {
    const target = path.join(stage, name);
    await cp(path.join(app, name), target, { recursive: true });
    if (overlay && existsSync(path.join(overlay, name)))
      await cp(path.join(overlay, name), target, { recursive: true });
  }
  const manifest = path.join(stage, 'app.json');
  await copyFile(path.join(app, 'app.json'), manifest);
  if (overlay) {
    const base = JSON.parse(await readFile(manifest, 'utf8'));
    const overrides = JSON.parse(await readFile(path.join(overlay, 'app.json'), 'utf8'));
    await writeFile(manifest, JSON.stringify({ ...base, ...overrides }));
  }
  const cli = fileURLToPath(import.meta.resolve('@yodaos-pkg/aix-cli'));
  execFileSync(process.execPath, [cli, 'pack', stage, '-o', output, '-O'], { stdio: 'inherit' });
} finally {
  await rm(stage, { recursive: true, force: true });
}
