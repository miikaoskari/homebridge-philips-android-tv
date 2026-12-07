import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildDigestAuthorization, parseDigestChallenge } from './digestAuth.js';

describe('parseDigestChallenge', () => {
  it('parses the challenge sent by Philips TVs', () => {
    const challenge = parseDigestChallenge('Digest realm="XTV", domain="/", nonce="abc==", algorithm=MD5, qop="auth"');
    assert.deepEqual(challenge, { realm: 'XTV', nonce: 'abc==', qop: 'auth', opaque: undefined, algorithm: 'MD5' });
  });

  it('ignores other schemes', () => {
    assert.equal(parseDigestChallenge('Basic realm="x"'), undefined);
    assert.equal(parseDigestChallenge(undefined), undefined);
  });
});

describe('buildDigestAuthorization', () => {
  it('matches the RFC 2617 example', () => {
    const header = buildDigestAuthorization(
      { realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', qop: 'auth,auth-int', opaque: '5ccc069c403ebaf9f0171e9517f40e41' },
      'Mufasa', 'Circle Of Life', 'GET', '/dir/index.html', 1, '0a4f113b');

    assert.match(header, /response="6629fae49393a05397450978507c4ef1"/);
    assert.match(header, /nc=00000001/);
    assert.match(header, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);
  });
});
