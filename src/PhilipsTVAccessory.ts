import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';

import { AMBILIGHT_STYLES } from './ambilight.js';
import { type Application, type Channel, PhilipsTVClient } from './api/PhilipsTVClient.js';
import type { TVConfig } from './config.js';
import { toHomeKitName } from './homekitName.js';
import type { PhilipsAndroidTVPlatform } from './PhilipsTVPlatform.js';
import { MAX_INPUT_SOURCES, PLUGIN_NAME, POLL_INTERVAL_MS } from './settings.js';

// Package names reported by /activities/current while the TV tuner is in the foreground.
const TUNER_PACKAGES = new Set(['NA', 'org.droidtv.zapster', 'org.droidtv.playtv']);

type Input =
  | { identifier: number; name: string; kind: 'app'; application: Application }
  | { identifier: number; name: string; kind: 'channel'; channel: Channel };

export class PhilipsTVAccessory {
  readonly client: PhilipsTVClient;
  private readonly log: PhilipsAndroidTVPlatform['log'];
  private readonly hap: PhilipsAndroidTVPlatform['api']['hap'];
  // The name shown in HomeKit. The raw config name is still used for the accessory UUID so existing pairings survive.
  private readonly displayName: string;

  private tvService?: Service;
  private speakerService?: Service;
  private muteSwitch?: Service;
  private volumeLightbulb?: Service;
  private ambilightLight?: Service;
  private ambilightSwitches = new Map<string, Service>();
  private inputs: Input[] = [];
  private pollTimer?: NodeJS.Timeout;
  private refreshTimer?: NodeJS.Timeout;
  private polling = false;
  // While the TV is switching power, polls may still report the old state; ignore them until this time.
  private powerTransitionUntil = 0;

  private reachable = true;
  private active = false;
  private volume = 0;
  // Tracked locally: the Mute key toggles whatever output is active, and the API's `muted` flag only covers the TV speakers.
  private muted = false;
  private activeIdentifier = 0;
  private ambilightOn = false;
  private ambilightBrightness = 100;
  private ambilightStyle = '';
  private ambilightHue = 0;
  private ambilightSaturation = 0;
  private ambilightColorTimer?: NodeJS.Timeout;
  private lastPlayPause: 'Play' | 'Pause' = 'Play';

  constructor(
    private readonly platform: PhilipsAndroidTVPlatform,
    private readonly config: TVConfig,
  ) {
    this.log = platform.log;
    this.hap = platform.api.hap;
    this.displayName = toHomeKitName(config.name, 'TV');
    this.client = new PhilipsTVClient(config.ip, { user: config.apiUser, pass: config.apiPass }, {
      apiVersion: config.apiVersion,
      mac: config.mac,
      broadcastAddress: config.broadcastIP,
      wakeOnLanRequests: config.wakeOnLanRequests,
      wakeOnLanTimeout: config.wakeOnLanTimeout,
    });
  }

  /**
   * Reads apps and channels from the TV, builds the Television accessory and publishes it as an external accessory.
   * Television accessories must be published externally (one per bridge-less HAP server) to show up correctly in the Home app.
   */
  async publish(): Promise<void> {
    const { Categories, uuid } = this.hap;
    const accessory = new this.platform.api.platformAccessory(this.displayName, uuid.generate(this.config.name), Categories.TELEVISION);

    let model = 'Android TV';
    try {
      this.logInfo('Connecting to TV');
      await this.client.withWake(() => this.client.getPowerState(), this.config.wakeUntilAPIReadyCounter);
      const system = await this.client.getSystem();
      if (typeof system.name === 'string') {
        model = system.name;
      }
      this.inputs = await this.loadInputs();
    } catch (error) {
      this.logError('Could not read apps and channels from TV; publishing without input sources', error);
    }

    accessory.getService(this.hap.Service.AccessoryInformation)!
      .setCharacteristic(this.hap.Characteristic.Manufacturer, 'Philips')
      .setCharacteristic(this.hap.Characteristic.Model, model)
      .setCharacteristic(this.hap.Characteristic.SerialNumber, this.config.mac ?? this.config.ip);

    this.setupTelevision(accessory);
    this.setupSpeaker(accessory);
    for (const input of this.inputs) {
      this.setupInputSource(accessory, input);
    }

    this.platform.api.publishExternalAccessories(PLUGIN_NAME, [accessory]);
    this.logInfo(`Published with ${this.inputs.length} input source(s)`);

    await this.poll();
    this.pollTimer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
  }

