import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const intel = 'llmpro_x86_64.app.tar.gz';
const arm = 'llmpro_aarch64.app.tar.gz';
const exe = 'llmpro_1.2.3_x64-setup.exe';
const msi = 'llmpro_1.2.3_x64_en-US.msi';
const installers = ['llmpro_1.2.3_aarch64.dmg', 'llmpro_1.2.3_x86_64.dmg'];
const routes = {
  'darwin-aarch64': arm, 'darwin-aarch64-app': arm,
  'darwin-x86_64': intel, 'darwin-x86_64-app': intel,
  'windows-x86_64': exe, 'windows-x86_64-nsis': exe, 'windows-x86_64-msi': msi,
};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'llmpro-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = name => join(dir, name);
  const env = {
    RELEASE_TAG: 'v1.2.3', RELEASE_ASSET_DIR: dir, RELEASE_NOTES_FILE: path('notes'),
    OBS_PUBLIC_BASE_URL: 'https://obs.example', OBS_UPLOAD_DIR: path('upload'),
    STABLE_MANIFEST_PATH: path('stable.json'),
  };
  const run = name => spawnSync(process.execPath,
    [fileURLToPath(new URL(name, import.meta.url))], { env, encoding: 'utf8' });
  for (const name of [...installers, 'notes', arm, intel, exe, msi]) writeFileSync(path(name), name);
  for (const name of [arm, intel, exe, msi]) writeFileSync(path(name + '.sig'), 'signed-' + name);
  const created = run('create-latest-json.mjs');
  assert.equal(created.status, 0, created.stderr);
  writeFileSync(path('stable.json'), '{"version":"1.2.2"}');
  const read = name => JSON.parse(readFileSync(path(name), 'utf8'));
  return { path, read, publish: () => run('publish-obs-manifest.mjs') };
}

test('independent macOS updaters preserve both Windows installers and all aliases', t => {
  const { path, read, publish } = fixture(t);
  const result = publish();
  assert.equal(result.status, 0, result.stderr);
  const manifest = read('upload/latest.json');
  assert.deepEqual(manifest, read('stable.json'));
  assert.equal(Object.keys(manifest.platforms).length, 7);
  for (const [key, file] of Object.entries(routes)) {
    assert.deepEqual(manifest.platforms[key], {
      signature: 'signed-' + file, url: 'https://obs.example/llmpro/1.2.3/' + file,
    });
  }
  assert.equal(readdirSync(path('upload')).length, 11);
  for (const file of installers) assert.equal(readFileSync(path('upload/' + file), 'utf8'), file);
});

for (const [name, corrupt, expected] of [
  ['swapped architectures', p => { p['darwin-x86_64'] = p['darwin-aarch64']; }, /Unexpected updater/],
  ['missing Intel alias', p => { delete p['darwin-x86_64-app']; }, /Missing signed updater/],
  ['mixed signatures', p => { p['darwin-aarch64'].signature = 'signed-' + intel; }, /signature does not match/],
  ['missing installer', (_, path) => rmSync(path(installers[1])), /Missing or empty installer/],
]) {
  test(name + ' leaves the stable manifest unchanged', t => {
    const { path, read, publish } = fixture(t);
    const manifest = read('latest.json');
    corrupt(manifest.platforms, path);
    writeFileSync(path('latest.json'), JSON.stringify(manifest));
    const result = publish();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(read('stable.json').version, '1.2.2');
  });
}
