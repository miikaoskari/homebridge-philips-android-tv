import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseTVConfig } from './config.js';

const base = { name: 'TV', ip: '192.168.1.10', apiUser: 'user', apiPass: 'pass' };

describe('parseTVConfig', () => {
  it('applies defaults', () => {
    const config = parseTVConfig(base);
    assert.equal(config.apiVersion, 6);
    assert.equal(config.broadcastIP, '255.255.255.255');
    assert.equal(config.wakeUntilAPIReadyCounter, 100);
    assert.equal(config.channels.includeAll, false);
    assert.deepEqual(config.apps, []);
  });

  it('accepts legacy keys and string booleans', () => {
    const config = parseTVConfig({ ...base, macAddress: 'aa:bb:cc:dd:ee:ff', alternativePlayPause: 'true', channels: { includeAll: 'false' } });
    assert.equal(config.mac, 'aa:bb:cc:dd:ee:ff');
    assert.equal(config.alternativePlayPause, true);
    assert.equal(config.channels.includeAll, false);
  });

  it('defaults Ambilight styles and drops unknown ones', () => {
    assert.equal(parseTVConfig(base).ambilightStyles.length, 5);
    assert.deepEqual(parseTVConfig({ ...base, ambilightStyles: ['FOLLOW_VIDEO:NATURAL', 'NOPE:NOPE'] }).ambilightStyles, ['FOLLOW_VIDEO:NATURAL']);
    assert.deepEqual(parseTVConfig({ ...base, ambilightStyles: [] }).ambilightStyles, []);
  });

  it('rejects unusable entries', () => {
    assert.throws(() => parseTVConfig({ ...base, name: '' }), /name/);
    assert.throws(() => parseTVConfig({ ...base, ip: '192.168.1.300' }), /ip/);
    assert.throws(() => parseTVConfig({ ...base, mac: 'nope' }), /mac/);
    assert.throws(() => parseTVConfig({ ...base, apiPass: '' }), /credentials/);
  });
});
