import { createHash, randomBytes } from 'node:crypto';

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm?: string;
}

const md5 = (value: string) => createHash('md5').update(value).digest('hex');

/**
 * Parses a `WWW-Authenticate: Digest ...` header. Returns undefined for any other scheme.
 */
export function parseDigestChallenge(header: string | undefined): DigestChallenge | undefined {
  if (!header || !/^digest\s/i.test(header)) {
    return undefined;
  }

  const params: Record<string, string> = {};
  for (const match of header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) {
    params[match[1].toLowerCase()] = match[2] ?? match[3];
  }

  if (params.realm === undefined || params.nonce === undefined) {
    return undefined;
  }

  return {
    realm: params.realm,
    nonce: params.nonce,
    qop: params.qop,
    opaque: params.opaque,
    algorithm: params.algorithm,
  };
}

/**
 * Builds the `Authorization` header for a request (RFC 2617, MD5 with optional qop=auth).
 */
export function buildDigestAuthorization(
  challenge: DigestChallenge,
  user: string,
  pass: string,
  method: string,
  uri: string,
  nonceCount: number,
  cnonce = randomBytes(8).toString('hex'),
): string {
  const ha1 = md5(`${user}:${challenge.realm}:${pass}`);
  const ha2 = md5(`${method}:${uri}`);
  const useQop = challenge.qop?.split(',').map(q => q.trim()).includes('auth');

  const parts = [
    `username="${user}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${uri}"`,
  ];

  if (useQop) {
    const nc = nonceCount.toString(16).padStart(8, '0');
    const response = md5(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`);
    parts.push('qop=auth', `nc=${nc}`, `cnonce="${cnonce}"`, `response="${response}"`);
  } else {
    parts.push(`response="${md5(`${ha1}:${challenge.nonce}:${ha2}`)}"`);
  }

  if (challenge.opaque !== undefined) {
    parts.push(`opaque="${challenge.opaque}"`);
  }
  if (challenge.algorithm !== undefined) {
    parts.push(`algorithm=${challenge.algorithm}`);
  }

  return `Digest ${parts.join(', ')}`;
}
