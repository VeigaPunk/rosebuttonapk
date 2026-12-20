// Host DualSense hidraw discovery and plain Node fs I/O, feature 0x05 via python3 ioctl,
// fixture replay. Never opens or writes to non-Sony HID devices.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	asBytes,
	fromHex,
	parseCalibration,
	parseFixtureText,
	parseWireInput,
	PID_DUALSENSE,
	PID_DUALSENSE_EDGE,
	SONY_VENDOR_ID,
} from "./reports.mjs";

export const SONY_PRODUCT_IDS = Object.freeze([PID_DUALSENSE, PID_DUALSENSE_EDGE]);
const SONY_PRODUCT_SET = new Set(SONY_PRODUCT_IDS);

export const HIDIOCGFEATURE_41 = 0xc0294807;
const O_NONBLOCK = 0o4000;

const FEATURE_SCRIPT = `import fcntl, os, sys
path = sys.argv[1]
fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
try:
    buf = bytearray(41)
    buf[0] = 0x05
    ret = fcntl.ioctl(fd, ${HIDIOCGFEATURE_41}, buf, True)
    if ret != 41:
        sys.stderr.write("HIDIOCGFEATURE(41) returned %d\\n" % ret)
        sys.exit(3)
    sys.stdout.write(bytes(buf).hex())
finally:
    os.close(fd)
`;

/** Parse HID_ID/HID_NAME/HID_PHYS from `/sys/class/hidraw/hidrawN/device/uevent`. */
export function parseHidrawIdentity(uevent) {
	const m = /^HID_ID=([0-9a-fA-F]{4}):([0-9a-fA-F]{1,8}):([0-9a-fA-F]{1,8})\s*$/m.exec(uevent);
	if (!m) return null;
	const bus = Number.parseInt(m[1], 16);
	const vendorId = Number.parseInt(m[2], 16);
	const productId = Number.parseInt(m[3], 16);
	const name = /^HID_NAME=(.*)$/m.exec(uevent)?.[1]?.trim();
	const phys = /^HID_PHYS=(.*)$/m.exec(uevent)?.[1]?.trim() ?? "";
	if (vendorId !== SONY_VENDOR_ID || !SONY_PRODUCT_SET.has(productId)) return null;
	let transport = null;
	if (bus === 0x0003) transport = "usb";
	else if (bus === 0x0005) transport = "bt";
	else if (/^bluetooth/i.test(phys)) transport = "bt";
	else if (/^usb/i.test(phys)) transport = "usb";
	if (transport === null) return null;
	return {
		vendorId,
		productId,
		transport,
		model: productId === PID_DUALSENSE_EDGE ? "dualsense-edge" : "dualsense",
		...(name ? { name } : {}),
	};
}

function byIdAliases(byIdDir) {
	const map = new Map();
	let entries;
	try {
		entries = fs.readdirSync(byIdDir).sort();
	} catch {
		return map;
	}
	for (const entry of entries) {
		if (!entry.includes("hidraw")) continue;
		const full = path.join(byIdDir, entry);
		try {
			const real = fs.realpathSync(full);
			const node = path.basename(real);
			if (!map.has(node)) map.set(node, full);
		} catch {
			// ignore broken aliases
		}
	}
	return map;
}

/** Discover Sony 054c:0ce6/0df2 hidraw nodes under /sys/class/hidraw. */
export function discoverSonyDevices({
	sysfsDir = "/sys/class/hidraw",
	devDir = "/dev",
	byIdDir = "/dev/input/by-id",
} = {}) {
	let entries;
	try {
		entries = fs.readdirSync(sysfsDir);
	} catch {
		return [];
	}
	const aliases = byIdAliases(byIdDir);
	const found = [];
	for (const entry of entries) {
		if (!/^hidraw\d+$/.test(entry)) continue;
		const ueventPath = path.join(sysfsDir, entry, "device", "uevent");
		let uevent;
		try {
			uevent = fs.readFileSync(ueventPath, "utf8");
		} catch {
			continue;
		}
		const identity = parseHidrawIdentity(uevent);
		if (!identity) continue;
		const nodePath = path.join(devDir, entry);
		found.push({
			node: entry,
			path: aliases.get(entry) ?? nodePath,
			hidrawPath: nodePath,
			...identity,
		});
	}
	const index = (node) => Number(node.replace(/^hidraw/, "")) || 0;
	found.sort((a, b) => {
		const ta = a.transport === "usb" ? 0 : 1;
		const tb = b.transport === "usb" ? 0 : 1;
		if (ta !== tb) return ta - tb;
		const ia = index(a.node);
		const ib = index(b.node);
		if (ia !== ib) return ia - ib;
		return a.path.localeCompare(b.path);
	});
	return found;
}

/** Resolve sysfs identity for a hidraw device path (following by-id symlinks). */
export function identifyDevicePath(devicePath, { sysfsDir = "/sys/class/hidraw" } = {}) {
	let real;
	try {
		real = fs.realpathSync(devicePath);
	} catch {
		return null;
	}
	const node = path.basename(real);
	if (!/^hidraw\d+$/.test(node)) return null;
	let uevent;
	try {
		uevent = fs.readFileSync(path.join(sysfsDir, node, "device", "uevent"), "utf8");
	} catch {
		return null;
	}
	const identity = parseHidrawIdentity(uevent);
	if (!identity) return null;
	return { node, path: devicePath, realPath: real, ...identity };
}

/** Return identity or throw; guards every live hidraw access against non-Sony devices. */
export function verifySonyDevicePath(devicePath, options = {}) {
	const identity = identifyDevicePath(devicePath, options);
	if (!identity) {
		throw new Error(`refusing to access non-Sony device: ${devicePath}`);
	}
	return identity;
}

