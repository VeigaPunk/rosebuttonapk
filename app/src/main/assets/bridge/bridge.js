// rosebutton dualsense integration bridge — offline APK WebView dashboard.
// All bridge access goes through window.RosebuttonNative (JSON strings; never network).

const NATIVE_UNAVAILABLE_PHRASE = 'native bridge unavailable';

const FRAME_PRESETS = {
  'rest': '0180807e7d0000f708000000074e572b0300faff0300dbff3b1f58057871625c05800000008000000000090900000000007d8d625c290800eea89580a0f5d3e5',
  'cross-pressed': '0180807e7d0000f728000000074e572b0300faff0300dbff3b1f58057871625c05800000008000000000090900000000007d8d625c290800eea89580a0f5d3e5',
  'r2-half': '0180807e7d0080f708000000074e572b0300faff0300dbff3b1f58057871625c05800000008000000000090900000000007d8d625c290800eea89580a0f5d3e5',
  'touch-two': '0180807e7d0000f708000000074e572b0300faff0300dbff3b1f58057871625c050364800c0708873e00090900000000007d8d625c290800eea89580a0f5d3e5'
};

const CALIBRATION_HEX = '050000fdff00008b2271dd8b2267dd8e2273dd1c021c020a20eedfca1fafdff21fdbdf070000000000';

const DEFAULT_PROFILE_TOML = `# Minimal rosebutton Android shortcut profile (TOML subset)
profiles = 2
long_press_ms = 750
profile_lightbar = [[255, 140, 0], [79, 214, 232]]

[buttons]
cross = "android:key:enter"
circle = "android:key:back"
square = "android:tap:960,540"
triangle = "bridge:rumble 0 96 60"
l1 = "android:key:volume-down"
r1 = "android:key:volume-up"
touchpad = "mouse:left"

[profile_1]
cross = "android:key:home"
`;

const store = {
  lastState: null,
  lastStateError: null,
  lastComponents: null,
  lastComponentsError: null,
  lastProfileResult: null,
  lastProfileError: null,
  lastCorrelationResult: null,
  lastCorrelationError: null,
  lastStatusError: null
};

// ---------------------------------------------------------------------------
// DOM + formatting helpers (all dynamic text goes through textContent / nodes)
// ---------------------------------------------------------------------------

function $(id) {
  return document.getElementById(id);
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function appendChildren(node, children) {
  if (children === null || children === undefined || children === false) return;
  if (Array.isArray(children)) {
    for (const child of children) appendChildren(node, child);
    return;
  }
  if (children instanceof Node) {
    node.appendChild(children);
    return;
  }
  node.appendChild(document.createTextNode(String(children)));
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(props || {})) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'class' || key === 'className') {
      node.className = String(val);
    } else if (key === 'text') {
      node.textContent = String(val);
    } else if (key === 'id') {
      node.id = String(val);
    } else if (key === 'dataset') {
      for (const [dk, dv] of Object.entries(val)) {
        if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
      }
    } else if (key === 'attrs') {
      for (const [ak, av] of Object.entries(val)) {
        if (av !== undefined && av !== null && av !== false) node.setAttribute(ak, String(av));
      }
    } else if (key === 'on') {
      for (const [ev, fn] of Object.entries(val)) {
        if (typeof fn === 'function') node.addEventListener(ev, fn);
      }
    } else if (key === 'style') {
      for (const [sk, sv] of Object.entries(val)) {
        if (sv !== undefined && sv !== null) node.style.setProperty(sk, String(sv));
      }
    } else if (key === 'value') {
      node.value = val === undefined || val === null ? '' : String(val);
    } else if (key === 'disabled' || key === 'checked' || key === 'selected' || key === 'readOnly') {
      node[key] = Boolean(val);
    } else if (key.startsWith('aria-') || key.startsWith('data-')) {
      node.setAttribute(key, String(val));
    } else {
      try { node[key] = val; } catch (err) { node.setAttribute(key, String(val)); }
    }
  }
  appendChildren(node, children);
  return node;
}

function stringifyValue(v) {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'string') return v === '' ? '—' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch (err) {
    return String(v);
  }
}

function safeStringify(v) {
  if (v === undefined) return 'null';
  try {
    const s = JSON.stringify(v, null, 2);
    return typeof s === 'string' ? s : String(v);
  } catch (err) {
    return String(v);
  }
}

function summarizeObject(v) {
  if (v === null || v === undefined) return '—';
  if (typeof v !== 'object') return stringifyValue(v);
  if (Array.isArray(v)) return v.length ? v.map(stringifyValue).join(', ') : '[]';
  const entries = Object.entries(v);
  if (!entries.length) return '{}';
  return entries.map(([k, val]) => `${k}=${stringifyValue(val)}`).join(' ');
}

function fmtFixed(v, digits = 3) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

function fmtSmart(v, digits = 4) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return v === null || v === undefined || v === '' ? '—' : String(v);
  return String(Number(n.toFixed(digits)));
}

function numText(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string' && v.trim() !== '') return v;
  return '—';
}

function byteHex(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (!Number.isFinite(n)) return '??';
  const clamped = Math.max(0, Math.min(255, Math.trunc(n)));
  return '0x' + clamped.toString(16).padStart(2, '0');
}

function flagHex(flags) {
  if (!flags || typeof flags !== 'object') return '—';
  const f0 = flags.flag0;
  const f1 = flags.flag1;
  const f2 = flags.flag2;
  return `flag0=${byteHex(f0)} (${numText(f0)})  flag1=${byteHex(f1)} (${numText(f1)})  flag2=${byteHex(f2)} (${numText(f2)})`;
}

