import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rtmVendorSource } from '../scripts/rtm-vendor.js';

const local = fileURLToPath(new URL('agent/', import.meta.url));
const shared = resolve(local, '../../examples/agent');
const root = resolve(local, '../..');
const stage = await mkdtemp(join(tmpdir(), 'seoul-cn-'));
const output = resolve(process.argv[2] || `seoul-cn-${Date.now()}.aix`);
try {
  // Keep a separate installation identity across builds of the Mandarin guide.
  await mkdir(join(local, '.aix'), { recursive: true });
  await symlink(join(local, '.aix'), join(stage, '.aix'), 'junction');
  const copy = (base, name, target = name) =>
    cp(join(base, name), join(stage, target), { recursive: true });
  await copy(local, 'configuration.local.js', 'configuration.js');
  for (const name of ['app.js', 'package.json', 'assets', 'workers']) await copy(shared, name);
  for (const name of ['captions.js', 'presentation.js', 'photo.js', 'tools.js'])
    await copy(shared, 'pages/call/' + name);
  await copy(local, 'app.json');
  await copy(local, 'pages');
  const sdk = 'lib/agora-aiui/';
  for (const name of await readdir(join(root, 'src')))
    if (name.endsWith('.js') && name !== 'rtm-vendor.js')
      await copy(root, 'src/' + name, sdk + name);
  await copy(root, 'LICENSE', sdk + 'LICENSE');
  await writeFile(join(stage, sdk + 'rtm-vendor.js'), await rtmVendorSource());
  const cli = fileURLToPath(import.meta.resolve('@yodaos-pkg/aix-cli'));
  execFileSync(process.execPath, [cli, 'pack', stage, '-o', output, '-O'], { stdio: 'inherit' });
} finally {
  await rm(stage, { recursive: true, force: true });
}
