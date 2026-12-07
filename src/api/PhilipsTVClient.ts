import { createHmac, randomBytes } from 'node:crypto';
import { Agent, request } from 'node:https';

import { buildDigestAuthorization, type DigestChallenge, parseDigestChallenge } from './digestAuth.js';
import { sendWakeOnLan } from './wakeOnLan.js';

// Shared secret used by the official Philips TV Remote app to sign pairing grants.
// https://github.com/eslavnov/pylips/wiki/Pairing-process-(API-v6)
const PAIRING_SECRET = Buffer.from(
  'JCqdN5AcnAHgJYseUn7ER5k3qgtemfUvMRghQpTfTZq7Cvv8EPQPqfz6dDxPQPSu4gKFPWkJGw32zyASgJkHwCjU',
  'base64',
);

function findSettingsNode(node: unknown, context: string): Record<string, unknown> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSettingsNode(child, context);
      if (found) {
        return found;
      }
    }
  } else if (node && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    if (record.context === context && typeof record.node_id === 'number') {
      return record;
    }
    for (const value of Object.values(record)) {
      const found = findSettingsNode(value, context);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

export interface Credentials {
  user: string;
  pass: string;
}

export interface PhilipsTVClientOptions {
  apiVersion?: number;
  mac?: string;
  broadcastAddress?: string;
  wakeOnLanRequests?: number;
  wakeOnLanTimeout?: number;
  requestTimeout?: number;
}

export interface PowerState {
  powerstate: 'On' | 'Standby' | 'StandbyKeep' | string;
}

export interface Application {
  label: string;
  intent: {
    component: { packageName: string; className: string };
    action?: string;
  };
  id?: string;
  order?: number;
  type?: string;
}

export interface CurrentActivity {
  component: { packageName: string; className: string };
}

export interface Channel {
  ccid: number | string;
  preset?: string;
  name: string;
  [key: string]: unknown;
}

export interface ChannelListRef {
  id: string;
  version?: string | number;
}

export interface CurrentChannel {
  channel?: Channel;
  channelList?: ChannelListRef;
}

export interface Volume {
  muted: boolean;
  current: number;
  min: number;
  max: number;
}

export class PhilipsTVError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
    this.name = 'PhilipsTVError';
  }
}

/**
 * Minimal client for the Philips Android TV JointSPACE API (v6) over HTTPS with digest authentication.
 */
export class PhilipsTVClient {
  private readonly agent = new Agent({ keepAlive: true, maxSockets: 2, rejectUnauthorized: false });
  private readonly options: Required<Omit<PhilipsTVClientOptions, 'mac'>> & { mac?: string };
  private challenge?: DigestChallenge;
  private nonceCount = 0;
  private volumeRange = { min: 0, max: 60 };
  private ambilightBrightness?: Promise<{ id: number; min: number; max: number } | undefined>;

  constructor(
    private readonly host: string,
    private credentials?: Credentials,
    options: PhilipsTVClientOptions = {},
  ) {
    this.options = {
      apiVersion: options.apiVersion ?? 6,
      mac: options.mac,
      broadcastAddress: options.broadcastAddress ?? '255.255.255.255',
      wakeOnLanRequests: options.wakeOnLanRequests ?? 1,
      wakeOnLanTimeout: options.wakeOnLanTimeout ?? 1000,
      requestTimeout: options.requestTimeout ?? 5000,
    };
  }

  destroy() {
    this.agent.destroy();
  }

  // ---- Pairing ----

  /**
   * Starts pairing. The TV shows a PIN on screen which must be passed to {@link grantPair}.
   */
  async requestPair(): Promise<{ timestamp: number; credentials: Credentials }> {
    const deviceId = randomBytes(12).toString('base64url').slice(0, 16);
    const response = await this.request<{ error_id: string; auth_key: string; timestamp: number }>('POST', 'pair/request', {
      application_id: 'app.id',
      device_id: deviceId,
      scope: ['read', 'write', 'control'],
      device: this.deviceDescription(deviceId),
    }, false);

    if (response.error_id !== 'SUCCESS') {
      throw new PhilipsTVError(`Pairing request rejected: ${response.error_id}`);
    }

    this.credentials = { user: deviceId, pass: response.auth_key };
    return { timestamp: response.timestamp, credentials: this.credentials };
  }

