import { AMBILIGHT_STYLES, DEFAULT_AMBILIGHT_STYLES } from './ambilight.js';
import { isValidMac } from './api/wakeOnLan.js';

export interface TVConfig {
  name: string;
  ip: string;
  mac?: string;
  broadcastIP: string;
  wakeOnLanRequests: number;
  wakeOnLanTimeout: number;
  apiUser: string;
  apiPass: string;
  apiVersion: number;
  wakeUntilAPIReadyCounter: number;
  alternativePlayPause: boolean;
  dedicatedMuteSwitch: boolean;
  dedicatedVolumeLightbulb: boolean;
  ambilight: boolean;
  ambilightStyles: string[];
  apps: string[];
  channels: {
    includeAll: boolean;
    useFavorites: boolean;
    favoriteListId: string;
    channels: string[];
  };
}

const IPV4_PATTERN = /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/;

const asBoolean = (value: unknown, fallback = false) =>
  typeof value === 'boolean' ? value : typeof value === 'string' ? value === 'true' : fallback;

const asNumber = (value: unknown, fallback: number) => {
  const number = Number(value);
  return value === undefined || value === null || value === '' || Number.isNaN(number) ? fallback : number;
};

const asStringArray = (value: unknown) => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);

/**
 * Normalizes one entry of the platform `tvs` array, accepting legacy keys
 * (`macAddress`, string booleans). Throws with a user-facing message when the entry is unusable.
 */
export function parseTVConfig(raw: Record<string, unknown>): TVConfig {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) {
    throw new Error('A TV is missing its "name".');
  }

  const ip = typeof raw.ip === 'string' ? raw.ip.trim() : '';
  if (!IPV4_PATTERN.test(ip)) {
    throw new Error(`[${name}] "ip" is missing or is not a valid IPv4 address.`);
  }

  const rawMac = raw.mac ?? raw.macAddress;
  const mac = typeof rawMac === 'string' && rawMac.trim() ? rawMac.trim() : undefined;
  if (mac && !isValidMac(mac)) {
    throw new Error(`[${name}] "mac" is not a valid MAC address (expected format AA:BB:CC:DD:EE:FF).`);
  }

  if (typeof raw.apiUser !== 'string' || !raw.apiUser || typeof raw.apiPass !== 'string' || !raw.apiPass) {
    throw new Error(`[${name}] API credentials are missing. Pair the TV from the plugin settings first.`);
  }

  const channels = (raw.channels ?? {}) as Record<string, unknown>;

  return {
    name,
    ip,
    mac,
    broadcastIP: typeof raw.broadcastIP === 'string' && raw.broadcastIP ? raw.broadcastIP : '255.255.255.255',
    wakeOnLanRequests: asNumber(raw.wakeOnLanRequests, 1),
    wakeOnLanTimeout: asNumber(raw.wakeOnLanTimeout, 1000),
    apiUser: raw.apiUser,
    apiPass: raw.apiPass,
    apiVersion: asNumber(raw.apiVersion, 6),
    wakeUntilAPIReadyCounter: asNumber(raw.wakeUntilAPIReadyCounter, 100),
    alternativePlayPause: asBoolean(raw.alternativePlayPause ?? raw.alternatingPlayPause),
    dedicatedMuteSwitch: asBoolean(raw.dedicatedMuteSwitch),
    dedicatedVolumeLightbulb: asBoolean(raw.dedicatedVolumeLightbulb),
    ambilight: asBoolean(raw.ambilight),
    ambilightStyles: Array.isArray(raw.ambilightStyles)
      ? asStringArray(raw.ambilightStyles).filter(style => style in AMBILIGHT_STYLES)
      : DEFAULT_AMBILIGHT_STYLES,
    apps: asStringArray(raw.apps),
    channels: {
      includeAll: asBoolean(channels.includeAll),
      useFavorites: asBoolean(channels.useFavorites),
      favoriteListId: String(channels.favoriteListId ?? '1'),
      channels: asStringArray(channels.channels),
    },
  };
}