function byteCount(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.replace(/\s+/g, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  return clean.length / 2;
}

function kv(label, value, valueClass = '') {
  const vNode = el('div', { class: `v${valueClass ? ' ' + valueClass : ''}` });
  if (value instanceof Node) {
    vNode.appendChild(value);
  } else {
    const text = value === undefined || value === null || value === '' ? '—' : String(value);
    vNode.textContent = text;
  }
  return el('div', { class: 'kv' }, [
    el('div', { class: 'k', text: String(label) }),
    vNode
  ]);
}

function preJson(value, extraClass = '') {
  return el('pre', { class: extraClass ? `json ${extraClass}` : 'json', text: safeStringify(value) });
}

function jsonDetails(label, value) {
  return el('details', { class: 'raw' }, [
    el('summary', { text: label }),
    preJson(value)
  ]);
}

function chipRow(label, items) {
  const list = items === null || items === undefined ? [] : (Array.isArray(items) ? items : [items]);
  const chips = el('div', { class: 'chips' });
  if (!list.length) {
    chips.append(el('span', { class: 'chip', text: '—' }));
  } else {
    for (const item of list) {
      chips.append(el('span', { class: 'chip', text: stringifyValue(item) }));
    }
  }
  return el('div', { class: 'chip-row' }, [
    el('span', { class: 'label', text: label }),
    chips
  ]);
}

function errorText(res) {
  if (res === null) return 'returned null';
  if (res === undefined) return 'returned undefined';
  if (typeof res === 'string') return res;
  if (typeof res === 'object') {
    const base = res.error || res.message || res.code || 'request failed';
    const code = res.error && res.code ? ` [${res.code}]` : '';
    return String(base) + code;
  }
  return String(res);
}

function errorNode(context, res) {
  return el('div', { class: 'msg error', text: `${context}: ${errorText(res)}` });
}

function isEmptyReportOrError(res) {
  return !res || typeof res !== 'object' || res.ok === false;
}

// ---------------------------------------------------------------------------
// Native access layer
// ---------------------------------------------------------------------------

function getNative() {
  try {
    const native = window.RosebuttonNative;
    if (native && (typeof native === 'object' || typeof native === 'function')) return native;
  } catch (err) {
    return { __accessError: err };
  }
  return null;
}

function setBanner(mode, text) {
  const banner = $('native-banner');
  if (!banner) return;
  banner.className = `banner ${mode}`;
  banner.textContent = text;
}

function showNativeUnavailable(detail) {
  const suffix = detail ? ` (${detail})` : '';
  setBanner(
    'error',
    `${NATIVE_UNAVAILABLE_PHRASE} — window.RosebuttonNative is not usable${suffix}. ` +
    'Open this page in the rosebutton APK WebView where the Android JS interface is injected.'
  );
}

function checkNativeBanner() {
  const native = getNative();
  if (!native) {
    showNativeUnavailable('window.RosebuttonNative is not injected');
    return false;
  }
  if (native.__accessError) {
    showNativeUnavailable(`accessing window.RosebuttonNative threw: ${native.__accessError && native.__accessError.message ? native.__accessError.message : String(native.__accessError)}`);
    return false;
  }
  setBanner('ok', 'native bridge connected — window.RosebuttonNative is available (APK WebView JS interface).');
  return true;
}

async function callNative(method, ...args) {
  const native = getNative();
  if (!native || native.__accessError) {
    const detail = native && native.__accessError
      ? `accessing window.RosebuttonNative threw: ${native.__accessError.message || native.__accessError}`
      : `window.RosebuttonNative is not defined (method ${method})`;
    showNativeUnavailable(detail);
    return {
      ok: false,
      code: 'E_NATIVE_UNAVAILABLE',
      error: `${NATIVE_UNAVAILABLE_PHRASE}: ${detail}`
    };
  }
  if (typeof native[method] !== 'function') {
    showNativeUnavailable(`window.RosebuttonNative.${method} is not a function`);
    return {
      ok: false,
      code: 'E_NATIVE_METHOD',
      error: `${NATIVE_UNAVAILABLE_PHRASE}: window.RosebuttonNative.${method} is not a function`
    };
  }
  let raw;
  try {
    raw = native[method](...args);
    if (raw && typeof raw.then === 'function') raw = await raw;
  } catch (err) {
    return {
      ok: false,
      code: 'E_NATIVE_THROW',
      error: `${method} threw: ${err && err.message ? err.message : String(err)}`
    };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') {
      return { ok: false, code: 'E_BAD_RESPONSE', error: `${method} returned an empty string` };
    }
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      return {
        ok: false,
        code: 'E_BAD_JSON',
        error: `${method} returned invalid JSON: ${err && err.message ? err.message : String(err)}`,
        raw: trimmed
      };
    }
  }
  if (raw === undefined) {
    return { ok: false, code: 'E_BAD_RESPONSE', error: `${method} returned undefined` };
  }
  return raw;
}

// ---------------------------------------------------------------------------
// Status + components
// ---------------------------------------------------------------------------

function renderStatus(res) {
  const host = $('status-output');
  if (!host) return;
  clear(host);
  if (isEmptyReportOrError(res)) {
    store.lastStatusError = res || { ok: false, error: 'status returned no data' };
    host.append(errorNode('status', store.lastStatusError));
    return;
  }
  store.lastStatusError = null;
  const grid = el('div', { class: 'kv-grid' });
  grid.append(
    kv('name', stringifyValue(res.name)),
    kv('version', stringifyValue(res.version)),
    kv('bridgePort', numText(res.bridgePort)),
    kv('profile', summarizeObject(res.profile)),
    kv('hardware', summarizeObject(res.hardware))
  );
  host.append(grid);
  if (res.hardware && typeof res.hardware === 'object' && !Array.isArray(res.hardware)) {
    const entries = Object.entries(res.hardware);
    if (entries.length) {
      const hwGrid = el('div', { class: 'kv-grid' });
      for (const [k, v] of entries) hwGrid.append(kv(`hardware.${k}`, summarizeObject(v), 'break'));
      host.append(el('h3', { text: 'Hardware' }), hwGrid);
    }
  }
  host.append(jsonDetails('Raw status JSON', res));
}

async function refreshStatus() {
  const res = await callNative('status');
  renderStatus(res);
}

function renderComponents() {
  const host = $('components-output');
  if (!host) return;
  clear(host);
  let comps = null;
  if (store.lastComponents && typeof store.lastComponents === 'object' && store.lastComponents.ok !== false && Array.isArray(store.lastComponents.components)) {
    comps = store.lastComponents.components;
  } else if (store.lastState && Array.isArray(store.lastState.components)) {
    comps = store.lastState.components;
  }
  if (!comps) {
    if (store.lastComponentsError) host.append(errorNode('components', store.lastComponentsError));
    else if (store.lastStateError) host.append(errorNode('state', store.lastStateError));
    else host.append(el('div', { class: 'msg empty', text: 'no components reported' }));
    return;
  }
  if (!comps.length) {
    host.append(el('div', { class: 'msg empty', text: 'no components reported' }));
    return;
  }
  const list = el('div', { class: 'comp-list' });
  for (const comp of comps) {
    if (!comp || typeof comp !== 'object') {
      list.append(el('div', { class: 'comp-card' }, [el('div', { class: 'comp-id', text: stringifyValue(comp) })]));
      continue;
    }
    const id = comp.id ?? comp.name ?? 'component';
    let stateText = 'unknown';
    let stateClass = '';
    if (comp.available === true) { stateText = 'available'; stateClass = 'available'; }
    else if (comp.available === false) { stateText = 'unavailable'; stateClass = 'unavailable'; }
    const card = el('div', { class: 'comp-card', dataset: { component: String(id) } }, [
      el('div', { class: 'comp-head' }, [
        el('span', { class: 'comp-id', text: String(id) }),
        el('span', { class: `badge ${stateClass}`, text: stateText })
      ]),
      chipRow('provides', comp.provides),
      chipRow('replaces (vanilla ROM gaps)', comp.replaces)
    ]);
    list.append(card);
  }
  host.append(list);
  host.append(jsonDetails('Raw components JSON', comps));
}

async function refreshComponents() {
  const res = await callNative('components');
  if (res && typeof res === 'object' && res.ok !== false && Array.isArray(res.components)) {
    store.lastComponents = res;
    store.lastComponentsError = null;
  } else if (res && typeof res === 'object' && res.ok === true) {
    // ok:true without a components array is an empty report, not a failed request.
    store.lastComponents = null;
    store.lastComponentsError = null;
  } else {
    store.lastComponents = null;
    store.lastComponentsError = res || { ok: false, error: 'components returned no data' };
  }
  renderComponents();
}

async function refreshState() {
  const res = await callNative('state');
  if (res && typeof res === 'object' && res.ok !== false) {
    store.lastState = res;
    store.lastStateError = null;
  } else {
    store.lastState = null;
    store.lastStateError = res || { ok: false, error: 'state returned no data' };
  }
  renderStateDerived();
}

// ---------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------

