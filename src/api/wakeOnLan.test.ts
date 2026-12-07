import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createMagicPacket, isValidMac } from './wakeOnLan.js';

describe('wakeOnLan', () => {
  it('accepts colon and dash separated MACs in any case', () => {
    assert.ok(isValidMac('AA:bb:CC:dd:EE:ff'));
    assert.ok(isValidMac('aa-bb-cc-dd-ee-ff'));
    assert.ok(!isValidMac('aa:bb:cc:dd:ee'));
  });

  it('builds a magic packet of 6 x 0xFF followed by 16 MAC repetitions', () => {
    const packet = createMagicPacket('01:23:45:67:89:ab');
    assert.equal(packet.length, 102);
    assert.deepEqual([...packet.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    for (let i = 0; i < 16; i++) {
      assert.equal(packet.subarray(6 + i * 6, 12 + i * 6).toString('hex'), '0123456789ab');
    }
  });
});
