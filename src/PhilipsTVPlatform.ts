import type { API, Categories, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig, Service } from 'homebridge';

import { AMBILIGHT_STYLES } from './ambilight.js';
import { parseTVConfig, type TVConfig } from './config.js';
import { toHomeKitName } from './homekitName.js';
import { PhilipsTVAccessory } from './PhilipsTVAccessory.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';

export class PhilipsAndroidTVPlatform implements DynamicPlatformPlugin {
  // Cached bridged accessories (the optional mute switch and volume lightbulb), keyed by UUID.
  private readonly accessories = new Map<string, PlatformAccessory>();
  private readonly tvs: PhilipsTVAccessory[] = [];

  constructor(
    public readonly log: Logging,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.api.on('didFinishLaunching', () => this.discoverDevices());
    this.api.on('shutdown', () => this.tvs.forEach(tv => tv.shutdown()));
  }

  /**
   * Invoked by Homebridge for each accessory restored from the cache at startup.
   */
  configureAccessory(accessory: PlatformAccessory) {
    this.accessories.set(accessory.UUID, accessory);
  }

  private parseConfigs(): TVConfig[] {
    const entries: unknown[] = Array.isArray(this.config.tvs) ? this.config.tvs : [];
    if (entries.length === 0) {
      this.log.warn('No TVs configured. Pair a TV from the plugin settings in the Homebridge UI.');
    }

    const configs: TVConfig[] = [];
    for (const entry of entries) {
      try {
        configs.push(parseTVConfig((entry ?? {}) as Record<string, unknown>));
      } catch (error) {
        this.log.error(`Skipping TV: ${(error as Error).message}`);
      }
    }
    return configs;
  }

  private discoverDevices() {
    const activeUUIDs = new Set<string>();
    const { Categories, Characteristic, Service, uuid } = this.api.hap;

    for (const config of this.parseConfigs()) {
      const tv = new PhilipsTVAccessory(this, config);
      const name = toHomeKitName(config.name, 'TV');
      this.tvs.push(tv);

      // UUID seeds are kept from earlier releases so existing HomeKit pairings and automations survive.
      if (config.dedicatedMuteSwitch) {
        const accessory = this.ensureAccessory(uuid.generate(`${config.name}.mute.switch`), `${name} Mute`, Categories.SWITCH);
        tv.bindMuteSwitch(accessory.getService(Service.Switch) ?? accessory.addService(Service.Switch, `${name} Mute`));
        activeUUIDs.add(accessory.UUID);
      }

      if (config.dedicatedVolumeLightbulb) {
        const accessory = this.ensureAccessory(uuid.generate(`${config.name}.volume.lighbulb`), `${name} Volume`, Categories.LIGHTBULB);
        tv.bindVolumeLightbulb(accessory.getService(Service.Lightbulb) ?? accessory.addService(Service.Lightbulb, `${name} Volume`));
        activeUUIDs.add(accessory.UUID);
      }

      if (config.ambilight) {
        const accessory = this.ensureAccessory(uuid.generate(`${config.name}.ambilight`), `${name} Ambilight`, Categories.LIGHTBULB);
        const light = accessory.getService(Service.Lightbulb) ?? accessory.addService(Service.Lightbulb, `${name} Ambilight`);

        // One switch per configured style, keyed by subtype; switches for styles no longer configured are removed.
        const switches = new Map<string, Service>();
        for (const service of accessory.services.filter(service => service.UUID === Service.Switch.UUID)) {
          if (service.subtype && config.ambilightStyles.includes(service.subtype)) {
            switches.set(service.subtype, service);
          } else {
            accessory.removeService(service);
          }
        }
        for (const style of config.ambilightStyles) {
          if (!switches.has(style)) {
            const switchName = `Ambilight ${AMBILIGHT_STYLES[style]}`;
            const service = accessory.addService(Service.Switch, switchName, style);
            service.addOptionalCharacteristic(Characteristic.ConfiguredName);
            service.setCharacteristic(Characteristic.ConfiguredName, switchName);
            switches.set(style, service);
          }
        }
        tv.bindAmbilight(light, switches);
        activeUUIDs.add(accessory.UUID);
      }

      tv.publish().catch(error => this.log.error(`[${config.name}] Setup failed:`, error));
    }

    const stale = [...this.accessories.values()].filter(accessory => !activeUUIDs.has(accessory.UUID));
    if (stale.length > 0) {
      this.log.info('Removing accessories no longer in the configuration:', stale.map(accessory => accessory.displayName).join(', '));
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    }
  }

  private ensureAccessory(uuid: string, name: string, category: Categories): PlatformAccessory {
    const cached = this.accessories.get(uuid);
    if (cached) {
      return cached;
    }

    this.log.info('Adding new accessory:', name);
    const accessory = new this.api.platformAccessory(name, uuid, category);
    accessory.getService(this.api.hap.Service.AccessoryInformation)!
      .setCharacteristic(this.api.hap.Characteristic.Manufacturer, 'Philips');
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    this.accessories.set(uuid, accessory);
    return accessory;
  }
}
