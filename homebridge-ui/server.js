import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';

import { PhilipsTVClient, PhilipsTVError } from '../dist/api/PhilipsTVClient.js';

// Status checks run while the settings page is open, so keep them short.
const QUICK_TIMEOUT = 3000;

class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();

    this.onRequest('/startpair', this.requestPair.bind(this));
    this.onRequest('/authgrant', this.grantPair.bind(this));
    this.onRequest('/status', this.status.bind(this));
    this.onRequest('/tvinfo', this.tvInfo.bind(this));
    this.onRequest('/mac', this.lookupMac.bind(this));

    this.ready();
  }

  async requestPair({ ip }) {
    this.pairingClient?.destroy();
    this.pairingClient = new PhilipsTVClient(ip);
    try {
      const { timestamp } = await this.pairingClient.requestPair();
      return { timestamp };
    } catch (error) {
      throw new RequestError(`Could not reach the TV at ${ip}: ${error.message}`, { status: 500 });
    }
  }

  async grantPair({ timestamp, pin }) {
    if (!this.pairingClient) {
      throw new RequestError('Start pairing first.', { status: 400 });
    }
    try {
      const { user, pass } = await this.pairingClient.grantPair(timestamp, pin);
      return { apiUser: user, apiPass: pass };
    } catch (error) {
      const message = error instanceof PhilipsTVError && error.statusCode === 401 ? 'Wrong PIN, or the PIN expired.' : error.message;
      throw new RequestError(message, { status: 500 });
    } finally {
      this.pairingClient.destroy();
      this.pairingClient = undefined;
    }
  }

  /**
   * Reports whether the TV is reachable and whether its credentials still work.
   */
  async status({ ip, apiUser, apiPass, apiVersion }) {
    return this.withClient({ ip, apiUser, apiPass, apiVersion, requestTimeout: QUICK_TIMEOUT }, async client => {
      let model;
      try {
        const system = await client.getSystem();
        model = typeof system.name === 'string' ? system.name : undefined;
      } catch {
        return { state: 'offline' };
      }
      if (!apiUser || !apiPass) {
        return { state: 'unpaired', model };
      }
      try {
        const { powerstate } = await client.getPowerState();
        return { state: powerstate === 'On' ? 'on' : 'standby', model };
      } catch (error) {
        return { state: error instanceof PhilipsTVError && error.statusCode === 401 ? 'unauthorized' : 'offline', model };
      }
    });
  }

  /**
   * Lists what the TV offers as inputs, for the apps & channels picker.
   */
  async tvInfo({ ip, apiUser, apiPass, apiVersion }) {
    return this.withClient({ ip, apiUser, apiPass, apiVersion }, async client => {
      try {
        const [applications, channels, favoriteLists] = await Promise.all([
          client.getApplications(),
          client.getChannels(),
          client.getFavoriteLists().catch(() => []),
        ]);
        return {
          apps: [...new Set(applications.map(app => app.label))].sort((a, b) => a.localeCompare(b)),
          channels: channels.map(channel => ({ name: channel.name, preset: channel.preset })),
          favoriteLists,
        };
      } catch (error) {
        throw new RequestError(`Could not read apps and channels from the TV: ${error.message}`, { status: 500 });
      }
    });
  }

  /**
   * Finds the TV's MAC address in the Homebridge host's ARP table (the TV must have been contacted recently).
   */
  async lookupMac({ ip }) {
    // Contact the TV first so it is in the ARP table.
    await this.withClient({ ip, requestTimeout: QUICK_TIMEOUT }, client => client.getSystem().catch(() => undefined));
    return { mac: await macFromArpTable(ip) };
  }

  async withClient({ ip, apiUser, apiPass, apiVersion, requestTimeout }, action) {
    const credentials = apiUser && apiPass ? { user: apiUser, pass: apiPass } : undefined;
    const client = new PhilipsTVClient(ip, credentials, { apiVersion: apiVersion || 6, requestTimeout });
    try {
      return await action(client);
    } finally {
      client.destroy();
    }
  }
}

async function macFromArpTable(ip) {
  const normalize = mac => mac.split(/[:-]/).map(part => part.padStart(2, '0')).join(':').toUpperCase();

  // Linux (most Homebridge installs, including Docker with host networking)
  try {
    const table = await readFile('/proc/net/arp', 'utf8');
    const row = table.split('\n').find(line => line.split(/\s+/)[0] === ip);
    const mac = row?.split(/\s+/)[3];
    if (mac && mac !== '00:00:00:00:00:00') {
      return normalize(mac);
    }
  } catch {
    // Not Linux; fall through to the arp command.
  }

  // macOS and others
  const output = await new Promise(resolve => execFile('arp', ['-n', ip], (error, stdout) => resolve(error ? '' : stdout)));
  const match = output.match(/(([0-9a-f]{1,2}[:-]){5}[0-9a-f]{1,2})/i);
  return match ? normalize(match[1]) : undefined;
}

(() => new UiServer())();
