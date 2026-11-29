import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ConfigStore, detectLazerLogsPath } from '../src/core/config-store.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olt-config-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ConfigStore', () => {
  it('loads defaults when config.json does not exist', () => {
    const dir = makeTempDir();
    const store = new ConfigStore({ rootDir: dir, env: {} });
    const pub = store.getPublicConfig();

    assert.equal(pub.overlay.w, 462);
    assert.equal(pub.overlay.h, 540);
    assert.equal(pub.overlay.theme, 'vidoxlabs');
    assert.equal(pub.overlay.layout, 'slot');
    assert.equal(pub.hasClientSecret, false);
    assert.equal(store.hasCredentials(), false);
  });

  it('strips secret from config.json and prefers OSU_CLIENT_SECRET env over config.local.json', () => {
    const dir = makeTempDir();
    const fileSecret = 'local_file_secret_value_123';
    const envSecret = 'env_secret_value_456';

    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        osu: {
          username: 'TestUser',
          mode: 'osu',
          clientId: '12345',
          clientSecret: 'bad_in_config',
        },
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'config.local.json'),
      JSON.stringify({ osu: { clientSecret: fileSecret } }),
    );

    const storeFromFile = new ConfigStore({ rootDir: dir, env: {} });
    assert.equal(storeFromFile.getClientSecret(), fileSecret);
    assert.equal(storeFromFile.hasCredentials(), true);

    const pub = storeFromFile.getPublicConfig();
    assert.equal(pub.hasClientSecret, true);
    assert.equal('clientSecret' in pub.osu, false);
    assert.equal(JSON.stringify(pub).includes(fileSecret), false);

    const storeFromEnv = new ConfigStore({
      rootDir: dir,
      env: { OSU_CLIENT_SECRET: envSecret },
    });
    assert.equal(storeFromEnv.getClientSecret(), envSecret);
  });

  it('throws helpful error on invalid config.json', () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({
        server: { host: '0.0.0.0', port: 99999 },
      }),
    );
    assert.throws(() => new ConfigStore({ rootDir: dir, env: {} }), /Invalid config\.json/);
  });

  it('persists config updates without writing clientSecret into config.json', () => {
    const dir = makeTempDir();
    const store = new ConfigStore({ rootDir: dir, env: {} });
    const nextSecret = 'brand_new_secret_789';

    const updated = store.updateConfig(
      {
        osu: { username: 'Vioxniv', clientId: '54321' },
        overlay: { days: 14, theme: 'osu-pink' },
      },
      nextSecret,
    );

    assert.equal(updated.osu.username, 'Vioxniv');
    assert.equal(updated.overlay.days, 14);
    assert.equal(updated.hasClientSecret, true);

    const savedConfigRaw = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
    assert.equal(savedConfigRaw.includes(nextSecret), false);
    assert.equal(savedConfigRaw.includes('clientSecret'), false);

    const savedLocalRaw = fs.readFileSync(path.join(dir, 'config.local.json'), 'utf8');
    assert.equal(savedLocalRaw.includes(nextSecret), true);
  });

  it('detects osu!lazer log paths per OS', () => {
    assert.equal(
      detectLazerLogsPath('darwin', {}, path.join('/tmp', 'home-a')),
      path.join('/tmp', 'home-a', 'Library', 'Application Support', 'osu', 'logs'),
    );
    assert.equal(
      detectLazerLogsPath('linux', { XDG_DATA_HOME: '/tmp/xdg' }, '/tmp/home-b'),
      path.join('/tmp/xdg', 'osu', 'logs'),
    );
    assert.equal(
      detectLazerLogsPath('win32', { APPDATA: 'C:\\AppData\\Roaming' }, 'C:\\Home'),
      path.join('C:\\AppData\\Roaming', 'osu', 'logs'),
    );
  });
});