  async grantPair(timestamp: number, pin: string): Promise<Credentials> {
    if (!this.credentials) {
      throw new PhilipsTVError('requestPair() must be called before grantPair()');
    }

    const signature = createHmac('sha1', PAIRING_SECRET).update(`${timestamp}${pin}`).digest('hex');
    const response = await this.request<{ error_id?: string } | undefined>('POST', 'pair/grant', {
      auth: { auth_AppId: '1', pin, auth_timestamp: timestamp, auth_signature: signature },
      device: { ...this.deviceDescription(this.credentials.user), auth_key: this.credentials.pass },
    });

    if (response?.error_id && response.error_id !== 'SUCCESS') {
      throw new PhilipsTVError(`Pairing failed: ${response.error_id}`);
    }

    return this.credentials;
  }

  private deviceDescription(id: string) {
    return {
      device_name: 'homebridge',
      device_os: 'Android',
      app_name: 'Homebridge',
      type: 'native',
      app_id: 'app.id',
      id,
    };
  }

  // ---- System / power ----

  getSystem(): Promise<Record<string, unknown>> {
    return this.request('GET', 'system', undefined, false);
  }

  getPowerState(): Promise<PowerState> {
    return this.request('GET', 'powerstate');
  }

  async setPowerState(on: boolean): Promise<void> {
    await this.request('POST', 'powerstate', { powerstate: on ? 'On' : 'Standby' });
  }

  async wakeOnLan(): Promise<void> {
    if (!this.options.mac) {
      return;
    }
    for (let i = 0; i < this.options.wakeOnLanRequests; i++) {
      await sendWakeOnLan(this.options.mac, this.options.broadcastAddress);
    }
    await new Promise(resolve => setTimeout(resolve, this.options.wakeOnLanTimeout));
  }

  /**
   * Repeatedly tries `action`, sending Wake-on-LAN between attempts, until it succeeds or `attempts` is exhausted.
   * A negative `attempts` retries forever.
   */
  async withWake<T>(action: () => Promise<T>, attempts: number): Promise<T> {
    let lastError: unknown;
    for (let i = 0; attempts < 0 || i < attempts; i++) {
      try {
        return await action();
      } catch (error) {
        lastError = error;
        await this.wakeOnLan();
        if (!this.options.mac) {
          await new Promise(resolve => setTimeout(resolve, this.options.wakeOnLanTimeout));
        }
      }
    }
    throw lastError;
  }

  async turnOn(attempts: number): Promise<void> {
    await this.withWake(() => this.setPowerState(true), attempts);
  }

  // ---- Audio ----

  async getVolume(): Promise<Volume> {
    const volume = await this.request<Volume>('GET', 'audio/volume');
    this.volumeRange = { min: volume.min, max: volume.max };
    return volume;
  }

  toPercentage(volume: Volume): number {
    const range = volume.max - volume.min;
    return range > 0 ? Math.round(((volume.current - volume.min) * 100) / range) : 0;
  }

  async setVolumePercentage(percentage: number): Promise<void> {
    const { min, max } = this.volumeRange;
    const current = Math.round(min + ((max - min) * Math.min(100, Math.max(0, percentage))) / 100);
    await this.request('POST', 'audio/volume', { muted: false, current });
  }

  // ---- Input ----

  async sendKey(key: string): Promise<void> {
    await this.request('POST', 'input/key', { key });
  }

  // ---- Applications & channels ----

  async getApplications(): Promise<Application[]> {
    const response = await this.request<{ applications?: Application[] }>('GET', 'applications');
    return response.applications ?? [];
  }

  getCurrentActivity(): Promise<CurrentActivity> {
    return this.request('GET', 'activities/current');
  }