function renderPhysics() {
  const host = $('physics-output');
  if (!host) return;
  clear(host);
  if (store.lastStateError) {
    host.append(errorNode('state', store.lastStateError));
    return;
  }
  if (!store.lastState) {
    host.append(el('div', { class: 'msg empty', text: 'no frames yet' }));
    return;
  }
  const p = store.lastState.physics;
  if (!p || typeof p !== 'object') {
    host.append(el('div', { class: 'msg empty', text: 'no frames yet' }));
    return;
  }
  const accel = Array.isArray(p.accel_g) ? p.accel_g : [];
  const gyro = Array.isArray(p.gyro_dps) ? p.gyro_dps : [];
  const da = p.derived_axes && typeof p.derived_axes === 'object' ? p.derived_axes : {};
  const still = typeof p.still === 'boolean' ? p.still : null;

  const badges = el('div', { class: 'chips' }, [
    still === null
      ? el('span', { class: 'badge', text: 'still: —' })
      : el('span', { class: `badge ${still ? 'still' : 'moving'}`, text: still ? 'still' : 'moving' }),
    el('span', { class: 'badge', text: `tilt: ${p.tilt ?? '—'}` }),
    el('span', { class: 'badge', text: `rate_hz: ${fmtSmart(p.rate_hz, 2)}` }),
    el('span', { class: 'badge', text: `count: ${numText(p.count)}` }),
    el('span', { class: 'badge', text: `window_ms: ${numText(p.window_ms)}` })
  ]);
  host.append(badges);

  const grid = el('div', { class: 'kv-grid' });
  grid.append(
    kv('accel x (g)', fmtFixed(accel[0], 3)),
    kv('accel y (g)', fmtFixed(accel[1], 3)),
    kv('accel z (g)', fmtFixed(accel[2], 3)),
    kv('accel_magnitude_g', fmtFixed(p.accel_magnitude_g, 3)),
    kv('accel_variance_g2', fmtFixed(p.accel_variance_g2, 3)),
    kv('gyro x (dps)', fmtFixed(gyro[0], 3)),
    kv('gyro y (dps)', fmtFixed(gyro[1], 3)),
    kv('gyro z (dps)', fmtFixed(gyro[2], 3)),
    kv('gyro_magnitude_dps', fmtFixed(p.gyro_magnitude_dps, 3)),
    kv('pitch_deg', fmtFixed(p.pitch_deg, 3)),
    kv('roll_deg', fmtFixed(p.roll_deg, 3)),
    kv('tilt', p.tilt ?? '—'),
    kv('still', still ? 'true' : (p.still === false ? 'false' : '—')),
    kv('rate_hz', fmtSmart(p.rate_hz, 3)),
    kv('count', numText(p.count)),
    kv('window_ms', numText(p.window_ms))
  );
  host.append(el('h3', { text: 'Accel / gyro / orientation / window' }), grid);

  const derivedGrid = el('div', { class: 'kv-grid' });
  derivedGrid.append(
    kv('vertical_g', fmtFixed(da.vertical_g, 3)),
    kv('lateral_g', fmtFixed(da.lateral_g, 3)),
    kv('fore_aft_g', fmtFixed(da.fore_aft_g, 3)),
    kv('pitch_rate_dps', fmtFixed(da.pitch_rate_dps, 3)),
    kv('yaw_rate_dps', fmtFixed(da.yaw_rate_dps, 3)),
    kv('roll_rate_dps', fmtFixed(da.roll_rate_dps, 3)),
    kv('motion_energy_g2', fmtFixed(da.motion_energy_g2, 3)),
    kv('angular_energy_dps2', fmtFixed(da.angular_energy_dps2, 3))
  );
  host.append(el('h3', { text: 'Derived axes' }), derivedGrid);
  host.append(jsonDetails('Raw physics JSON', p));
}

// ---------------------------------------------------------------------------
// Force
// ---------------------------------------------------------------------------

function clampByte(v) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbInfo(r, g, b) {
  const rr = clampByte(r);
  const gg = clampByte(g);
  const bb = clampByte(b);
  const hex = '#' + [rr, gg, bb].map((x) => x.toString(16).padStart(2, '0')).join('');
  return { css: `rgb(${rr}, ${gg}, ${bb})`, hex };
}

function summarizeCommandBrief(cmd) {
  if (!cmd || typeof cmd !== 'object') return stringifyValue(cmd);
  if (cmd.ok === false) return `error: ${errorText(cmd)}`;
  const interp = cmd.interpretation && typeof cmd.interpretation === 'object' ? cmd.interpretation : {};
  const name = cmd.command && typeof cmd.command === 'object' && cmd.command.name !== undefined ? cmd.command.name : 'command';
  const summary = interp.summary ? ` — ${interp.summary}` : '';
  return `${name}${summary} (ok)`;
}

function renderTriggerBlock(name, block) {
  const card = el('div', { class: 'subcard', dataset: { trigger: name } });
  if (!block || typeof block !== 'object') {
    card.append(el('div', { class: 'subcard-head' }, [
      el('h4', { text: `${name.toUpperCase()} trigger` }),
      el('span', { class: 'badge', text: 'none' })
    ]));
    card.append(el('div', { class: 'hint-text', text: block === null || block === undefined ? 'not reported' : String(block) }));
    return card;
  }
  const mode = block.mode === undefined || block.mode === null ? 'unknown' : String(block.mode);
  card.append(el('div', { class: 'subcard-head' }, [
    el('h4', { text: `${name.toUpperCase()} trigger` }),
    el('span', { class: `badge ${mode === 'off' ? '' : 'source'}`, text: mode })
  ]));
  const details = Object.entries(block).filter(([k]) => k !== 'mode');
  if (!details.length) {
    card.append(el('div', { class: 'hint-text', text: mode === 'off' ? 'trigger effect off' : 'no parameters' }));
  } else {
    const grid = el('div', { class: 'kv-grid' });
    for (const [k, v] of details) {
      const text = v !== null && typeof v === 'object' ? JSON.stringify(v) : stringifyValue(v);
      grid.append(kv(k, text, 'break'));
    }
    card.append(grid);
  }
  card.append(jsonDetails(`${name.toUpperCase()} trigger JSON`, block));
  return card;
}

