/**
 * This is the name of the platform that users will use to register the plugin in the Homebridge config.json
 */
export const PLATFORM_NAME = 'PhilipsAndroidTV';

/**
 * This must match the name of your plugin as defined the package.json `name` property
 */
export const PLUGIN_NAME = 'homebridge-philips-android-tv';

/**
 * HomeKit allows at most 100 services per accessory. The Television accessory also carries
 * AccessoryInformation, Television, TelevisionSpeaker and the protocol information service.
 */
export const MAX_INPUT_SOURCES = 90;

export const POLL_INTERVAL_MS = 5000;
