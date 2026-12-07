/* global homebridge */

const MAX_INPUTS = 90;
const PLATFORM = 'PhilipsAndroidTV';

const validate = {
  mac: /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i,
  ip: /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/,
  pin: /^\d{4}$/,
};

const $ = selector => document.querySelector(selector);

/**
 * Creates an element. Text is always set via textContent, so names coming from the TV or config are never parsed as HTML.
 */
function el(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.filter(child => child !== undefined && child !== null));
  return element;
}

// ---- Config access ----
// Always read the live config right before changing it, so edits made in the settings form below are never overwritten.

async function readConfig() {
  const [config] = await homebridge.getPluginConfig();
  const result = config ?? { platform: PLATFORM };
  result.tvs = Array.isArray(result.tvs) ? result.tvs : [];
  return result;
}

async function writeConfig(config) {
  await homebridge.updatePluginConfig([config]);
  await homebridge.savePluginConfig();
}

/**
 * Identifies a TV across config reloads. The index alone is not enough because TVs can be added or removed in the settings form.
 */
function tvKey(tv) {
  return `${tv.ip ?? ''}|${tv.name ?? ''}`;
}

function findTV(config, key, fallbackIndex) {
  const index = config.tvs.findIndex(tv => tvKey(tv) === key);
  return index >= 0 ? index : (fallbackIndex < config.tvs.length ? fallbackIndex : -1);
}

/**
 * Upgrades settings written by older versions: `macAddress` became `mac`, and some booleans were stored as strings.
 * Also removes blank TV entries (no IP and no credentials) that earlier versions of the settings form could add.
 * Returns the number of blank entries removed, or -1 if nothing changed.
 */
function migrate(config) {
  let changed = false;
  const before = config.tvs.length;
  config.tvs = config.tvs.filter(tv => tv && (tv.ip || tv.apiUser || tv.apiPass));
  const removed = before - config.tvs.length;
  for (const tv of config.tvs) {
    if (tv.macAddress && !tv.mac) {
      tv.mac = tv.macAddress;
      changed = true;
    }
    if ('macAddress' in tv) {
      delete tv.macAddress;
      changed = true;
    }
    for (const [object, key] of [[tv, 'alternativePlayPause'], [tv, 'dedicatedMuteSwitch'], [tv, 'dedicatedVolumeLightbulb'],
      [tv.channels ?? {}, 'includeAll'], [tv.channels ?? {}, 'useFavorites']]) {
      if (typeof object[key] === 'string') {
        object[key] = object[key] === 'true';
        changed = true;
      }
    }
  }
  return changed || removed > 0 ? removed : -1;
}

// ---- Views ----

let schemaFormVisible = false;

function show(view) {
  document.querySelectorAll('.view').forEach(section => (section.hidden = section.id !== view));
  // Only toggle the settings form when its visibility actually changes; re-showing it rebuilds the form.
  const wantForm = view === 'overview';
  if (wantForm !== schemaFormVisible) {
    schemaFormVisible = wantForm;
    if (wantForm) {
      homebridge.showSchemaForm();
    } else {
      homebridge.hideSchemaForm();
    }
  }
  window.scrollTo(0, 0);
}

document.querySelectorAll('.back').forEach(button => button.addEventListener('click', () => showOverview()));

async function withSpinner(action) {
  homebridge.showSpinner();
  try {
    return await action();
  } catch (error) {
    homebridge.toast.error(error.message, 'Philips Android TV');
    return undefined;
  } finally {
    homebridge.hideSpinner();
  }
}

// ---- Overview ----

const STATUS_TEXT = {
  on: 'On',
  standby: 'Standby',
  offline: 'Not reachable',
  unauthorized: 'Pairing expired, re-pair',
  unpaired: 'Not paired',
};

async function showOverview() {
  show('overview');
  const config = await readConfig();
  const list = $('#tvList');
  list.replaceChildren();
  $('#emptyState').hidden = config.tvs.length > 0;

  config.tvs.forEach((tv, index) => {
    const status = el('span', { className: 'small text-muted' }, el('span', { className: 'status-dot' }), 'Checking…');
    const card = el('div', { className: 'card tv-card' },
      el('div', { className: 'card-body' },
        el('div', { className: 'tv-meta' },
          el('h5', { className: 'mb-1', textContent: tv.name || 'Unnamed TV' }),
          el('div', { className: 'small text-muted', textContent: [tv.ip, tv.mac].filter(Boolean).join(' · ') || 'No IP address' }),
          el('div', { className: 'small text-muted', textContent: describeInputs(tv) }),
          status),
        el('div', { className: 'tv-actions' },
          el('button', { type: 'button', className: 'btn btn-outline-primary btn-sm', textContent: 'Apps & channels',
            onclick: () => showPicker(tvKey(tv), index) }),
          el('button', { type: 'button', className: 'btn btn-outline-secondary btn-sm', textContent: 'Re-pair',
            onclick: () => showPairing(tvKey(tv), index) }))));
    list.append(card);
    updateStatus(tv, status);
  });
  homebridge.fixScrollHeight();
}

