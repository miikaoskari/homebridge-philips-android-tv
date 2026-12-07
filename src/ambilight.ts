/**
 * Ambilight styles that can be exposed as switches, keyed by `<styleName>:<menuSetting>` as used by
 * /ambilight/currentconfiguration. Labels match the names in the TV's own Ambilight menu.
 */
export const AMBILIGHT_STYLES: Record<string, string> = {
  'FOLLOW_VIDEO:STANDARD': 'Standard',
  'FOLLOW_VIDEO:NATURAL': 'Natural',
  'FOLLOW_VIDEO:IMMERSIVE': 'Immersive',
  'FOLLOW_VIDEO:VIVID': 'Vivid',
  'FOLLOW_VIDEO:GAME': 'Game',
  'FOLLOW_VIDEO:COMFORT': 'Comfort',
  'FOLLOW_VIDEO:RELAX': 'Relax',
  'FOLLOW_AUDIO:ENERGY_ADAPTIVE_BRIGHTNESS': 'Lumina',
  'FOLLOW_AUDIO:ENERGY_ADAPTIVE_COLORS': 'Colora',
  'FOLLOW_AUDIO:VU_METER': 'Retro',
  'FOLLOW_AUDIO:KNIGHT_RIDER_CLOCKWISE': 'Knight Rider',
  'FOLLOW_AUDIO:KNIGHT_RIDER_ALTERNATING': 'Scanner',
  'FOLLOW_AUDIO:RANDOM_PIXEL_FLASH': 'Rhythm',
  'FOLLOW_COLOR:HOT_LAVA': 'Hot Lava',
  'FOLLOW_COLOR:DEEP_WATER': 'Deep Water',
  'FOLLOW_COLOR:FRESH_NATURE': 'Fresh Nature',
  'FOLLOW_COLOR:ISF': 'Warm White',
  'FOLLOW_COLOR:PTA_LOUNGE': 'Cool White',
};

export const DEFAULT_AMBILIGHT_STYLES = [
  'FOLLOW_VIDEO:STANDARD',
  'FOLLOW_VIDEO:NATURAL',
  'FOLLOW_AUDIO:ENERGY_ADAPTIVE_COLORS',
  'FOLLOW_COLOR:HOT_LAVA',
  'FOLLOW_COLOR:ISF',
];
