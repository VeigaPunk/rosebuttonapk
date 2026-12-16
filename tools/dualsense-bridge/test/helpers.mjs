import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const FIXTURES_DIR = path.join(REPO_ROOT, "fixtures");
export const BRIDGE_DIR = fileURLToPath(new URL("../", import.meta.url));
export const BIN_PATH = path.join(BRIDGE_DIR, "bin", "rosebutton-dualsense-bridge.mjs");

export function fixture(name) {
	return path.join(FIXTURES_DIR, name);
}

export function scratchRoot() {
	const root = path.join(process.env.RBAPK_TMP || "/fast/scratch/rosebuttonapk/tmp", "bridge-tool-tests");
	fs.mkdirSync(root, { recursive: true });
	return root;
}

export function scratchDir(prefix = "case-") {
	return fs.mkdtempSync(path.join(scratchRoot(), prefix));
}

export function runCli(args, options = {}) {
	return spawnSync(process.execPath, [BIN_PATH, ...args], {
		encoding: "utf8",
		...options,
	});
}

export function hasAft() {
	if (fs.existsSync("/home/vgpnk/.local/bin/aft")) return true;
	const res = spawnSync("aft", ["--version"], { encoding: "utf8" });
	return !res.error && res.status === 0;
}

export function hasFfmpeg() {
	const res = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
	return !res.error && res.status === 0;
}

const GUID_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

/**
 * Build a RIFF/WAVE buffer from stereo Float32 planes.
 * options: {left, right, sampleRate=48000, bits=16, format="pcm"|"f32", extensible=false, channels=2}
 */
export function buildWav({
	left,
	right,
	sampleRate = 48000,
	bits = 16,
	format = "pcm",
	extensible = false,
	channels = 2,
}) {
	const frames = left.length;
	const bytesPerSample = bits / 8;
	const blockAlign = channels * bytesPerSample;
	const dataSize = frames * blockAlign;
	const data = Buffer.alloc(dataSize);
	const clamp = (v) => Math.max(-1, Math.min(1, v));
	let p = 0;
	for (let i = 0; i < frames; i++) {
		const samples = channels === 2 ? [left[i], right[i]] : [left[i]];
		for (const raw of samples) {
			const v = clamp(raw);
			if (format === "f32") {
				data.writeFloatLE(v, p);
				p += 4;
			} else if (bits === 16) {
				data.writeInt16LE(Math.round(v * 32767), p);
				p += 2;
			} else if (bits === 24) {
				let n = Math.round(v * 8388607);
				if (n < 0) n += 0x1000000;
				data[p] = n & 0xff;
				data[p + 1] = (n >> 8) & 0xff;
				data[p + 2] = (n >> 16) & 0xff;
				p += 3;
			} else if (bits === 32) {
				data.writeInt32LE(Math.round(v * 2147483647), p);
				p += 4;
			}
		}
	}
	const formatTag = format === "f32" ? 3 : 1;
	const fmtBodySize = extensible ? 40 : 16;
	const fmt = Buffer.alloc(8 + fmtBodySize);
	fmt.write("fmt ", 0, "latin1");
	fmt.writeUInt32LE(fmtBodySize, 4);
	fmt.writeUInt16LE(extensible ? 0xfffe : formatTag, 8);
	fmt.writeUInt16LE(channels, 10);
	fmt.writeUInt32LE(sampleRate, 12);
	fmt.writeUInt32LE(sampleRate * blockAlign, 16);
	fmt.writeUInt16LE(blockAlign, 20);
	fmt.writeUInt16LE(bits, 22);
	if (extensible) {
		fmt.writeUInt16LE(22, 24);
		fmt.writeUInt16LE(bits, 26);
		fmt.writeUInt32LE(channels === 2 ? 3 : 4, 28);
		fmt.writeUInt32LE(formatTag, 32);
		for (let i = 0; i < GUID_TAIL.length; i++) fmt[36 + i] = GUID_TAIL[i];
	}
	const dataChunk = Buffer.alloc(8 + dataSize + (dataSize & 1));
	dataChunk.write("data", 0, "latin1");
	dataChunk.writeUInt32LE(dataSize, 4);
	data.copy(dataChunk, 8);
	const bodySize = 4 + fmt.length + dataChunk.length;
	const out = Buffer.alloc(8 + bodySize);
	out.write("RIFF", 0, "latin1");
	out.writeUInt32LE(bodySize, 4);
	out.write("WAVE", 8, "latin1");
	fmt.copy(out, 12);
	dataChunk.copy(out, 12 + fmt.length);
	return out;
}

export function writeWavFile(file, options) {
	const buf = buildWav(options);
	fs.writeFileSync(file, buf);
	return buf;
}

/** Write a stereo PCM16 48 kHz WAV whose tone amplitude follows a rumble on/off schedule. */
export function writePulseWav(file, { left = 200, right = 120, cycles = 1, on_ms = 300, off_ms = 300, sampleRate = 48000 } = {}) {
	const totalMs = cycles * (on_ms + off_ms);
	const frames = Math.round((totalMs / 1000) * sampleRate);
	const l = new Float32Array(frames);
	const r = new Float32Array(frames);
	const ampL = 0.3 * (left / 255);
	const ampR = 0.2 * (right / 255);
	const period = on_ms + off_ms;
	for (let i = 0; i < frames; i++) {
		const tMs = (i / sampleRate) * 1000;
		const on = ((tMs % period) + period) % period < on_ms ? 1 : 0;
		const ts = i / sampleRate;
		l[i] = on * ampL * Math.sin(2 * Math.PI * 120 * ts);
		r[i] = on * ampR * Math.sin(2 * Math.PI * 160 * ts);
	}
	return writeWavFile(file, { left: l, right: r, sampleRate, bits: 16, format: "pcm" });
}