  shutdown() {
    clearInterval(this.pollTimer);
    clearTimeout(this.refreshTimer);
    clearTimeout(this.ambilightColorTimer);
    this.client.destroy();
  }

  private async loadInputs(): Promise<Input[]> {
    const inputs: Input[] = [];
    let identifier = 1;

    if (this.config.apps.length > 0) {
      const applications = await this.client.getApplications();
      for (const label of this.config.apps) {
        const application = applications.find(app => app.label === label);
        if (application) {
          inputs.push({ identifier: identifier++, name: toHomeKitName(label), kind: 'app', application });
        } else {
          this.logWarn(`Application "${label}" not found on TV. Available: ${applications.map(app => app.label).join(', ')}`);
        }
      }
    }

    const { includeAll, useFavorites, favoriteListId, channels: channelNames } = this.config.channels;
    if (includeAll || useFavorites || channelNames.length > 0) {
      const channels = await this.client.getChannels();
      let selected: Channel[];
      if (includeAll) {
        selected = channels;
      } else if (useFavorites) {
        const favorites = await this.client.getFavoriteChannelIds(favoriteListId);
        selected = channels.filter(channel => favorites.has(String(channel.ccid)));
        if (selected.length === 0) {
          this.logWarn(`Favorites list "${favoriteListId}" is empty`);
        }
      } else {
        selected = channelNames
          .map(name => channels.find(channel => channel.name === name) ?? (this.logWarn(`Channel "${name}" not found on TV`), undefined))
          .filter(channel => channel !== undefined);
      }

      for (const channel of selected) {
        inputs.push({ identifier: identifier++, name: toHomeKitName(channel.name), kind: 'channel', channel });
      }
    }

    if (inputs.length > MAX_INPUT_SOURCES) {
      this.logWarn(`${inputs.length} input sources configured but HomeKit supports at most ${MAX_INPUT_SOURCES}; `
        + 'the rest are ignored. Use favorites or an explicit channel list instead of "includeAll".');
      return inputs.slice(0, MAX_INPUT_SOURCES);
    }
    return inputs;
  }

  private setupTelevision(accessory: PlatformAccessory) {
    const { Characteristic, Service } = this.hap;
    const service = accessory.addService(Service.Television, this.displayName);
    this.tvService = service;

    service.setCharacteristic(Characteristic.ConfiguredName, this.displayName);
    service.setCharacteristic(Characteristic.SleepDiscoveryMode, Characteristic.SleepDiscoveryMode.ALWAYS_DISCOVERABLE);

    service.getCharacteristic(Characteristic.Active)
      .onGet(() => (this.active ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE))
      .onSet(this.setActive.bind(this));

    service.getCharacteristic(Characteristic.ActiveIdentifier)
      .onGet(() => this.activeIdentifier)
      .onSet(this.setActiveIdentifier.bind(this));

    service.getCharacteristic(Characteristic.RemoteKey)
      .onSet(this.sendRemoteKey.bind(this));

    // Shows "View TV Settings" on the TV's page in the Home app; the Adjust key opens the TV's settings menu.
    service.getCharacteristic(Characteristic.PowerModeSelection)
      .onSet(() => this.run('open TV settings', () => this.client.sendKey('Adjust')));
  }

  private setupSpeaker(accessory: PlatformAccessory) {
    const { Characteristic, Service } = this.hap;
    const service = accessory.addService(Service.TelevisionSpeaker, `${this.displayName} Speaker`, 'speaker');
    this.speakerService = service;

    service
      .setCharacteristic(Characteristic.Active, Characteristic.Active.ACTIVE)
      .setCharacteristic(Characteristic.VolumeControlType, Characteristic.VolumeControlType.ABSOLUTE);

    service.getCharacteristic(Characteristic.Mute)
      .onGet(() => this.muted)
      .onSet(this.setMute.bind(this));

    service.getCharacteristic(Characteristic.Volume)
      .onGet(() => this.volume)
      .onSet(this.setVolume.bind(this));

    service.getCharacteristic(Characteristic.VolumeSelector)
      .onSet(async value => {
        // Keys follow the TV's active audio output (speakers, headphone jack, ...), like the physical remote does.
        await this.run('change volume', () =>
          this.client.sendKey(value === Characteristic.VolumeSelector.INCREMENT ? 'VolumeUp' : 'VolumeDown'));
        // Volume keys also unmute the TV.
        this.updateMuted(false);
      });

    this.tvService!.addLinkedService(service);
  }

