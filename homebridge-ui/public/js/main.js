/* global homebridge */

const validate = {
  mac: /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i,
  ip: /^((25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(25[0-5]|2[0-4]\d|1?\d?\d)$/,
  pin: /^\d{4}$/,
};

const $ = selector => document.querySelector(selector);

let pluginConfig;
// Index into pluginConfig.tvs of the TV being re-paired, or -1 when pairing a new TV.
let editIndex = -1;
let pairTimestamp = 0;

function show(id) {
  document.querySelectorAll('.card').forEach(card => (card.style.display = 'none'));
  homebridge.hideSchemaForm();
  if (id) {
    $(`#${id}`).style.display = '';
  }
}

function renderTVList() {
  const list = $('#tvList');
  list.replaceChildren();
  pluginConfig.tvs.forEach((tv, index) => {
    const button = document.createElement('button');
    button.className = 'btn btn-secondary center-it';
    button.textContent = `Edit "${tv.name}"`;
    button.addEventListener('click', () => {
      editIndex = index;
      show('config');
    });
    list.append(button);
  });
}

function startPairingForm() {
  const tv = editIndex >= 0 ? pluginConfig.tvs[editIndex] : {};
  $('#name').value = tv.name ?? '';
  $('#ip').value = tv.ip ?? '';
  $('#mac').value = tv.mac ?? tv.macAddress ?? '';
  show('pairing');
}

$('#connectNewTV').addEventListener('click', () => {
  editIndex = -1;
  show('instructions');
});

$('#parameterEditor').addEventListener('click', () => {
  show();
  homebridge.showSchemaForm();
});

document.querySelectorAll('.startPairingProcess').forEach(button => button.addEventListener('click', startPairingForm));

$('#startPair').addEventListener('click', async () => {
  const name = $('#name').value.trim();
  const ip = $('#ip').value.trim();
  const mac = $('#mac').value.trim();

  if (!name) {
    return homebridge.toast.error('Please enter a name for the TV.', 'Error');
  }
  if (!validate.ip.test(ip)) {
    return homebridge.toast.error('Please enter a valid IPv4 address.', 'Error');
  }
  if (mac && !validate.mac.test(mac)) {
    return homebridge.toast.error('Please enter a valid MAC address (AA:BB:CC:DD:EE:FF).', 'Error');
  }

  homebridge.showSpinner();
  try {
    const result = await homebridge.request('/startpair', { ip });
    pairTimestamp = result.timestamp;
    $('#pin').value = '';
    show('pairAuthentication');
  } catch (error) {
    homebridge.toast.error(error.message, 'Pairing failed');
  } finally {
    homebridge.hideSpinner();
  }
});

$('#pairAuthenticationButton').addEventListener('click', async () => {
  const pin = $('#pin').value.trim();
  if (!validate.pin.test(pin)) {
    return homebridge.toast.error('The PIN is the 4-digit code shown on the TV.', 'Error');
  }

  homebridge.showSpinner();
  try {
    const result = await homebridge.request('/authgrant', { pin, timestamp: pairTimestamp });
    const tv = {
      ...(editIndex >= 0 ? pluginConfig.tvs[editIndex] : {}),
      name: $('#name').value.trim(),
      ip: $('#ip').value.trim(),
      apiUser: result.login,
      apiPass: result.password,
    };
    const mac = $('#mac').value.trim();
    delete tv.macAddress;
    if (mac) {
      tv.mac = mac.toUpperCase();
    }

    if (editIndex >= 0) {
      pluginConfig.tvs[editIndex] = tv;
    } else {
      pluginConfig.tvs.push(tv);
    }

    await homebridge.updatePluginConfig([pluginConfig]);
    await homebridge.savePluginConfig();
    renderTVList();
    $('#login').textContent = tv.apiUser;
    $('#password').textContent = tv.apiPass;
    show('pairSuccess');
  } catch (error) {
    homebridge.toast.error(error.message, 'Pairing failed');
  } finally {
    homebridge.hideSpinner();
  }
});

(async () => {
  const configs = await homebridge.getPluginConfig();
  pluginConfig = configs[0] ?? { platform: 'PhilipsAndroidTV' };
  pluginConfig.tvs ??= [];
  renderTVList();
  show('welcome');
})();
