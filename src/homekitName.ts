// Characters HAP-NodeJS accepts inside a name (it warns about anything else, and the Home app may reject the accessory).
const DISALLOWED = /[^\p{L}\p{N}\p{Zs}\u2019'&!._:;()/,-]+/gu;
// Names must start and end with a letter or number.
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/**
 * Turns a TV-provided or user-provided name into one HomeKit accepts, e.g. "Disney+" becomes "Disney Plus".
 */
export function toHomeKitName(name: string, fallback = 'Input'): string {
  let cleaned = name
    // Some TVs send JSON-escaped slashes in channel names, e.g. "INTER 24\/7".
    .replace(/\\\//g, '/')
    .replace(/\+/g, ' Plus ')
    .replace(DISALLOWED, ' ')
    .replace(/\s+/g, ' ')
    .replace(EDGES, '')
    .trim();
  // Trimming can cut off a closing bracket, e.g. "News (HD)" -> "News (HD"; drop brackets that no longer pair up.
  if ((cleaned.match(/\(/g) ?? []).length !== (cleaned.match(/\)/g) ?? []).length) {
    cleaned = cleaned.replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
  }
  return cleaned || fallback;
}