  private setupInputSource(accessory: PlatformAccessory, input: Input) {
    const { Characteristic, Service } = this.hap;
    const service = accessory.addService(Service.InputSource, input.name, `input-${input.identifier}`);

    service
      .setCharacteristic(Characteristic.Identifier, input.identifier)
      .setCharacteristic(Characteristic.ConfiguredName, input.name)
      .setCharacteristic(Characteristic.IsConfigured, Characteristic.IsConfigured.CONFIGURED)
      .setCharacteristic(Characteristic.InputSourceType,
        input.kind === 'app' ? Characteristic.InputSourceType.APPLICATION : Characteristic.InputSourceType.TUNER)
      .setCharacteristic(Characteristic.CurrentVisibilityState, Characteristic.CurrentVisibilityState.SHOWN);

    this.tvService!.addLinkedService(service);
  }

  /**
   * Binds an optional Switch service (from a separate bridged accessory) to the TV's mute state.
   */
  bindMuteSwitch(service: Service) {
    this.muteSwitch = service;
    service.getCharacteristic(this.hap.Characteristic.On)
      .onGet(() => this.muted)
      .onSet(this.setMute.bind(this));
  }

  /**
   * Binds an optional Lightbulb service (from a separate bridged accessory) to the TV volume; On mirrors "not muted".
   */
  bindVolumeLightbulb(service: Service) {
    this.volumeLightbulb = service;
    service.getCharacteristic(this.hap.Characteristic.On)
      .onGet(() => !this.muted)
      .onSet(value => this.setMute(!value));
    service.getCharacteristic(this.hap.Characteristic.Brightness)
      .onGet(() => this.volume)
      .onSet(this.setVolume.bind(this));
  }

  /**
   * Binds an optional Lightbulb service (from a separate bridged accessory) to the TV's Ambilight,
   * plus one Switch per selectable style. The switches behave like radio buttons.
   */
  bindAmbilight(service: Service, styleSwitches: Map<string, Service>) {
    this.ambilightLight = service;
    this.ambilightSwitches = styleSwitches;
    for (const [style, styleSwitch] of styleSwitches) {
      styleSwitch.getCharacteristic(this.hap.Characteristic.On)
        .onGet(() => this.ambilightOn && this.ambilightStyle === style)
        .onSet(value => this.setAmbilightStyle(style, value as boolean));
    }
    service.getCharacteristic(this.hap.Characteristic.On)
      .onGet(() => this.ambilightOn)
      .onSet(async value => {
        this.ambilightOn = value as boolean;
        await this.run(this.ambilightOn ? 'turn on Ambilight' : 'turn off Ambilight', () => this.client.setAmbilightPower(this.ambilightOn));
      });
    service.getCharacteristic(this.hap.Characteristic.Brightness)
      .onGet(() => this.ambilightBrightness)
      .onSet(async value => {
        this.ambilightBrightness = value as number;
        await this.run('set Ambilight brightness', () => this.client.setAmbilightBrightness(this.ambilightBrightness));
      });
    service.getCharacteristic(this.hap.Characteristic.Hue)
      .onGet(() => this.ambilightHue)
      .onSet(value => {
        this.ambilightHue = value as number;
        this.scheduleAmbilightColor();
      });
    service.getCharacteristic(this.hap.Characteristic.Saturation)
      .onGet(() => this.ambilightSaturation)
      .onSet(value => {
        this.ambilightSaturation = value as number;
        this.scheduleAmbilightColor();
      });
  }

  /**
   * The Home app writes Hue and Saturation separately when a colour is picked; apply them to the TV as one change.
   */
  private scheduleAmbilightColor() {
    clearTimeout(this.ambilightColorTimer);
    this.ambilightColorTimer = setTimeout(() => {
      this.run('set Ambilight colour', async () => {
        await this.client.setAmbilightColor(this.ambilightHue, this.ambilightSaturation);
        if (!await this.client.getAmbilightPower()) {
          await this.client.setAmbilightPower(true);
        }
        // A fixed colour is not one of the selectable styles, so all style switches turn off.
        this.updateAmbilight(true, undefined, (await this.client.getAmbilightState()).style);
      }).catch(() => undefined);
    }, 100);
  }