/** Read feature report 0x05 via python3 fcntl ioctl; only Sony devices are opened. */
export function readFeature05(devicePath, { pythonBin = "python3", sysfsDir } = {}) {
	const identity = verifySonyDevicePath(devicePath, sysfsDir ? { sysfsDir } : {});
	const res = spawnSync(pythonBin, ["-c", FEATURE_SCRIPT, devicePath], { encoding: "utf8" });
	if (res.error) {
		if (res.error.code === "ENOENT") throw new Error("python3 not found; cannot read feature 0x05");
		throw new Error(`feature 0x05 read failed: ${res.error.message}`);
	}
	if (res.status !== 0) {
		throw new Error(`feature 0x05 read failed: ${(res.stderr ?? "").trim() || `exit ${res.status}`}`);
	}
	const bytes = fromHex((res.stdout ?? "").trim(), "feature 0x05");
	if (bytes.length !== 41) throw new Error(`feature 0x05 read returned ${bytes.length} bytes, expected 41`);
	// USB feature report 0x05 has no CRC (bytes 37..40 are unknown padding; the kernel validates
	// CRC only over Bluetooth). Normalize known-USB padding so parseCalibration validates the
	// Bluetooth CRC tail without misreading USB padding.
	if (identity.transport === "usb") {
		for (let index = 37; index < 41; index++) bytes[index] = 0;
	}
	parseCalibration(bytes);
	return bytes;
}

/** Write an output report (USB 48 B frame including id 0x02) to a Sony hidraw node. */
export function writeOutputFrame(devicePath, frame, { sysfsDir } = {}) {
	const identity = verifySonyDevicePath(devicePath, sysfsDir ? { sysfsDir } : {});
	const bytes = asBytes(frame, "output frame");
	if (bytes.length < 48 || bytes.length > 63) {
		throw new Error(`output frame must be 48..63 bytes, got ${bytes.length}`);
	}
	if (bytes[0] !== 0x02) {
		throw new Error(`output frame report id must be 0x02, got 0x${bytes[0].toString(16)}`);
	}
	const fd = fs.openSync(devicePath, fs.constants.O_RDWR);
	try {
		let written = 0;
		while (written < bytes.length) {
			written += fs.writeSync(fd, bytes, written, bytes.length - written);
		}
	} finally {
		fs.closeSync(fd);
	}
	return { path: devicePath, bytes: bytes.length, identity };
}

/** Read one non-blocking input report from a Sony hidraw node; returns null on EAGAIN. */
export function readHidrawOnce(devicePath, { sysfsDir, bufferSize = 128 } = {}) {
	verifySonyDevicePath(devicePath, sysfsDir ? { sysfsDir } : {});
	const fd = fs.openSync(devicePath, fs.constants.O_RDONLY | O_NONBLOCK);
	try {
		const buf = Buffer.alloc(bufferSize);
		try {
			const n = fs.readSync(fd, buf, 0, bufferSize, null);
			if (n <= 0) return null;
			return new Uint8Array(buf.subarray(0, n));
		} catch (error) {
			if (error.code === "EAGAIN" || error.code === "EWOULDBLOCK") return null;
			throw error;
		}
	} finally {
		fs.closeSync(fd);
	}
}

/** Polling live hidraw reader for the bridge server; only Sony nodes are opened. */
export class LiveHidrawReader {
	constructor(devicePath, { onFrame, onError, intervalMs = 4, sysfsDir } = {}) {
		this.devicePath = devicePath;
		this.onFrame = onFrame;
		this.onError = onError;
		this.intervalMs = intervalMs;
		this.sysfsDir = sysfsDir;
		this.timer = null;
		this.fd = null;
	}

	start() {
		if (this.timer) return;
		verifySonyDevicePath(this.devicePath, this.sysfsDir ? { sysfsDir: this.sysfsDir } : {});
		this.fd = fs.openSync(this.devicePath, fs.constants.O_RDONLY | O_NONBLOCK);
		const buf = Buffer.alloc(128);
		this.timer = setInterval(() => {
			try {
				const n = fs.readSync(this.fd, buf, 0, buf.length, null);
				if (n > 0) {
					try {
						const wire = new Uint8Array(buf.subarray(0, n));
						parseWireInput(wire);
						this.onFrame?.(wire);
					} catch (error) {
						this.onError?.(error);
					}
				}
			} catch (error) {
				if (error.code !== "EAGAIN" && error.code !== "EWOULDBLOCK") this.onError?.(error);
			}
		}, this.intervalMs);
		this.timer.unref?.();
	}

	stop() {
		clearInterval(this.timer);
		this.timer = null;
		if (this.fd !== null) {
			try {
				fs.closeSync(this.fd);
			} catch {
				// ignore
			}
			this.fd = null;
		}
	}
}

/** Replays fixture hex lines (one wire report per line: 64/78/10 bytes). */
export class FixtureReplay {
	constructor(fileOrText, { isText = false, label = "fixture" } = {}) {
		let text;
		if (isText) text = String(fileOrText);
		else {
			try {
				text = fs.readFileSync(fileOrText, "utf8");
			} catch (error) {
				throw new Error(`fixture ${fileOrText} is not readable: ${error.code ?? error.message}`);
			}
			label = fileOrText;
		}
		this.label = label;
		this.wires = parseFixtureText(text, label);
		this.index = 0;
	}

	get length() {
		return this.wires.length;
	}

	next() {
		if (this.wires.length === 0) return null;
		const wire = this.wires[this.index % this.wires.length];
		this.index = (this.index + 1) % this.wires.length;
		return wire;
	}

	reset() {
		this.index = 0;
	}

	all() {
		return this.wires;
	}
}

export { PID_DUALSENSE, PID_DUALSENSE_EDGE, SONY_VENDOR_ID };
