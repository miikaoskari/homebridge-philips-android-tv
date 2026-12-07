import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';

import { PhilipsTVClient } from '../dist/api/PhilipsTVClient.js';

class UiServer extends HomebridgePluginUiServer {
  constructor() {
    super();

    this.onRequest('/startpair', this.requestPair.bind(this));
    this.onRequest('/authgrant', this.grantPair.bind(this));

    this.ready();
  }

  async requestPair({ ip }) {
    this.client?.destroy();
    this.client = new PhilipsTVClient(ip);
    try {
      const { timestamp } = await this.client.requestPair();
      return { status: 0, timestamp };
    } catch (error) {
      throw new RequestError(`Could not start pairing with ${ip}: ${error.message}`, { status: 500 });
    }
  }

  async grantPair({ timestamp, pin }) {
    if (!this.client) {
      throw new RequestError('Start pairing first.', { status: 400 });
    }
    try {
      const { user, pass } = await this.client.grantPair(timestamp, pin);
      return { status: 0, login: user, password: pass };
    } catch (error) {
      throw new RequestError(`Pairing failed: ${error.message}`, { status: 500 });
    } finally {
      this.client.destroy();
      this.client = undefined;
    }
  }
}

(() => new UiServer())();