function renderForce() {
  const host = $('force-output');
  if (!host) return;
  clear(host);
  if (store.lastStateError) {
    host.append(errorNode('state', store.lastStateError));
    return;
  }
  if (!store.lastState) {
    host.append(el('div', { class: 'msg empty', text: 'no force data yet' }));
    return;
  }
  const f = store.lastState.force;
  if (!f || typeof f !== 'object') {
    host.append(el('div', { class: 'msg empty', text: 'no force data yet' }));
    return;
  }
  const motors = f.motors && typeof f.motors === 'object' ? f.motors : {};
  const pleds = f.player_leds && typeof f.player_leds === 'object' ? f.player_leds : null;
  const audio = f.audio && typeof f.audio === 'object' ? f.audio : null;

  const grid = el('div', { class: 'kv-grid' });
  grid.append(
    kv('motors left (strong)', numText(motors.left)),
    kv('motors right (weak)', numText(motors.right)),
    kv('valid_flags', flagHex(f.valid_flags), 'break'),
    kv('player_leds mask', pleds ? numText(pleds.mask) : '—'),
    kv('player_leds instant', pleds ? (typeof pleds.instant === 'boolean' ? String(pleds.instant) : stringifyValue(pleds.instant)) : '—'),
    kv('haptic_power_level', numText(f.haptic_power_level)),
    kv('audio path', audio ? stringifyValue(audio.path) : '—'),
    kv('audio speaker_volume', audio ? numText(audio.speaker_volume) : '—'),
    kv('audio headphone_volume', audio ? numText(audio.headphone_volume) : '—'),
    kv('audio preamp_gain', audio ? numText(audio.preamp_gain) : '—')
  );
  host.append(el('h3', { text: 'Motors / LEDs / audio' }), grid);

  const lb = f.lightbar && typeof f.lightbar === 'object' ? f.lightbar : null;
  const lbGrid = el('div', { class: 'kv-grid' });
  if (lb) {
    const info = rgbInfo(lb.red, lb.green, lb.blue);
    const swatch = el('span', { class: 'swatch', attrs: { 'aria-hidden': 'true' }, style: { 'background-color': info.css } });
    const colorNode = el('span', {}, [
      swatch,
      el('span', { text: `${info.css} ${info.hex}` })
    ]);
    lbGrid.append(
      kv('lightbar', colorNode),
      kv('lightbar red', numText(lb.red)),
      kv('lightbar green', numText(lb.green)),
      kv('lightbar blue', numText(lb.blue))
    );
  } else {
    lbGrid.append(kv('lightbar', '—'));
  }
  host.append(el('h3', { text: 'Lightbar' }), lbGrid);

  const triggers = f.triggers && typeof f.triggers === 'object' ? f.triggers : {};
  host.append(
    el('h3', { text: 'Adaptive triggers' }),
    el('div', { class: 'trigger-grid' }, [
      renderTriggerBlock('l2', triggers.l2),
      renderTriggerBlock('r2', triggers.r2)
    ])
  );

  const usbBytes = byteCount(f.frame_usb);
  const btBytes = byteCount(f.frame_bt);
  host.append(el('h3', { text: 'Wire frames' }), el('div', { class: 'output-stack' }, [
    el('div', {}, [
      el('h4', { text: `frame_usb${usbBytes !== null ? ` (${usbBytes} bytes)` : ''}` }),
      el('pre', {
        class: 'hex',
        text: f.frame_usb === undefined || f.frame_usb === null || f.frame_usb === '' ? '—' : String(f.frame_usb)
      })
    ]),
    el('div', {}, [
      el('h4', { text: `frame_bt${btBytes !== null ? ` (${btBytes} bytes)` : ''}` }),
      el('pre', {
        class: 'hex',
        text: f.frame_bt === undefined || f.frame_bt === null || f.frame_bt === '' ? '—' : String(f.frame_bt)
      })
    ])
  ]));

  host.append(el('h3', { text: 'Last command' }));
  if (f.last_command === null || f.last_command === undefined) {
    host.append(el('div', { class: 'msg empty', text: 'no command yet' }));
  } else {
    const failed = f.last_command && typeof f.last_command === 'object' && f.last_command.ok === false;
    host.append(el('div', { class: `msg ${failed ? 'error' : 'info'}`, text: summarizeCommandBrief(f.last_command) }));
    host.append(jsonDetails('Raw last_command JSON', f.last_command));
  }

  const history = Array.isArray(f.history) ? f.history : [];
  host.append(el('h3', { text: `History (${history.length})` }));
  if (!history.length) {
    host.append(el('div', { class: 'msg empty', text: 'no history yet' }));
  } else {
    const list = el('ul', { class: 'list' });
    history.forEach((item, idx) => {
      if (!item || typeof item !== 'object') {
        list.append(el('li', { text: `#${idx + 1} ${stringifyValue(item)}` }));
        return;
      }
      list.append(el('li', {}, [
        el('div', { class: 'history-cmd', text: `#${idx + 1} ${stringifyValue(item.command)}` }),
        el('div', { class: 'history-meta', text: `timestamp_ms=${numText(item.timestamp_ms)}` }),
        el('div', { class: 'history-hex', text: stringifyValue(item.wire_hex) })
      ]));
    });
    host.append(list);
  }
  host.append(jsonDetails('Raw force JSON', f));
}

// ---------------------------------------------------------------------------
// Touchpad surface visualizer
// ---------------------------------------------------------------------------

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function contactPosition(c) {
  if (!c || typeof c !== 'object') return null;
  let nx = typeof c.nx === 'number' && Number.isFinite(c.nx)
    ? c.nx
    : (typeof c.x === 'number' && Number.isFinite(c.x) ? c.x / 1920 : null);
  let ny = typeof c.ny === 'number' && Number.isFinite(c.ny)
    ? c.ny
    : (typeof c.y === 'number' && Number.isFinite(c.y) ? c.y / 1080 : null);
  if (nx === null || ny === null) return null;
  return { nx: clamp01(nx), ny: clamp01(ny) };
}

function renderTouchpad() {
  const host = $('touchpad-output');
  if (!host) return;
  clear(host);
  if (store.lastStateError) {
    host.append(errorNode('state', store.lastStateError));
    return;
  }
  if (!store.lastState) {
    host.append(el('div', { class: 'msg empty', text: 'no touchpad data yet' }));
    return;
  }
  const tp = store.lastState.touchpad;
  if (tp === null || tp === undefined || typeof tp !== 'object') {
    host.append(el('div', { class: 'msg empty', text: 'no touchpad data yet' }));
    return;
  }
  const contacts = Array.isArray(tp.contacts) ? tp.contacts : [];
  const click = typeof tp.click === 'boolean' ? tp.click : null;
  const active = contacts.filter((c) => c && typeof c === 'object' && c.active !== false).slice(0, 2);

  host.append(el('div', { class: 'touch-head' }, [
    el('span', {
      class: `badge ${click === null ? '' : (click ? 'click-on' : 'click-off')}`.trim(),
      id: 'touchpad-click',
      'data-testid': 'touchpad-click',
      text: click === null ? 'click: —' : (click ? 'click: pressed' : 'click: released')
    }),
    el('span', { class: 'hint-text', text: `${contacts.length} contact(s), ${active.length} plotted` })
  ]));

  const surface = el('div', {
    class: 'touch-surface',
    id: 'touchpad-surface',
    'data-testid': 'touchpad-surface',
    attrs: { role: 'img', 'aria-label': 'DualSense touchpad surface 1920x1080' }
  }, [
    el('span', { class: 'touch-label tl', text: '0,0' }),
    el('span', { class: 'touch-label tr', text: '1920,0' }),
    el('span', { class: 'touch-label bl', text: '0,1080' }),
    el('span', { class: 'touch-label br', text: '1920,1080' }),
    el('span', { class: 'touch-label mid-top', text: '960' }),
    el('span', { class: 'touch-label mid-left', text: '540' })
  ]);
  active.forEach((c, idx) => {
    const pos = contactPosition(c);
    if (!pos) return;
    const slot = Number.isInteger(c.slot) ? (c.slot === 1 ? 1 : 0) : (idx === 1 ? 1 : 0);
    surface.append(el('div', {
      class: `touch-contact slot${slot}`,
      dataset: { slot: c.slot ?? idx, id: c.id ?? '' },
      style: {
        left: `${(pos.nx * 100).toFixed(3)}%`,
        top: `${(pos.ny * 100).toFixed(3)}%`
      }
    }, [
      el('span', { class: 'touch-dot-label', text: `id ${c.id ?? '?'}` })
    ]));
  });
  host.append(surface);

  if (!contacts.length) {
    host.append(el('div', { class: 'msg empty', text: 'no contacts' }));
  } else {
    const thead = el('thead', {}, [
      el('tr', {}, ['slot', 'id', 'active', 'x', 'y', 'nx', 'ny'].map((h) => el('th', { text: h })))
    ]);
    const tbody = el('tbody', {}, contacts.map((c) => {
      if (!c || typeof c !== 'object') {
        return el('tr', {}, [el('td', { text: stringifyValue(c) }), el('td', { text: '—' }), el('td', { text: '—' }), el('td', { text: '—' }), el('td', { text: '—' }), el('td', { text: '—' }), el('td', { text: '—' })]);
      }
      return el('tr', {}, [
        el('td', { text: numText(c.slot) }),
        el('td', { text: numText(c.id) }),
        el('td', { text: typeof c.active === 'boolean' ? String(c.active) : '—' }),
        el('td', { text: numText(c.x) }),
        el('td', { text: numText(c.y) }),
        el('td', { text: fmtSmart(c.nx, 4) }),
        el('td', { text: fmtSmart(c.ny, 4) })
      ]);
    }));
    host.append(el('div', { class: 'table-wrap' }, [el('table', {}, [thead, tbody])]));
  }
  host.append(jsonDetails('Raw touchpad JSON', tp));
}