function describeInputs(tv) {
  const apps = Array.isArray(tv.apps) ? tv.apps.length : 0;
  const channels = tv.channels ?? {};
  let channelText = 'no channels';
  if (channels.includeAll) {
    channelText = 'all channels';
  } else if (channels.useFavorites) {
    channelText = `favourites list ${channels.favoriteListId ?? '1'}`;
  } else if (Array.isArray(channels.channels) && channels.channels.length) {
    channelText = `${channels.channels.length} channel${channels.channels.length === 1 ? '' : 's'}`;
  }
  return `${apps} app${apps === 1 ? '' : 's'}, ${channelText}`;
}

async function updateStatus(tv, element) {
  if (!tv.ip) {
    return;
  }
  let result;
  try {
    result = await homebridge.request('/status', { ip: tv.ip, apiUser: tv.apiUser, apiPass: tv.apiPass, apiVersion: tv.apiVersion });
  } catch {
    result = { state: 'offline' };
  }
  element.className = `small text-muted status-${result.state}`;
  element.replaceChildren(el('span', { className: 'status-dot' }),
    [STATUS_TEXT[result.state] ?? result.state, result.model].filter(Boolean).join(' · '));
}

// ---- Pairing ----

const pairing = { key: undefined, index: -1, timestamp: 0 };

$('#addTv').addEventListener('click', () => showPairing(undefined, -1));

async function showPairing(key, index) {
  const config = await readConfig();
  pairing.key = key;
  pairing.index = key === undefined ? -1 : findTV(config, key, index);
  const tv = pairing.index >= 0 ? config.tvs[pairing.index] : {};

  $('#pairingTitle').textContent = pairing.index >= 0 ? `Re-pair ${tv.name}` : 'Pair a new TV';
  $('#tvName').value = tv.name ?? '';
  $('#tvIp').value = tv.ip ?? '';
  $('#tvMac').value = tv.mac ?? tv.macAddress ?? '';
  $('#pin').value = '';
  showPairStep(1);
  show('pairing');
}

function showPairStep(step) {
  [1, 2, 3].forEach(n => ($(`#pairStep${n}`).hidden = n !== step));
  homebridge.fixScrollHeight();
  if (step === 2) {
    $('#pin').focus();
  }
}

async function detectMac(quiet) {
  const ip = $('#tvIp').value.trim();
  if (!validate.ip.test(ip)) {
    if (!quiet) {
      homebridge.toast.error('Enter the TV\'s IP address first.', 'Detect MAC address');
    }
    return;
  }
  const result = quiet
    ? await homebridge.request('/mac', { ip }).catch(() => undefined)
    : await withSpinner(() => homebridge.request('/mac', { ip }));
  if (result?.mac) {
    $('#tvMac').value = result.mac;
  } else if (!quiet) {
    homebridge.toast.warning('Could not detect it. Check the TV\'s network settings and enter it manually.', 'Detect MAC address');
  }
}

$('#detectMac').addEventListener('click', () => detectMac(false));
$('#tvIp').addEventListener('change', () => {
  if (!$('#tvMac').value.trim()) {
    detectMac(true);
  }
});

async function requestPin() {
  const name = $('#tvName').value.trim();
  const ip = $('#tvIp').value.trim();
  const mac = $('#tvMac').value.trim();

  if (!name) {
    return homebridge.toast.error('Enter a name for the TV.', 'Pairing');
  }
  if (!validate.ip.test(ip)) {
    return homebridge.toast.error('Enter a valid IPv4 address, e.g. 192.168.1.50.', 'Pairing');
  }
  if (mac && !validate.mac.test(mac)) {
    return homebridge.toast.error('Enter the MAC address as AA:BB:CC:DD:EE:FF, or leave it empty.', 'Pairing');
  }

  const result = await withSpinner(() => homebridge.request('/startpair', { ip }));
  if (result) {
    pairing.timestamp = result.timestamp;
    $('#pin').value = '';
    showPairStep(2);
  }
}