  async launchApplication(application: Application): Promise<void> {
    await this.request('POST', 'activities/launch', application);
  }

  async getChannels(): Promise<Channel[]> {
    const response = await this.request<{ Channel?: Channel[] }>('GET', 'channeldb/tv/channelLists/all');
    return response.Channel ?? [];
  }

  async getFavoriteChannelIds(favoriteListId: string | number): Promise<Set<string>> {
    const response = await this.request<{ channels?: { ccid: number | string }[] }>(
      'GET', `channeldb/tv/favoriteLists/${encodeURIComponent(String(favoriteListId))}`);
    return new Set((response.channels ?? []).map(channel => String(channel.ccid)));
  }

  /**
   * The user-editable favourites lists ("Favourites 1" etc.) with the number of channels in each.
   */
  async getFavoriteLists(): Promise<{ id: string; name: string; count: number }[]> {
    const db = await this.request<{ favoriteLists?: { id: string; name?: string; modifiable?: boolean }[] }>('GET', 'channeldb/tv');
    const lists = (db.favoriteLists ?? []).filter(list => list.modifiable !== false);
    return Promise.all(lists.map(async list => ({
      id: list.id,
      name: list.name ?? `Favourites ${list.id}`,
      count: (await this.getFavoriteChannelIds(list.id)).size,
    })));
  }

  getCurrentChannel(): Promise<CurrentChannel> {
    return this.request('GET', 'activities/tv');
  }

  async launchChannel(channel: Channel): Promise<void> {
    const { channelList } = await this.getCurrentChannel();
    await this.request('POST', 'activities/tv', { channel, channelList: channelList ?? { id: 'allter' } });
  }

  // ---- Ambilight ----

  async getAmbilightPower(): Promise<boolean> {
    const response = await this.request<{ power: string }>('GET', 'ambilight/power');
    return response.power === 'On';
  }

  async setAmbilightPower(on: boolean): Promise<void> {
    await this.request('POST', 'ambilight/power', { power: on ? 'On' : 'Off' });
  }

  /**
   * The current Ambilight style as `<styleName>:<menuSetting>` (e.g. `FOLLOW_VIDEO:NATURAL`), plus the colour
   * when Ambilight shows a fixed colour (hue 0-360, saturation 0-100).
   */
  async getAmbilightState(): Promise<{ style: string; color?: { hue: number; saturation: number } }> {
    const response = await this.request<{
      styleName: string;
      menuSetting?: string;
      colorSettings?: { color: { hue: number; saturation: number }; algorithm?: string };
    }>('GET', 'ambilight/currentconfiguration');

    const style = `${response.styleName}:${response.menuSetting ?? ''}`;
    if (response.colorSettings?.algorithm === 'MANUAL_HUE') {
      const { hue, saturation } = response.colorSettings.color;
      return { style, color: { hue: Math.round((hue * 360) / 255), saturation: Math.round((saturation * 100) / 255) } };
    }
    return { style };
  }

  async getAmbilightStyle(): Promise<string> {
    return (await this.getAmbilightState()).style;
  }

  /**
   * Shows a fixed colour (hue 0-360, saturation 0-100). Brightness is controlled separately by the Ambilight brightness setting.
   */
  async setAmbilightColor(hue: number, saturation: number): Promise<void> {
    await this.request('POST', 'ambilight/currentconfiguration', {
      styleName: 'FOLLOW_COLOR',
      isExpert: true,
      algorithm: 'MANUAL_HUE',
      colorSettings: {
        color: { hue: Math.round((hue * 255) / 360), saturation: Math.round((saturation * 255) / 100), brightness: 255 },
        colorDelta: { hue: 0, saturation: 0, brightness: 0 },
        speed: 255,
      },
    });
  }

  async setAmbilightStyle(style: string): Promise<void> {
    const [styleName, menuSetting] = style.split(':');
    await this.request('POST', 'ambilight/currentconfiguration', { styleName, isExpert: false, menuSetting });
    // Unsupported styles are accepted with HTTP 200 but silently ignored, so check what the TV actually applied.
    if (await this.getAmbilightStyle() !== style) {
      throw new PhilipsTVError(`Ambilight style ${style} is not supported by this TV`);
    }
  }