// ---------------------------------------------------------------------------
// Profile + mappings + load/press
// ---------------------------------------------------------------------------

function profileFrom(result) {
  if (result && typeof result === 'object' && result.ok !== false && result.profile && typeof result.profile === 'object' && !Array.isArray(result.profile)) {
    return result.profile;
  }
  return null;
}

function renderProfileSummary() {
  const host = $('profile-output');
  if (!host) return;
  clear(host);
  let profile = profileFrom(store.lastProfileResult);
  if (!profile && store.lastState && store.lastState.profile && typeof store.lastState.profile === 'object') {
    profile = store.lastState.profile;
  }
  if (!profile) {
    if (store.lastProfileResult && typeof store.lastProfileResult === 'object' && store.lastProfileResult.ok === false) {
      host.append(errorNode('profile', store.lastProfileResult));
    } else if (store.lastProfileError) {
      host.append(errorNode('profile', store.lastProfileError));
    } else if (store.lastStateError) {
      host.append(errorNode('state', store.lastStateError));
    } else {
      host.append(el('div', { class: 'msg empty', text: 'no profile data yet' }));
    }
    return;
  }
  const preferred = ['name', 'active', 'profiles', 'buttons'];
  const keys = [];
  for (const k of preferred) if (Object.prototype.hasOwnProperty.call(profile, k)) keys.push(k);
  for (const k of Object.keys(profile)) if (!keys.includes(k)) keys.push(k);
  const grid = el('div', { class: 'kv-grid' });
  for (const k of keys) {
    const v = profile[k];
    grid.append(kv(k, v !== null && typeof v === 'object' ? summarizeObject(v) : stringifyValue(v)));
  }
  host.append(grid);
  host.append(jsonDetails('Raw profile JSON', profile));
}

function mappingRows(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) return item;
      return { value: item };
    });
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([key, value]) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return { control: key, ...value };
      }
      return { control: key, action: value };
    });
  }
  return [];
}

function formatMappingCell(value) {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'string') return value === '' ? '—' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    try { return JSON.stringify(value); } catch (err) { return String(value); }
  }
  if (typeof value === 'object') {
    if (typeof value.raw === 'string' && value.raw !== '') return value.raw;
    try {
      const s = JSON.stringify(value);
      return s === undefined ? String(value) : s;
    } catch (err) {
      return String(value);
    }
  }
  return String(value);
}

function renderMappings() {
  const host = $('mapping-output');
  if (!host) return;
  clear(host);
  const res = store.lastProfileResult;
  if (!res || typeof res !== 'object') {
    if (store.lastProfileError) host.append(errorNode('profile', store.lastProfileError));
    else host.append(el('div', { class: 'msg empty', text: 'no mapping data yet' }));
    return;
  }
  if (res.ok === false) {
    host.append(errorNode('profile', res));
    host.append(jsonDetails('Raw profile() error JSON', res));
    return;
  }
  if (res.mappings === undefined || res.mappings === null) {
    host.append(el('div', { class: 'msg empty', text: 'no mappings reported' }));
    host.append(jsonDetails('Raw profile() JSON', res));
    return;
  }
  const rows = mappingRows(res.mappings);
  if (!rows.length) {
    host.append(el('div', { class: 'msg empty', text: 'no mappings reported' }));
    host.append(jsonDetails('Raw mappings JSON', res.mappings));
    return;
  }
  const columns = [];
  for (const row of rows) {
    for (const k of Object.keys(row)) {
      if (!columns.includes(k)) columns.push(k);
    }
  }
  const thead = el('thead', {}, [
    el('tr', {}, columns.map((c) => el('th', { text: c })))
  ]);
  const tbody = el('tbody', {}, rows.map((row) => el('tr', {}, columns.map((c) => {
    const text = formatMappingCell(row[c]);
    const isObject = row[c] !== null && typeof row[c] === 'object';
    return el('td', { class: isObject ? 'mono' : '', text });
  }))));
  host.append(el('div', { class: 'table-wrap' }, [el('table', { 'data-testid': 'mapping-table' }, [thead, tbody])]));
  host.append(jsonDetails('Raw mappings JSON', res.mappings));
}

async function refreshProfile() {
  const res = await callNative('profile');
  if (res && typeof res === 'object' && res.ok !== false) {
    store.lastProfileResult = res;
    store.lastProfileError = null;
  } else {
    store.lastProfileResult = res || { ok: false, error: 'profile returned no data' };
    store.lastProfileError = store.lastProfileResult;
  }
  renderProfileSummary();
  renderMappings();
}