$('#startPair').addEventListener('click', requestPin);
$('#resendPin').addEventListener('click', requestPin);

async function grantPair() {
  const pin = $('#pin').value.trim();
  if (!validate.pin.test(pin)) {
    return homebridge.toast.error('The PIN is the 4-digit code shown on the TV.', 'Pairing');
  }

  const saved = await withSpinner(async () => {
    const { apiUser, apiPass } = await homebridge.request('/authgrant', { pin, timestamp: pairing.timestamp });

    const config = await readConfig();
    const index = pairing.key === undefined ? -1 : findTV(config, pairing.key, pairing.index);
    // Keep every other setting of an existing TV; only identity and credentials change.
    const tv = index >= 0 ? config.tvs[index] : {};
    tv.name = $('#tvName').value.trim();
    tv.ip = $('#tvIp').value.trim();
    const mac = $('#tvMac').value.trim().toUpperCase();
    if (mac) {
      tv.mac = mac;
    } else {
      delete tv.mac;
    }
    delete tv.macAddress;
    tv.apiUser = apiUser;
    tv.apiPass = apiPass;
    if (index < 0) {
      config.tvs.push(tv);
    }

    await writeConfig(config);
    pairing.key = tvKey(tv);
    pairing.index = index >= 0 ? index : config.tvs.length - 1;
    return true;
  });

  if (saved) {
    showPairStep(3);
  }
}

$('#grantPair').addEventListener('click', grantPair);
$('#pin').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    grantPair();
  }
});
$('#pairToPicker').addEventListener('click', () => showPicker(pairing.key, pairing.index));

// ---- Apps & channels picker ----

const picker = { key: undefined, index: -1, info: undefined, selectedApps: [], selectedChannels: new Set() };

async function showPicker(key, index) {
  const config = await readConfig();
  picker.key = key;
  picker.index = findTV(config, key, index);
  const tv = config.tvs[picker.index];
  if (!tv) {
    return showOverview();
  }

  $('#pickerTitle').textContent = `Apps & channels for ${tv.name}`;
  $('#pickerLoading').hidden = false;
  $('#pickerBody').hidden = true;
  show('picker');

  try {
    picker.info = await homebridge.request('/tvinfo', { ip: tv.ip, apiUser: tv.apiUser, apiPass: tv.apiPass, apiVersion: tv.apiVersion });
  } catch (error) {
    homebridge.toast.error(`${error.message} Make sure the TV is on.`, 'Apps & channels');
    return showOverview();
  }

  const channels = tv.channels ?? {};
  picker.selectedApps = Array.isArray(tv.apps) ? [...tv.apps] : [];
  picker.selectedChannels = new Set(Array.isArray(channels.channels) ? channels.channels : []);

  renderApps();
  renderFavoriteLists(String(channels.favoriteListId ?? '1'));
  $('#channelSearch').value = '';
  renderChannels();

  const mode = channels.includeAll ? 'all' : channels.useFavorites ? 'favorites' : picker.selectedChannels.size ? 'pick' : 'none';
  document.querySelector(`input[name="channelMode"][value="${mode}"]`).checked = true;
  updateChannelPanels();

  $('#pickerLoading').hidden = true;
  $('#pickerBody').hidden = false;
  homebridge.fixScrollHeight();
}

function renderApps() {
  // Apps configured earlier but missing on the TV stay listed, so saving doesn't silently drop them.
  const labels = [...picker.info.apps, ...picker.selectedApps.filter(app => !picker.info.apps.includes(app))];
  $('#appList').replaceChildren(...labels.map((label, i) => {
    const id = `app-${i}`;
    const input = el('input', { type: 'checkbox', className: 'form-check-input', id, checked: picker.selectedApps.includes(label) });
    input.addEventListener('change', () => {
      picker.selectedApps = input.checked
        ? [...picker.selectedApps, label]
        : picker.selectedApps.filter(app => app !== label);
      updateInputCount();
    });
    const missing = picker.info.apps.includes(label) ? undefined : el('span', { className: 'text-warning small', textContent: ' (not on TV)' });
    return el('div', { className: 'form-check' }, input, el('label', { className: 'form-check-label', htmlFor: id, textContent: label }), missing);
  }));
}