  /**
   * Ambilight brightness as a percentage, or undefined when the TV has no brightness setting.
   */
  async getAmbilightBrightness(): Promise<number | undefined> {
    const node = await this.ambilightBrightnessNode();
    if (!node) {
      return undefined;
    }
    const response = await this.request<{ values: { value: { data: { value: number } } }[] }>(
      'POST', 'menuitems/settings/current', { nodes: [{ nodeid: node.id }] });
    const value = response.values[0]?.value.data.value ?? 0;
    return Math.round(((value - node.min) * 100) / (node.max - node.min));
  }

  async setAmbilightBrightness(percentage: number): Promise<void> {
    const node = await this.ambilightBrightnessNode();
    if (!node) {
      return;
    }
    const value = Math.round(node.min + ((node.max - node.min) * Math.min(100, Math.max(0, percentage))) / 100);
    await this.request('POST', 'menuitems/settings/update', {
      values: [{ value: { Nodeid: node.id, Controllable: true, Available: true, data: { value } } }],
    });
  }

  // The settings node ID varies between models, so look it up by its context name in the settings structure.
  private ambilightBrightnessNode() {
    this.ambilightBrightness ??= this.request<unknown>('GET', 'menuitems/settings/structure').then(structure => {
      const node = findSettingsNode(structure, 'ambilight_brightness');
      const slider = (node?.data as { slider_data?: { min: number; max: number } } | undefined)?.slider_data;
      return node && slider && slider.max > slider.min ? { id: node.node_id as number, min: slider.min, max: slider.max } : undefined;
    }).catch(error => {
      this.ambilightBrightness = undefined;
      throw error;
    });
    return this.ambilightBrightness;
  }

  // ---- Transport ----

  private async request<T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown, authenticate = true): Promise<T> {
    const uri = `/${this.options.apiVersion}/${path}`;
    const payload = body === undefined ? undefined : JSON.stringify(body);

    let response = await this.send(method, uri, payload, authenticate ? this.authorization(method, uri) : undefined);

    // Nonce missing or stale: pick up the new challenge and retry once.
    if (response.statusCode === 401 && authenticate && this.credentials) {
      this.challenge = parseDigestChallenge(response.headers['www-authenticate']);
      this.nonceCount = 0;
      if (this.challenge) {
        response = await this.send(method, uri, payload, this.authorization(method, uri));
      }
    }

    if (response.statusCode !== 200) {
      throw new PhilipsTVError(`${method} ${uri} failed with HTTP ${response.statusCode}`, response.statusCode);
    }

    if (!response.body) {
      return undefined as T;
    }
    try {
      return JSON.parse(response.body) as T;
    } catch {
      throw new PhilipsTVError(`${method} ${uri} returned invalid JSON`);
    }
  }

  private authorization(method: string, uri: string): string | undefined {
    if (!this.credentials || !this.challenge) {
      return undefined;
    }
    return buildDigestAuthorization(this.challenge, this.credentials.user, this.credentials.pass, method, uri, ++this.nonceCount);
  }

  private send(method: string, uri: string, body: string | undefined, authorization: string | undefined) {
    return new Promise<{ statusCode: number; headers: Record<string, string | undefined>; body: string }>((resolve, reject) => {
      const req = request({
        host: this.host,
        port: 1926,
        method,
        path: uri,
        agent: this.agent,
        timeout: this.options.requestTimeout,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
          ...(authorization && { Authorization: authorization }),
        },
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({
          statusCode: res.statusCode ?? 0,
          headers: { 'www-authenticate': res.headers['www-authenticate'] },
          body: Buffer.concat(chunks).toString('utf8'),
        }));
        res.on('error', reject);
      });

      req.on('timeout', () => req.destroy(new PhilipsTVError(`${method} ${uri} timed out`)));
      req.on('error', reject);
      req.end(body);
    });
  }
}