async function onLoadProfile() {
  const textarea = $('load-profile-text');
  const out = $('load-profile-output');
  if (!out) return;
  clear(out);
  const toml = textarea ? textarea.value : '';
  if (!toml.trim()) {
    out.append(el('div', { class: 'msg error', text: 'profile TOML is empty' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: 'loading profile…' }));
  const res = await callNative('loadProfile', toml);
  clear(out);
  if (!res || typeof res !== 'object' || res.ok === false) {
    out.append(errorNode('loadProfile', res));
    if (res && typeof res === 'object') out.append(jsonDetails('Raw loadProfile() JSON', res));
    return;
  }
  out.append(el('div', { class: 'msg ok', text: 'profile loaded' }));
  out.append(jsonDetails('Raw loadProfile() JSON', res));
  await Promise.all([refreshProfile(), refreshState()]);
}

async function onPressRun() {
  const out = $('press-output');
  if (!out) return;
  clear(out);
  const controlInput = $('press-control');
  const eventInput = $('press-event');
  const durationInput = $('press-duration');
  const control = controlInput ? controlInput.value.trim() : '';
  const event = eventInput ? eventInput.value : 'press';
  const duration = Number(durationInput ? durationInput.value : '0');
  if (!control) {
    out.append(el('div', { class: 'msg error', text: 'control is required (default: cross)' }));
    return;
  }
  if (!Number.isFinite(duration) || duration < 0) {
    out.append(el('div', { class: 'msg error', text: 'durationMs must be a non-negative number' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: `resolving ${control} ${event} (${duration} ms)…` }));
  const res = await callNative('press', control, event, duration);
  clear(out);
  if (!res || typeof res !== 'object' || res.ok === false) {
    out.append(errorNode('press', res));
    if (res && typeof res === 'object') out.append(jsonDetails('Raw press() JSON', res));
    return;
  }
  const action = res.action && typeof res.action === 'object' ? res.action : {};
  const grid = el('div', { class: 'kv-grid' });
  grid.append(
    kv('control', stringifyValue(res.control ?? control)),
    kv('event', stringifyValue(res.event ?? event)),
    kv('profile', numText(res.profile)),
    kv('action.raw', action.raw === undefined || action.raw === null ? '—' : stringifyValue(action.raw), 'break'),
    kv('action.type', stringifyValue(action.type)),
    kv('action.kind', stringifyValue(action.kind)),
    kv('android_command', res.android_command === undefined || res.android_command === null ? 'none' : stringifyValue(res.android_command), 'break'),
    kv('bridge_command', res.bridge_command === undefined || res.bridge_command === null ? 'none' : stringifyValue(res.bridge_command), 'break'),
    kv('pointer', res.pointer === undefined || res.pointer === null ? 'none' : (typeof res.pointer === 'string' ? res.pointer : safeStringify(res.pointer)), 'break')
  );
  out.append(grid);
  out.append(jsonDetails('Raw press() JSON', res));
}

// ---------------------------------------------------------------------------
// Command console
// ---------------------------------------------------------------------------

async function onCommandSend() {
  const out = $('command-output');
  if (!out) return;
  clear(out);
  const input = $('command-input');
  const text = input ? input.value.trim() : '';
  if (!text) {
    out.append(el('div', { class: 'msg error', text: 'enter a bridge command first (e.g. rumble 0 96 60)' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: `sending command: ${text}` }));
  const res = await callNative('command', text);
  clear(out);
  if (!res || typeof res !== 'object' || res.ok === false) {
    out.append(errorNode('command', res));
    if (res && typeof res === 'object') out.append(jsonDetails('Raw command() JSON', res));
    return;
  }
  const cmd = res.command && typeof res.command === 'object' ? res.command : {};
  const interp = res.interpretation && typeof res.interpretation === 'object' ? res.interpretation : {};
  const grid = el('div', { class: 'kv-grid' });
  grid.append(
    kv('ok', 'true'),
    kv('command.name', stringifyValue(cmd.name)),
    kv('command.duration_ms', cmd.duration_ms === undefined ? '—' : numText(cmd.duration_ms)),
    kv('interpretation.kind', stringifyValue(interp.kind)),
    kv('interpretation.summary', stringifyValue(interp.summary)),
    kv('interpretation.detail', interp.detail === undefined ? '—' : (typeof interp.detail === 'string' ? interp.detail : safeStringify(interp.detail)), 'break'),
    kv('valid_flags', flagHex(res.valid_flags), 'break'),
    kv('wire_hex', res.wire_hex === undefined || res.wire_hex === null || res.wire_hex === '' ? '—' : String(res.wire_hex), 'break'),
    kv('wire_bt_hex', res.wire_bt_hex === undefined || res.wire_bt_hex === null || res.wire_bt_hex === '' ? '—' : String(res.wire_bt_hex), 'break')
  );
  out.append(grid);
  out.append(el('h3', { text: 'Command result JSON' }));
  out.append(preJson(res));
  await refreshState();
}

// ---------------------------------------------------------------------------
// Fixture frame replay + calibration
// ---------------------------------------------------------------------------

function parseHexLines(text) {
  if (typeof text !== 'string') return [];
  const lines = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const clean = trimmed.replace(/\s+/g, '');
    if (clean) lines.push(clean);
  }
  return lines;
}

async function onFrameFeed() {
  const out = $('frame-output');
  if (!out) return;
  clear(out);
  const textarea = $('frame-hex');
  const lines = parseHexLines(textarea ? textarea.value : '');
  if (!lines.length) {
    out.append(el('div', { class: 'msg error', text: 'enter at least one hex frame line' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: `feeding ${lines.length} frame(s)…` }));
  let last = null;
  let okCount = 0;
  let failure = null;
  for (let i = 0; i < lines.length; i++) {
    const res = await callNative('feedFrame', lines[i]);
    if (res && typeof res === 'object' && res.ok !== false) {
      okCount += 1;
      last = res;
    } else {
      failure = { index: i + 1, res: res || { ok: false, error: 'empty response' } };
      break;
    }
  }
  clear(out);
  if (failure) {
    out.append(errorNode(`feedFrame line ${failure.index}`, failure.res));
    if (failure.res && typeof failure.res === 'object') out.append(jsonDetails('Raw feedFrame() error JSON', failure.res));
  }
  if (last) {
    const input = last.input && typeof last.input === 'object' ? last.input : null;
    const physics = last.physics && typeof last.physics === 'object' ? last.physics : null;
    const counts = el('div', { class: 'kv-grid' });
    counts.append(
      kv('frames fed', String(lines.length)),
      kv('succeeded', String(okCount))
    );
    out.append(el('h3', { text: 'Replay result' }), counts);
    const summary = el('div', { class: 'kv-grid' });
    summary.append(
      kv('input.decoder', input ? stringifyValue(input.decoder) : '—'),
      kv('input.model', input ? stringifyValue(input.model) : '—'),
      kv('input.transport', input ? stringifyValue(input.transport) : '—'),
      kv('input.seq', input ? numText(input.seq) : '—'),
      kv('input.buttons', input && Array.isArray(input.buttons) ? (input.buttons.length ? input.buttons.join(', ') : 'none') : '—'),
      kv('input.triggers', input && input.triggers && typeof input.triggers === 'object'
        ? `l2=${fmtSmart(input.triggers.l2, 3)} r2=${fmtSmart(input.triggers.r2, 3)}`
        : '—'),
      kv('physics.tilt', physics ? stringifyValue(physics.tilt) : '—'),
      kv('physics.accel_magnitude_g', physics ? fmtFixed(physics.accel_magnitude_g, 3) : '—'),
      kv('physics.gyro_magnitude_dps', physics ? fmtFixed(physics.gyro_magnitude_dps, 3) : '—'),
      kv('physics.still', physics ? (typeof physics.still === 'boolean' ? String(physics.still) : '—') : '—')
    );
    out.append(summary);
    if (last.input !== undefined) {
      out.append(el('h3', { text: 'Last input' }), preJson(last.input));
    }
    if (last.physics !== undefined) {
      out.append(el('h3', { text: 'Last physics' }), preJson(last.physics));
    }
    out.append(jsonDetails('Raw feedFrame() JSON', last));
  } else if (!failure) {
    out.append(el('div', { class: 'msg error', text: 'no frame result' }));
  }
  await refreshState();
}

async function onCalibrationApply() {
  const out = $('calibration-output');
  if (!out) return;
  clear(out);
  const textarea = $('calibration-hex');
  const clean = (textarea ? textarea.value : '').replace(/\s+/g, '').trim();
  if (!clean) {
    out.append(el('div', { class: 'msg error', text: 'enter calibration hex (feature report 0x05)' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: 'applying calibration…' }));
  const res = await callNative('calibration', clean);
  clear(out);
  if (!res || typeof res !== 'object' || res.ok === false) {
    out.append(errorNode('calibration', res));
    if (res && typeof res === 'object') out.append(jsonDetails('Raw calibration() JSON', res));
  } else {
    out.append(el('div', { class: 'msg ok', text: 'calibration applied' }));
    out.append(preJson(res));
  }
  await refreshState();
}

// ---------------------------------------------------------------------------
// Correlation
// ---------------------------------------------------------------------------

function buildComponentTable(components) {
  if (!components || typeof components !== 'object' || Array.isArray(components)) {
    return el('div', { class: 'msg empty', text: 'no components' });
  }
  const entries = Object.entries(components);
  if (!entries.length) return el('div', { class: 'msg empty', text: 'no components' });
  const headers = ['component', 'r', 'lag_ms', 'pulse_mean', 'baseline_mean'];
  const thead = el('thead', {}, [el('tr', {}, headers.map((h) => el('th', { text: h })))]);
  const tbody = el('tbody', {}, entries.map(([name, stat]) => {
    const s = stat && typeof stat === 'object' ? stat : {};
    return el('tr', {}, [
      el('td', { class: 'mono', text: name }),
      el('td', { text: fmtSmart(s.r, 4) }),
      el('td', { text: numText(s.lag_ms) }),
      el('td', { text: fmtSmart(s.pulse_mean, 4) }),
      el('td', { text: fmtSmart(s.baseline_mean, 4) })
    ]);
  }));
  return el('div', { class: 'table-wrap' }, [el('table', {}, [thead, tbody])]);
}

function buildDerivedAxesTable(derived) {
  if (!derived || typeof derived !== 'object' || Array.isArray(derived)) {
    return el('div', { class: 'msg empty', text: 'no derived axes' });
  }
  const rows = [];
  for (const [axis, comparison] of Object.entries(derived)) {
    if (comparison && typeof comparison === 'object' && !Array.isArray(comparison)) {
      for (const [other, stat] of Object.entries(comparison)) {
        if (stat && typeof stat === 'object') rows.push([axis, other, stat.r, stat.lag_ms]);
        else rows.push([axis, other, stat, undefined]);
      }
    } else {
      rows.push([axis, '—', comparison, undefined]);
    }
  }
  if (!rows.length) return el('div', { class: 'msg empty', text: 'no derived axes' });
  const thead = el('thead', {}, [
    el('tr', {}, ['axis', 'vs', 'r', 'lag_ms'].map((h) => el('th', { text: h })))
  ]);
  const tbody = el('tbody', {}, rows.map(([axis, other, r, lag]) => el('tr', {}, [
    el('td', { class: 'mono', text: String(axis) }),
    el('td', { class: 'mono', text: String(other) }),
    el('td', { text: fmtSmart(r, 4) }),
    el('td', { text: numText(lag) })
  ])));
  return el('div', { class: 'table-wrap' }, [el('table', {}, [thead, tbody])]);
}

function renderCorrelationReport(host, report) {
  host.append(el('div', { class: 'chips' }, [
    el('span', { class: 'badge source', text: `source: ${stringifyValue(report.source)}` }),
    el('span', { class: 'badge', text: `schema: ${stringifyValue(report.schema)}` })
  ]));

  host.append(el('h3', { text: 'Rumble schedule' }));
  const rumble = report.rumble && typeof report.rumble === 'object' ? report.rumble : null;
  if (rumble) {
    const grid = el('div', { class: 'kv-grid' });
    for (const [k, v] of Object.entries(rumble)) {
      grid.append(kv(k, v !== null && typeof v === 'object' ? JSON.stringify(v) : stringifyValue(v)));
    }
    host.append(grid);
  } else {
    host.append(el('div', { class: 'msg empty', text: 'no rumble settings' }));
  }

  host.append(el('h3', { text: 'Motion components' }));
  const motion = report.motion && typeof report.motion === 'object' ? report.motion : null;
  if (motion) {
    host.append(el('div', { class: 'kv-grid' }, [kv('motion.samples', numText(motion.samples))]));
    host.append(buildComponentTable(motion.components));
  } else {
    host.append(el('div', { class: 'msg empty', text: 'no motion data' }));
  }

  host.append(el('h3', { text: 'Audio components' }));
  const audio = report.audio && typeof report.audio === 'object' ? report.audio : null;
  if (audio) {
    const grid = el('div', { class: 'kv-grid' });
    grid.append(
      kv('audio.via', stringifyValue(audio.via)),
      kv('audio.media', stringifyValue(audio.media)),
      kv('audio.sample_rate', numText(audio.sample_rate)),
      kv('audio.frames', numText(audio.frames)),
      kv('audio.stereo_balance', fmtSmart(audio.stereo_balance, 4))
    );
    host.append(grid);
    host.append(buildComponentTable(audio.components));
  } else {
    host.append(el('div', { class: 'msg empty', text: 'no audio data' }));
  }

  host.append(el('h3', { text: 'Derived axes' }));
  host.append(buildDerivedAxesTable(report.derived_axes));

  host.append(el('h3', { text: 'Notes' }));
  if (Array.isArray(report.notes) && report.notes.length) {
    const ul = el('ul', { class: 'list' });
    for (const note of report.notes) {
      ul.append(el('li', { text: typeof note === 'string' ? note : safeStringify(note) }));
    }
    host.append(ul);
  } else if (typeof report.notes === 'string' && report.notes) {
    host.append(el('div', { class: 'msg info', text: report.notes }));
  } else {
    host.append(el('div', { class: 'msg empty', text: 'no notes' }));
  }

  host.append(jsonDetails('Raw correlation report JSON', report));
}

function renderCorrelation() {
  const host = $('correlation-output');
  if (!host) return;
  clear(host);
  let report = store.lastCorrelationResult && typeof store.lastCorrelationResult === 'object' && store.lastCorrelationResult.ok !== false
    ? store.lastCorrelationResult
    : null;
  const correlationError = store.lastCorrelationError;
  if (!report && store.lastState && store.lastState.correlation && typeof store.lastState.correlation === 'object') {
    report = store.lastState.correlation;
  }
  if (correlationError) host.append(errorNode('correlation', correlationError));
  if (!report) {
    host.append(el('div', { class: 'msg empty', text: 'no correlation report yet' }));
    return;
  }
  renderCorrelationReport(host, report);
}

async function refreshCorrelation() {
  const res = await callNative('correlation');
  if (res === null) {
    store.lastCorrelationResult = null;
    store.lastCorrelationError = null;
  } else if (res && typeof res === 'object' && res.ok !== false) {
    store.lastCorrelationResult = res;
    store.lastCorrelationError = null;
  } else {
    store.lastCorrelationResult = null;
    store.lastCorrelationError = res || { ok: false, error: 'correlation returned no data' };
  }
  renderCorrelation();
}

async function onMeasureDemo() {
  const actionOut = $('correlation-action-output');
  if (!actionOut) return;
  clear(actionOut);
  actionOut.append(el('div', { class: 'msg info', text: 'running measureDemo()…' }));
  const res = await callNative('measureDemo');
  clear(actionOut);
  if (!res || typeof res !== 'object' || res.ok === false) {
    actionOut.append(errorNode('measureDemo', res));
    if (res && typeof res === 'object') actionOut.append(jsonDetails('Raw measureDemo() JSON', res));
    return;
  }
  store.lastCorrelationResult = res;
  store.lastCorrelationError = null;
  renderCorrelation();
  actionOut.append(el('div', { class: 'msg ok', text: 'measureDemo produced a correlation report' }));
  actionOut.append(jsonDetails('Measured demo report', res));
  const setRes = await callNative('setCorrelation', JSON.stringify(res));
  if (!setRes || typeof setRes !== 'object' || setRes.ok === false) {
    actionOut.append(errorNode('setCorrelation', setRes));
  } else {
    actionOut.append(el('div', { class: 'msg ok', text: `setCorrelation: ${safeStringify(setRes)}` }));
  }
  await Promise.all([refreshCorrelation(), refreshState()]);
  const refreshedHasReport = (store.lastCorrelationResult && typeof store.lastCorrelationResult === 'object' && store.lastCorrelationResult.ok !== false) ||
    (store.lastState && store.lastState.correlation && typeof store.lastState.correlation === 'object');
  if (!refreshedHasReport) {
    store.lastCorrelationResult = res;
    renderCorrelation();
  }
}

async function onSetCorrelation() {
  const out = $('correlation-action-output');
  if (!out) return;
  clear(out);
  const textarea = $('correlation-json');
  const text = textarea ? textarea.value.trim() : '';
  if (!text) {
    out.append(el('div', { class: 'msg error', text: 'paste a correlation report JSON first' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: 'setting correlation report…' }));
  const res = await callNative('setCorrelation', text);
  clear(out);
  if (!res || typeof res !== 'object' || res.ok === false) {
    out.append(errorNode('setCorrelation', res));
    if (res && typeof res === 'object') out.append(jsonDetails('Raw setCorrelation() JSON', res));
    return;
  }
  out.append(el('div', { class: 'msg ok', text: 'correlation report set' }));
  out.append(jsonDetails('Raw setCorrelation() JSON', res));
  await Promise.all([refreshCorrelation(), refreshState()]);
}

// ---------------------------------------------------------------------------
// Host sync
// ---------------------------------------------------------------------------

function renderHostState() {
  const host = $('host-state-output');
  if (!host) return;
  clear(host);
  if (store.lastStateError) {
    host.append(errorNode('state', store.lastStateError));
    return;
  }
  if (!store.lastState) {
    host.append(el('div', { class: 'msg empty', text: 'no host state yet' }));
    return;
  }
  const hs = store.lastState.host_state;
  if (hs === null || hs === undefined) {
    host.append(el('div', { class: 'msg empty', text: 'host_state: none (sync a host bridge to populate)' }));
    return;
  }
  host.append(el('div', { class: 'msg ok', text: 'host_state populated' }));
  if (typeof hs === 'object') host.append(preJson(hs));
  else host.append(el('pre', { text: stringifyValue(hs) }));
}

async function onSyncHost() {
  const out = $('sync-output');
  if (!out) return;
  clear(out);
  const input = $('sync-url');
  const url = input ? input.value.trim() : '';
  if (!url) {
    out.append(el('div', { class: 'msg error', text: 'enter a host bridge URL (e.g. http://10.0.2.2:5189)' }));
    return;
  }
  out.append(el('div', { class: 'msg info', text: `syncing host state from ${url}…` }));
  const res = await callNative('syncHost', url);
  clear(out);
  if (!res || typeof res !== 'object' || res.ok === false) {
    out.append(errorNode('syncHost', res));
    if (res && typeof res === 'object') out.append(jsonDetails('Raw syncHost() JSON', res));
  } else {
    out.append(el('div', { class: 'msg ok', text: `syncHost ok for ${url}` }));
    out.append(preJson(res));
  }
  await refreshState();
}

// ---------------------------------------------------------------------------
// Refresh orchestration + wiring
// ---------------------------------------------------------------------------

function renderStateDerived() {
  renderPhysics();
  renderForce();
  renderTouchpad();
  renderHostState();
  renderComponents();
  renderProfileSummary();
  renderCorrelation();
}

async function safeRefresh(fn, label) {
  try {
    await fn();
  } catch (err) {
    console.error(label, err);
  }
}

async function refreshAll() {
  checkNativeBanner();
  await Promise.allSettled([
    safeRefresh(refreshStatus, 'status'),
    safeRefresh(refreshState, 'state'),
    safeRefresh(refreshComponents, 'components'),
    safeRefresh(refreshProfile, 'profile'),
    safeRefresh(refreshCorrelation, 'correlation')
  ]);
}

function bindClick(id, handler, outputId, label) {
  const node = $(id);
  if (!node) return;
  node.addEventListener('click', (ev) => {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    Promise.resolve()
      .then(() => handler(ev))
      .catch((err) => {
        const message = `${label || id} failed: ${err && err.message ? err.message : String(err)}`;
        const out = outputId ? $(outputId) : null;
        if (out) {
          out.append(el('div', { class: 'msg error', text: message }));
        }
        console.error(id, err);
      });
  });
}

function initControls() {
  const frameHex = $('frame-hex');
  if (frameHex) frameHex.value = FRAME_PRESETS.rest;
  const preset = $('frame-preset');
  if (preset) {
    preset.value = 'rest';
    preset.addEventListener('change', () => {
      const key = preset.value;
      if (frameHex && Object.prototype.hasOwnProperty.call(FRAME_PRESETS, key)) {
        frameHex.value = FRAME_PRESETS[key];
      }
    });
  }
  const calibrationHex = $('calibration-hex');
  if (calibrationHex) calibrationHex.value = CALIBRATION_HEX;
  const profileText = $('load-profile-text');
  if (profileText && !profileText.value.trim()) profileText.value = DEFAULT_PROFILE_TOML;

  bindClick('refresh-all', refreshAll, null, 'refresh');
  bindClick('command-send', onCommandSend, 'command-output', 'command');
  bindClick('frame-feed', onFrameFeed, 'frame-output', 'frame feed');
  bindClick('calibration-apply', onCalibrationApply, 'calibration-output', 'calibration');
  bindClick('load-profile', onLoadProfile, 'load-profile-output', 'load profile');
  bindClick('press-run', onPressRun, 'press-output', 'press');
  bindClick('measure-demo', onMeasureDemo, 'correlation-action-output', 'measure demo');
  bindClick('correlation-set', onSetCorrelation, 'correlation-action-output', 'set correlation');
  bindClick('sync-host', onSyncHost, 'sync-output', 'sync host');

  const commandInput = $('command-input');
  if (commandInput) {
    commandInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        onCommandSend().catch((err) => {
          const out = $('command-output');
          if (out) out.append(el('div', { class: 'msg error', text: `command failed: ${err && err.message ? err.message : String(err)}` }));
          console.error(err);
        });
      }
    });
  }
}

function init() {
  initControls();
  checkNativeBanner();
  refreshAll();
}

window.__rosebuttonBridge = {
  callNative,
  refresh: refreshAll,
  refreshAll,
  refreshStatus,
  refreshState,
  refreshComponents,
  refreshProfile,
  refreshCorrelation,
  renderStateDerived,
  renderCorrelation,
  showNativeUnavailable,
  store,
  FRAME_PRESETS,
  CALIBRATION_HEX
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