function renderFavoriteLists(selectedId) {
  const lists = picker.info.favoriteLists;
  $('#favoriteList').replaceChildren(...(lists.length ? lists : [{ id: selectedId, name: `Favourites ${selectedId}`, count: 0 }])
    .map(list => el('option', { value: list.id, selected: list.id === selectedId,
      textContent: `${list.name} (${list.count} channel${list.count === 1 ? '' : 's'})` })));
}

function renderChannels() {
  const query = $('#channelSearch').value.trim().toLowerCase();
  const channels = picker.info.channels.filter(channel => !query || channel.name.toLowerCase().includes(query));
  $('#channelList').replaceChildren(...channels.map((channel, i) => {
    const id = `channel-${i}`;
    const input = el('input', { type: 'checkbox', className: 'form-check-input', id, checked: picker.selectedChannels.has(channel.name) });
    input.addEventListener('change', () => {
      if (input.checked) {
        picker.selectedChannels.add(channel.name);
      } else {
        picker.selectedChannels.delete(channel.name);
      }
      updateInputCount();
    });
    return el('div', { className: 'form-check' }, input,
      el('label', { className: 'form-check-label', htmlFor: id },
        el('span', { className: 'preset', textContent: channel.preset ?? '' }), channel.name));
  }));
  if (!channels.length) {
    $('#channelList').append(el('div', { className: 'text-muted small py-2', textContent: 'No matching channels.' }));
  }
}

$('#channelSearch').addEventListener('input', renderChannels);

function channelMode() {
  return document.querySelector('input[name="channelMode"]:checked')?.value ?? 'none';
}

function updateChannelPanels() {
  const mode = channelMode();
  $('#favoritesPanel').hidden = mode !== 'favorites';
  $('#pickPanel').hidden = mode !== 'pick';
  $('#allPanel').hidden = mode !== 'all';
  updateInputCount();
  homebridge.fixScrollHeight();
}

document.querySelectorAll('input[name="channelMode"]').forEach(input => input.addEventListener('change', updateChannelPanels));
$('#favoriteList').addEventListener('change', updateInputCount);

function updateInputCount() {
  const mode = channelMode();
  let channels = 0;
  if (mode === 'all') {
    channels = picker.info.channels.length;
  } else if (mode === 'favorites') {
    channels = picker.info.favoriteLists.find(list => list.id === $('#favoriteList').value)?.count ?? 0;
  } else if (mode === 'pick') {
    channels = picker.selectedChannels.size;
  }
  const total = picker.selectedApps.length + channels;
  const counter = $('#inputCount');
  counter.className = `small mt-3 ${total > MAX_INPUTS ? 'text-danger' : 'text-muted'}`;
  counter.textContent = total > MAX_INPUTS
    ? `${total} inputs selected. HomeKit allows ${MAX_INPUTS}, so only the first ${MAX_INPUTS} will be used.`
    : `${total} input${total === 1 ? '' : 's'} selected (HomeKit allows up to ${MAX_INPUTS}).`;
}

$('#savePicker').addEventListener('click', async () => {
  const saved = await withSpinner(async () => {
    const config = await readConfig();
    const index = findTV(config, picker.key, picker.index);
    if (index < 0) {
      throw new Error('This TV is no longer in the configuration.');
    }
    const tv = config.tvs[index];
    const mode = channelMode();

    tv.apps = picker.selectedApps;
    tv.channels = {
      includeAll: mode === 'all',
      useFavorites: mode === 'favorites',
      ...(mode === 'favorites' && { favoriteListId: $('#favoriteList').value }),
      // Keep TV channel order rather than click order.
      ...(mode === 'pick' && { channels: picker.info.channels.map(channel => channel.name).filter(name => picker.selectedChannels.has(name)) }),
    };

    await writeConfig(config);
    return true;
  });

  if (saved) {
    homebridge.toast.success('Saved. Restart Homebridge (or the child bridge) to apply.', 'Apps & channels');
    showOverview();
  }
});

// ---- Startup ----

(async () => {
  const config = await readConfig();
  const removed = migrate(config);
  if (removed >= 0) {
    // Not saved automatically: the user sees the upgraded values in the form and saves when ready.
    await homebridge.updatePluginConfig([config]);
    if (removed > 0) {
      homebridge.toast.info(`Removed ${removed} empty TV entr${removed === 1 ? 'y' : 'ies'}. Click Save to keep this.`, 'Philips Android TV');
    }
  }
  showOverview();
})();