  // ---- HomeKit handlers ----

  private async setAmbilightStyle(style: string, on: boolean) {
    if (on) {
      await this.run(`set Ambilight to ${AMBILIGHT_STYLES[style]}`, async () => {
        await this.client.setAmbilightStyle(style);
        if (!await this.client.getAmbilightPower()) {
          await this.client.setAmbilightPower(true);
        }
      });
      this.updateAmbilight(true, undefined, style);
    } else if (this.ambilightOn && this.ambilightStyle === style) {
      await this.run('turn off Ambilight', () => this.client.setAmbilightPower(false));
      this.updateAmbilight(false);
    }
  }

  private async setActive(value: CharacteristicValue) {
    const on = value === this.hap.Characteristic.Active.ACTIVE;
    if (on === this.active) {
      return;
    }
    this.logInfo(on ? 'Turning on' : 'Turning off');
    this.active = on;
    this.powerTransitionUntil = Date.now() + 15_000;
    // Waking the TV can take a long time; don't hold the HomeKit request open while it happens.
    this.run(on ? 'turn on' : 'turn off', () => (on ? this.client.turnOn(this.config.wakeUntilAPIReadyCounter) : this.client.setPowerState(false)))
      .then(() => this.refreshSoon(), () => undefined);
  }

  private async setActiveIdentifier(value: CharacteristicValue) {
    const input = this.inputs.find(candidate => candidate.identifier === value);
    if (!input) {
      return;
    }
    this.logInfo(`Switching to ${input.kind} "${input.name}"`);
    this.activeIdentifier = input.identifier;
    await this.run(`switch to "${input.name}"`, () =>
      input.kind === 'app' ? this.client.launchApplication(input.application) : this.client.launchChannel(input.channel));
    this.refreshSoon();
  }

  private async setVolume(value: CharacteristicValue) {
    this.volume = value as number;
    await this.run('set volume', () => this.client.setVolumePercentage(this.volume));
  }

  private async setMute(value: CharacteristicValue) {
    const muted = value as boolean;
    if (muted === this.muted) {
      return;
    }
    await this.run(muted ? 'mute' : 'unmute', () => this.client.sendKey('Mute'));
    this.updateMuted(muted);
  }

  private updateMuted(muted: boolean) {
    const { Characteristic } = this.hap;
    this.muted = muted;
    this.speakerService?.updateCharacteristic(Characteristic.Mute, muted);
    this.muteSwitch?.updateCharacteristic(Characteristic.On, muted);
    this.volumeLightbulb?.updateCharacteristic(Characteristic.On, !muted);
  }

  private async sendRemoteKey(value: CharacteristicValue) {
    const { RemoteKey } = this.hap.Characteristic;
    // https://github.com/eslavnov/pylips/wiki/Input-key-(POST)
    const keys: Partial<Record<number, string>> = {
      [RemoteKey.REWIND]: 'Rewind',
      [RemoteKey.FAST_FORWARD]: 'FastForward',
      [RemoteKey.NEXT_TRACK]: 'Next',
      [RemoteKey.PREVIOUS_TRACK]: 'Previous',
      [RemoteKey.ARROW_UP]: 'CursorUp',
      [RemoteKey.ARROW_DOWN]: 'CursorDown',
      [RemoteKey.ARROW_LEFT]: 'CursorLeft',
      [RemoteKey.ARROW_RIGHT]: 'CursorRight',
      [RemoteKey.SELECT]: 'Confirm',
      [RemoteKey.BACK]: 'Back',
      [RemoteKey.EXIT]: 'Exit',
      [RemoteKey.PLAY_PAUSE]: 'PlayPause',
      [RemoteKey.INFORMATION]: 'Home',
    };

    let key = keys[value as number];
    if (value === RemoteKey.PLAY_PAUSE && this.config.alternativePlayPause) {
      this.lastPlayPause = this.lastPlayPause === 'Play' ? 'Pause' : 'Play';
      key = this.lastPlayPause;
    }

    if (!key) {
      this.logWarn(`Unsupported remote key ${value}`);
      return;
    }
    await this.run(`send key ${key}`, () => this.client.sendKey(key));
  }

  // ---- State polling ----

