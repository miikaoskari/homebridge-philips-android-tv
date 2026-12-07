import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { toHomeKitName } from './homekitName.js';

describe('toHomeKitName', () => {
  it('keeps valid names unchanged', () => {
    assert.equal(toHomeKitName('Yle TV1 HD'), 'Yle TV1 HD');
    assert.equal(toHomeKitName('Living Room TV'), 'Living Room TV');
    assert.equal(toHomeKitName('News (Finland) Live'), 'News (Finland) Live');
  });

  it('spells out plus signs', () => {
    assert.equal(toHomeKitName('Disney+'), 'Disney Plus');
    assert.equal(toHomeKitName('Apple TV+'), 'Apple TV Plus');
  });

  it('removes unsupported characters and symbols at the edges', () => {
    assert.equal(toHomeKitName('How to…'), 'How to');
    assert.equal(toHomeKitName('★ Movies ★'), 'Movies');
    assert.equal(toHomeKitName('"News"'), 'News');
    assert.equal(toHomeKitName('Rock & Roll (HD)'), 'Rock & Roll HD');
    assert.equal(toHomeKitName('INTER 24\\/7'), 'INTER 24/7');
    assert.equal(toHomeKitName('Sony One | Comedy TV'), 'Sony One Comedy TV');
  });

  it('falls back when nothing usable is left', () => {
    assert.equal(toHomeKitName('+++'), 'Plus Plus Plus');
    assert.equal(toHomeKitName('***'), 'Input');
    assert.equal(toHomeKitName('', 'TV'), 'TV');
  });
});
