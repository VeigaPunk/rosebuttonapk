// Bridge state rosebutton.bridge.v1: input, physics rolling window, force, touchpad, components,
// profile summary, correlation and host_state.
import { decodeInputReport, decodeInputWire, parseCalibration, toHex } from "./reports.mjs";
import { clampWindow, computePhysics, RollingWindow, sampleFromInput } from "./physics.mjs";
import { ForceState } from "./force.mjs";
import { isUsableInput } from "./spatial.mjs";
import { parseCommand } from "./commands.mjs";
import { defaultProfile, ProfileSession, profileSummary } from "./profile.mjs";

export const BRIDGE_SCHEMA = "rosebutton.bridge.v1";
export const BRIDGE_VERSION = "0.1.0";
const MAX_RAW_FRAMES = 512;
const RAW_FRAME_TTL_MS = 30_000;

export const COMPONENT_DEFINITIONS = Object.freeze([
	{
		id: "motion",
		provides: ["accelerometer", "gyroscope", "derived_axes"],
		replaces: ["hw.accelerometer=no", "hw.gyroscope=no", "android.hardware.sensor.accelerometer", "android.hardware.sensor.gyroscope"],
	},
	{
		id: "force",
		provides: ["rumble", "adaptive_triggers", "haptic_power", "lightbar", "player_leds", "audio_path", "audio_volume", "audio_preamp"],
		replaces: ["no rumble motor", "no adaptive trigger effects", "no lightbar", "no audio output routing"],
	},
	{
		id: "audio",
		provides: ["stereo_audio_extraction", "stereo_channel_envelopes", "aft_correlation"],
		replaces: ["hw.audioInput=no", "hw.audioOutput=no", "android.hardware.microphone"],
	},
	{
		id: "touchpad",
		provides: ["touchpad_contacts", "touchpad_click", "pointer_motion"],
		replaces: ["no DualSense touchpad device", "no gamepad/joystick"],
	},
	{
		id: "commands",
		provides: ["strict_bridge_command_grammar", "force_output_frames"],
		replaces: ["no gamepad/controller interface"],
	},
	{
		id: "profile",
		provides: ["omegag_android_profile", "long_press", "touchpad_pointer", "stick_mouse", "scroll", "gyro_mouse"],
		replaces: ["hw.dPad=no", "hw.mainKeys=no", "no gamepad device"],
	},
]);

export function listComponents({ audioAvailable = true } = {}) {
	return COMPONENT_DEFINITIONS.map((c) => ({
		...c,
		provides: [...c.provides],
		replaces: [...c.replaces],
		available: c.id === "audio" ? Boolean(audioAvailable) : true,
	}));
}

export class BridgeState {
	constructor({ windowMs = 200, calibration = null, profile = null, audioAvailable = true } = {}) {
		this.windowMs = clampWindow(windowMs);
		this.calibration = calibration;
		this.window = new RollingWindow({ windowMs });
		this.force = new ForceState();
		this.profile = profile ?? defaultProfile();
		this.profileSession = new ProfileSession(this.profile);
		this.input = null;
		this.physics = null;
		this.rawFrames = [];
		this.touchpad = { contacts: [], click: false };
		this.correlation = null;
		this.hostState = null;
		this.updatedMs = Date.now();
		this.audioAvailable = audioAvailable;
		this.listeners = new Set();
	}

	onUpdate(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	_emit() {
		this.updatedMs = Date.now();
		for (const listener of this.listeners) {
			try {
				listener(this);
			} catch {
				// listeners must not break state updates
			}
		}
	}

	_pruneRawFrames(now = Date.now()) {
		while (this.rawFrames.length > MAX_RAW_FRAMES) this.rawFrames.shift();
		const cutoff = now - RAW_FRAME_TTL_MS;
		while (this.rawFrames.length > 0 && this.rawFrames[0].atMs < cutoff) this.rawFrames.shift();
	}

	setCalibration(input) {
		const calibration = parseCalibration(input);
		this.calibration = calibration;
		// Rebuild the rolling window from bounded raw frames so samples calibrated with the old
		// unit never mix with the new one (matches BridgeRuntime.applyCalibrationLocked), drop
		// raw frames older than the 30 s TTL, and refresh the exposed input from the replayed
		// frame so /state.input is decoded under the new calibration.
		const now = Date.now();
		this._pruneRawFrames(now);
		this.window.clear();
		this.physics = null;
		let lastReplayed = null;
		for (const frame of this.rawFrames) {
			if (frame.atMs < now - RAW_FRAME_TTL_MS) continue;
			try {
				const decoded = decodeInputWire(frame.wire, { calibration, productId: frame.productId });
				if (!isUsableInput(decoded)) continue;
				const sample = sampleFromInput(decoded);
				if (sample) {
					this.window.add(sample);
					lastReplayed = decoded;
				}
			} catch {
				// frame no longer decodes under the new calibration
			}
		}
		this.input = lastReplayed;
		if (this.window.count > 0) this.physics = this.window.physics(this.windowMs);
		this._emit();
		return this.calibration;
	}

	setProfile(profile) {
		this.profile = profile;
		this.profileSession = new ProfileSession(profile);
		this._emit();
	}

	_applyInput(input, raw = null) {
		this.input = input;
		// Zero-timestamp / simple / audio-variant frames carry no usable IMU sample: Kotlin
		// BridgeRuntime skips adding them to the physics window and raw-frame ring.
		const usable = isUsableInput(input);
		const sample = usable ? sampleFromInput(input) : null;
		if (sample) {
			this.window.add(sample);
			if (raw) {
				this.rawFrames.push({ wire: raw.wire, productId: raw.productId, atMs: Date.now() });
				this._pruneRawFrames();
			}
			this.physics = this.window.physics(this.windowMs);
		} else if (this.window.count > 0) {
			this.physics = this.window.physics(this.windowMs);
		} else {
			this.physics = null;
		}
		this.touchpad = {
			contacts: input.touch ? input.touch.map((t) => ({ ...t })) : [],
			click: Boolean(input.touchpad_click),
		};
		this._emit();
		return { input, physics: this.physics };
	}

	ingestWire(wire, { productId } = {}) {
		const input = decodeInputWire(wire, { calibration: this.calibration, productId });
		return this._applyInput(input, { wire: Uint8Array.from(wire), productId });
	}

	ingestReport(reportId, payload, { productId } = {}) {
		const input = decodeInputReport(reportId, payload, { calibration: this.calibration, productId });
		const wire = Uint8Array.of(reportId & 0xff, ...payload);
		return this._applyInput(input, { wire, productId });
	}

	applyCommand(line) {
		const parsed = parseCommand(line);
		if (!parsed.ok) return parsed;
		const result = this.force.applyCommand(parsed);
		this._emit();
		return result;
	}

	setCorrelation(report) {
		this.correlation = report;
		this._emit();
		return report;
	}

	setHostState(state) {
		this.hostState = state;
		this._emit();
		return state;
	}

	components() {
		return listComponents({ audioAvailable: this.audioAvailable });
	}

	snapshot() {
		return {
			schema: BRIDGE_SCHEMA,
			updated_ms: this.updatedMs,
			input: this.input,
			physics: this.physics,
			force: this.force.view(),
			touchpad: { contacts: this.touchpad.contacts.map((c) => ({ ...c })), click: this.touchpad.click },
			components: this.components(),
			profile: profileSummary(this.profile, this.profileSession.active),
			correlation: this.correlation,
			host_state: this.hostState,
		};
	}
}

export { computePhysics, toHex };