  /**
   * Polls shortly after a command so HomeKit reflects the result without waiting for the next regular poll.
   */
  private refreshSoon(delay = 1000) {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.poll(), delay);
  }

  private async poll() {
    if (this.polling) {
      return;
    }
    this.polling = true;
    try {
      await this.pollOnce();
    } finally {
      this.polling = false;
    }
  }

  private async pollOnce() {
    const { Characteristic } = this.hap;
    const inPowerTransition = Date.now() < this.powerTransitionUntil;
    try {
      const { powerstate } = await this.client.getPowerState();
      if (!this.reachable) {
        this.logInfo('TV is reachable again');
        this.reachable = true;
      }

      const active = powerstate === 'On';
      if (active === this.active) {
        this.powerTransitionUntil = 0;
      } else if (!inPowerTransition) {
        this.logInfo(active ? 'TV turned on' : 'TV turned off');
        this.active = active;
      }
      this.tvService?.updateCharacteristic(Characteristic.Active, this.active ? Characteristic.Active.ACTIVE : Characteristic.Active.INACTIVE);
      if (!active) {
        this.updateAmbilight(false);
        return;
      }

      const volume = await this.client.getVolume();
      this.volume = this.client.toPercentage(volume);
      this.speakerService?.updateCharacteristic(Characteristic.Volume, this.volume);
      this.volumeLightbulb?.updateCharacteristic(Characteristic.Brightness, this.volume);

      if (this.ambilightLight) {
        const [on, brightness, state] = await Promise.all([
          this.client.getAmbilightPower(), this.client.getAmbilightBrightness(), this.client.getAmbilightState()]);
        this.updateAmbilight(on, brightness, state.style, state.color);
      }

      const identifier = await this.currentInputIdentifier();
      if (identifier !== undefined && identifier !== this.activeIdentifier) {
        this.activeIdentifier = identifier;
        this.tvService?.updateCharacteristic(Characteristic.ActiveIdentifier, identifier);
      }
    } catch (error) {
      if (this.reachable) {
        this.logInfo('TV is not reachable');
        this.log.debug(`[${this.config.name}] poll failed:`, error);
        this.reachable = false;
      }
      if (this.active && !inPowerTransition) {
        this.active = false;
        this.tvService?.updateCharacteristic(Characteristic.Active, Characteristic.Active.INACTIVE);
      }
      this.updateAmbilight(false);
    }
  }

  private updateAmbilight(on: boolean, brightness?: number, style?: string, color?: { hue: number; saturation: number }) {
    const { Characteristic } = this.hap;
    this.ambilightOn = on;
    this.ambilightLight?.updateCharacteristic(Characteristic.On, on);
    if (brightness !== undefined) {
      this.ambilightBrightness = brightness;
      this.ambilightLight?.updateCharacteristic(Characteristic.Brightness, brightness);
    }
    if (style !== undefined) {
      this.ambilightStyle = style;
    }
    if (color) {
      this.ambilightHue = color.hue;
      this.ambilightSaturation = color.saturation;
      this.ambilightLight?.updateCharacteristic(Characteristic.Hue, color.hue);
      this.ambilightLight?.updateCharacteristic(Characteristic.Saturation, color.saturation);
    }
    for (const [switchStyle, styleSwitch] of this.ambilightSwitches) {
      styleSwitch.updateCharacteristic(Characteristic.On, on && this.ambilightStyle === switchStyle);
    }
  }

  private async currentInputIdentifier(): Promise<number | undefined> {
    if (this.inputs.length === 0) {
      return undefined;
    }

    const { component } = await this.client.getCurrentActivity();
    if (TUNER_PACKAGES.has(component.packageName)) {
      const { channel } = await this.client.getCurrentChannel();
      return this.inputs.find(input => input.kind === 'channel' && channel !== undefined && String(input.channel.ccid) === String(channel.ccid))
        ?.identifier;
    }
    return this.inputs.find(input => input.kind === 'app' && input.application.intent.component.packageName === component.packageName)
      ?.identifier;
  }

  // ---- Helpers ----

  private async run(description: string, action: () => Promise<unknown>) {
    try {
      await action();
    } catch (error) {
      this.logError(`Failed to ${description}`, error);
      throw new this.platform.api.hap.HapStatusError(this.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  }

  private logInfo(message: string) {
    this.log.info(`[${this.config.name}] ${message}`);
  }

  private logWarn(message: string) {
    this.log.warn(`[${this.config.name}] ${message}`);
  }

  private logError(message: string, error: unknown) {
    this.log.error(`[${this.config.name}] ${message}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
