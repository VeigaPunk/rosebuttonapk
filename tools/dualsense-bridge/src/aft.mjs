// AFT CLI integration, strict WAV/RIFF PCM parser, ffmpeg f32le stereo fallback.
// Normative source: CONTRACT.md §2 "AFT integration (host tool)" + recon ProbeAftAudio.md.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export const DEFAULT_AFT_BIN = "/home/vgpnk/.local/bin/aft";
export const DEFAULT_TMP_ROOT = "/fast/scratch/rosebuttonapk/tmp";

export const AFT_EXIT = Object.freeze({
	OK: 0,
	FAILURE: 1,
	USAGE: 2,
	INACTIVE: 3,
	PLAYER_START: 4,
	MISSING_DEPENDENCY: 5,
	MEDIA_NOT_FOUND: 6,
	BUSY: 75,
});

export class AftError extends Error {
	constructor(code, message, { exitCode = null, stderr = "", stdout = "" } = {}) {
		super(message);
		this.name = "AftError";
		this.code = code;
		this.exitCode = exitCode;
		this.stderr = stderr;
		this.stdout = stdout;
	}
}

export class WavError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "WavError";
		this.code = code;
	}
}

function resolveAftBin(aftBin) {
	if (aftBin) return aftBin;
	if (process.env.AFT_BIN) return process.env.AFT_BIN;
	if (fs.existsSync(DEFAULT_AFT_BIN)) return DEFAULT_AFT_BIN;
	return "aft";
}

/** Run `aft status --json`; inactive (rc 3) is a normal state, not an error. */
export function aftStatus({ aftBin } = {}) {
	const bin = resolveAftBin(aftBin);
	const res = spawnSync(bin, ["status", "--json"], {
		encoding: "utf8",
		env: { ...process.env, AFT_NOTIFY: "0" },
	});
	if (res.error) {
		if (res.error.code === "ENOENT") {
			return { installed: false, state: "missing", version: null, exit_code: null, error: `aft not found (${bin})` };
		}
		return { installed: false, state: "error", version: null, exit_code: null, error: String(res.error.message ?? res.error) };
	}
	const stdout = (res.stdout ?? "").trim();
	let parsed = null;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		return {
			installed: true,
			state: "error",
			version: null,
			exit_code: res.status,
			ok: false,
			error: (res.stderr ?? "").trim() || "invalid JSON from aft status",
		};
	}
	return {
		installed: true,
		...parsed,
		exit_code: res.status,
		ok: res.status === 0 || res.status === 3,
	};
}

function uniqueScratchPath(media, explicitOut, tmpRoot) {
	if (explicitOut) {
		if (fs.existsSync(explicitOut)) {
			throw new AftError("E_AFT_OVERWRITE", `refusing to overwrite existing output: ${explicitOut}`);
		}
		fs.mkdirSync(path.dirname(path.resolve(explicitOut)), { recursive: true });
		return explicitOut;
	}
	const root = tmpRoot || process.env.RBAPK_TMP || DEFAULT_TMP_ROOT;
	const base = path.join(root, "bridge-tool");
	fs.mkdirSync(base, { recursive: true });
	const dir = fs.mkdtempSync(path.join(base, "extract-"));
	const ext = path.extname(media) || ".bin";
	return path.join(dir, `extract${ext}`);
}

function detectActualOutput(requested, stdout) {
	const candidates = [];
	const lines = String(stdout ?? "")
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (lines.length > 0) candidates.push(lines[lines.length - 1]);
	candidates.push(requested);
	const ext = path.extname(requested);
	if (ext) candidates.push(requested.slice(0, -ext.length) + ".opus");
	candidates.push(`${requested}.opus`);
	for (const candidate of candidates) {
		try {
			if (fs.statSync(candidate).isFile()) return candidate;
		} catch {
			// keep looking
		}
	}
	return null;
}

/** Run `aft extract <media> <out>` into a unique scratch path; returns actual produced path. */
export function aftExtract(media, { out, tmpRoot, aftBin } = {}) {
	if (!media || typeof media !== "string") {
		throw new AftError("E_ARGUMENT", "media path is required");
	}
	const bin = resolveAftBin(aftBin);
	const requested = uniqueScratchPath(media, out, tmpRoot);
	const res = spawnSync(bin, ["extract", media, requested], {
		encoding: "utf8",
		env: { ...process.env, AFT_NOTIFY: "0" },
	});
	if (res.error) {
		if (res.error.code === "ENOENT") {
			throw new AftError("E_AFT_MISSING_DEPENDENCY", `aft not found (${bin})`, { exitCode: null });
		}
		throw new AftError("E_AFT_FAILURE", `aft extract failed: ${res.error.message}`, { exitCode: null });
	}
	const status = res.status;
	const stdout = res.stdout ?? "";
	const stderr = res.stderr ?? "";
	if (status === 0) {
		const actual = detectActualOutput(requested, stdout);
		if (!actual) {
			throw new AftError("E_AFT_FAILURE", "aft extract exited 0 but produced no output file", {
				exitCode: status,
				stdout,
				stderr,
			});
		}
		if (path.resolve(actual) !== path.resolve(requested)) {
			try {
				fs.rmSync(requested, { force: true });
			} catch {
				// requested path was never created by aft
			}
		}
		return {
			extracted: actual,
			requested,
			reencoded: path.resolve(actual) !== path.resolve(requested),
			exit_code: 0,
			stdout,
			stderr,
		};
	}
	const detail = stderr.trim() || stdout.trim() || `exit ${status}`;
	switch (status) {
		case AFT_EXIT.FAILURE:
			throw new AftError("E_AFT_FAILURE", `aft extract failed: ${detail}`, { exitCode: status, stdout, stderr });
		case AFT_EXIT.USAGE:
			throw new AftError("E_AFT_USAGE", `aft extract usage error: ${detail}`, { exitCode: status, stdout, stderr });
		case AFT_EXIT.MISSING_DEPENDENCY:
			throw new AftError("E_AFT_MISSING_DEPENDENCY", `aft extract missing dependency: ${detail}`, {
				exitCode: status,
				stdout,
				stderr,
			});
		case AFT_EXIT.MEDIA_NOT_FOUND:
			throw new AftError("E_AFT_MEDIA_NOT_FOUND", `aft: media not found: ${media}${stderr ? ` (${detail})` : ""}`, {
				exitCode: status,
				stdout,
				stderr,
			});
		case AFT_EXIT.BUSY:
			throw new AftError("E_AFT_BUSY", `aft extract busy: ${detail}`, { exitCode: status, stdout, stderr });
		default:
			throw new AftError("E_AFT_FAILURE", `aft extract failed (exit ${status}): ${detail}`, {
				exitCode: status,
				stdout,
				stderr,
			});
	}
}

// ── Strict WAV / RIFF parser ─────────────────────────────────────────────────────

function readFourCC(buf, offset) {
	return buf.toString("latin1", offset, offset + 4);
}

const KSDATAFORMAT_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

/**
 * Strictly parse a RIFF/WAVE PCM16/24/32 or F32 (optionally WAVE_FORMAT_EXTENSIBLE) file.
 * 1 or 2 channels; mono is duplicated to stereo. Returns left/right Float32Array planes.
 */
export function parseWavRiff(input) {
	const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
	if (buf.length < 12) throw new WavError("E_WAV_INVALID", "WAV file too short for RIFF header");
	if (readFourCC(buf, 0) !== "RIFF") throw new WavError("E_WAV_INVALID", "missing RIFF header");
	if (readFourCC(buf, 8) !== "WAVE") throw new WavError("E_WAV_INVALID", "missing WAVE form type");
	const riffSize = buf.readUInt32LE(4);
	if (riffSize !== buf.length - 8) {
		throw new WavError("E_WAV_INVALID", `RIFF size ${riffSize} does not match file size ${buf.length} - 8`);
	}
	let offset = 12;
	let fmt = null;
	let data = null;
	while (offset + 8 <= buf.length) {
		const id = readFourCC(buf, offset);
		const size = buf.readUInt32LE(offset + 4);
		const dataStart = offset + 8;
		const dataEnd = dataStart + size;
		const paddedEnd = dataEnd + (size & 1);
		if (dataEnd > buf.length) throw new WavError("E_WAV_INVALID", `chunk ${id} exceeds file bounds`);
		if ((size & 1) === 1 && paddedEnd > buf.length) {
			throw new WavError("E_WAV_INVALID", `chunk ${id} is missing its padding byte`);
		}
		if (id === "fmt ") {
			if (fmt !== null) throw new WavError("E_WAV_INVALID", "duplicate fmt chunk");
			fmt = { offset: dataStart, size };
		} else if (id === "data") {
			if (data !== null) throw new WavError("E_WAV_INVALID", "duplicate data chunk");
			data = { offset: dataStart, size };
		}
		offset = paddedEnd;
	}
	if (offset !== buf.length) throw new WavError("E_WAV_INVALID", "trailing bytes after RIFF chunks");
	if (!fmt) throw new WavError("E_WAV_INVALID", "missing fmt chunk");
	if (!data) throw new WavError("E_WAV_INVALID", "missing data chunk");
	if (fmt.size < 16) throw new WavError("E_WAV_INVALID", "fmt chunk too short");
	const f = fmt.offset;
	let formatTag = buf.readUInt16LE(f);
	const channels = buf.readUInt16LE(f + 2);
	const sampleRate = buf.readUInt32LE(f + 4);
	const byteRate = buf.readUInt32LE(f + 8);
	const blockAlign = buf.readUInt16LE(f + 12);
	const bitsPerSample = buf.readUInt16LE(f + 14);
	let extensible = null;
	if (formatTag === 0xfffe) {
		if (fmt.size < 40) throw new WavError("E_WAV_INVALID", "WAVE_FORMAT_EXTENSIBLE fmt chunk too short");
		const cbSize = buf.readUInt16LE(f + 16);
		if (cbSize !== 22 || fmt.size < 18 + cbSize) {
			throw new WavError("E_WAV_INVALID", `WAVE_FORMAT_EXTENSIBLE cbSize must be 22, got ${cbSize}`);
		}
		const validBits = buf.readUInt16LE(f + 18);
		if (validBits < 1 || validBits > bitsPerSample) {
			throw new WavError("E_WAV_INVALID", `invalid WAVE_FORMAT_EXTENSIBLE validBitsPerSample ${validBits}`);
		}
		extensible = { channelMask: buf.readUInt32LE(f + 20) };
		const subformat = buf.subarray(f + 24, f + 40);
		const subTag = subformat.readUInt32LE(0);
		let tailOk = true;
		for (let i = 0; i < KSDATAFORMAT_TAIL.length; i++) {
			if (subformat[4 + i] !== KSDATAFORMAT_TAIL[i]) tailOk = false;
		}
		if (!tailOk) throw new WavError("E_WAV_UNSUPPORTED", "unsupported WAVE_FORMAT_EXTENSIBLE subformat GUID");
		formatTag = subTag;
	}
	if (channels !== 1 && channels !== 2) {
		throw new WavError("E_WAV_UNSUPPORTED", `unsupported channel count ${channels} (expected 1 or 2)`);
	}
	if (extensible) {
		const expectedMask = channels === 2 ? 0x3 : 0x4;
		if (extensible.channelMask !== expectedMask) {
			throw new WavError(
				"E_WAV_INVALID",
				`WAVE_FORMAT_EXTENSIBLE channel mask 0x${extensible.channelMask.toString(16)} does not match ${channels} channels`,
			);
		}
	}
	let format;
	if (formatTag === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32)) {
		format = `pcm${bitsPerSample}`;
	} else if (formatTag === 3 && bitsPerSample === 32) {
		format = "f32";
	} else {
		throw new WavError(
			"E_WAV_UNSUPPORTED",
			`unsupported WAV format tag 0x${formatTag.toString(16)} with ${bitsPerSample} bits`,
		);
	}
	if (sampleRate <= 0) throw new WavError("E_WAV_INVALID", "sample rate must be positive");
	const expectedBlockAlign = channels * (bitsPerSample / 8);
	if (blockAlign !== expectedBlockAlign) {
		throw new WavError("E_WAV_INVALID", `blockAlign ${blockAlign} does not match ${channels}ch x ${bitsPerSample} bits`);
	}
	if (byteRate !== sampleRate * blockAlign) {
		throw new WavError("E_WAV_INVALID", `byteRate ${byteRate} does not match sampleRate*blockAlign ${sampleRate * blockAlign}`);
	}
	if (data.size % blockAlign !== 0) {
		throw new WavError("E_WAV_INVALID", `data size ${data.size} is not a multiple of blockAlign ${blockAlign}`);
	}
	const frames = data.size / blockAlign;
	if (frames <= 0) throw new WavError("E_WAV_INVALID", "WAV contains no audio frames");

	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	let p = data.offset;
	for (let i = 0; i < frames; i++) {
		let l;
		let r;
		if (format === "pcm16") {
			l = buf.readInt16LE(p) / 32768;
			r = channels === 2 ? buf.readInt16LE(p + 2) / 32768 : l;
		} else if (format === "pcm24") {
			const read24 = (o) => {
				let v = buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16);
				if (v & 0x800000) v -= 0x1000000;
				return v / 8388608;
			};
			l = read24(p);
			r = channels === 2 ? read24(p + 3) : l;
		} else if (format === "pcm32") {
			l = buf.readInt32LE(p) / 2147483648;
			r = channels === 2 ? buf.readInt32LE(p + 4) / 2147483648 : l;
		} else {
			l = buf.readFloatLE(p);
			r = channels === 2 ? buf.readFloatLE(p + 4) : l;
			if (!Number.isFinite(l) || !Number.isFinite(r)) {
				throw new WavError("E_WAV_INVALID", `non-finite float sample at frame ${i}`);
			}
		}
		left[i] = l;
		right[i] = r;
		p += blockAlign;
	}
	return {
		source_channels: channels,
		sample_rate: sampleRate,
		channels: 2,
		frames,
		left,
		right,
		format,
		bits_per_sample: bitsPerSample,
	};
}

function probeChannels(file) {
	const res = spawnSync(
		"ffprobe",
		["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels,sample_rate", "-of", "json", file],
		{ encoding: "utf8" },
	);
	if (res.error || res.status !== 0) return { channels: null, sample_rate: null };
	try {
		const parsed = JSON.parse(res.stdout ?? "{}");
		const stream = parsed.streams?.[0];
		return {
			channels: stream?.channels ?? null,
			sample_rate: stream?.sample_rate ? Number(stream.sample_rate) : null,
		};
	} catch {
		return { channels: null, sample_rate: null };
	}
}

/** Decode any audio file to stereo f32 via ffmpeg (48 kHz). */
export function decodeWithFfmpeg(file) {
	if (!fs.existsSync(file)) throw new AftError("E_MEDIA_NOT_FOUND", `media not found: ${file}`);
	const res = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-f", "f32le", "-ac", "2", "-ar", "48000", "-"], {
		maxBuffer: 512 * 1024 * 1024,
	});
	if (res.error) {
		if (res.error.code === "ENOENT") {
			throw new AftError("E_FFMPEG_MISSING", "ffmpeg not found in PATH");
		}
		throw new AftError("E_FFMPEG_FAILURE", `ffmpeg failed: ${res.error.message}`);
	}
	if (res.status !== 0) {
		const stderr = (res.stderr ? res.stderr.toString("utf8") : "").trim();
		throw new AftError("E_FFMPEG_FAILURE", `ffmpeg failed (exit ${res.status}): ${stderr || "no audio stream"}`);
	}
	const out = res.stdout;
	if (out.length % 8 !== 0) throw new AftError("E_FFMPEG_FAILURE", "ffmpeg produced truncated f32le stereo data");
	const frames = out.length / 8;
	const left = new Float32Array(frames);
	const right = new Float32Array(frames);
	for (let i = 0; i < frames; i++) {
		const l = out.readFloatLE(i * 8);
		const r = out.readFloatLE(i * 8 + 4);
		if (!Number.isFinite(l) || !Number.isFinite(r)) {
			throw new AftError("E_FFMPEG_FAILURE", `ffmpeg produced non-finite sample at frame ${i}`);
		}
		left[i] = l;
		right[i] = r;
	}
	const probe = probeChannels(file);
	return {
		source_channels: probe.channels,
		source_sample_rate: probe.sample_rate,
		sample_rate: 48000,
		channels: 2,
		frames,
		left,
		right,
		decoder: "ffmpeg",
	};
}

/**
 * Decode an audio file: strict WAV parser for RIFF/WAVE, ffmpeg fallback for non-WAV or
 * unsupported WAV encodings. Corrupt/unsupported structure is never silently accepted.
 */
export function decodeAudioFile(file) {
	if (!fs.existsSync(file)) throw new AftError("E_MEDIA_NOT_FOUND", `media not found: ${file}`);
	let header = Buffer.alloc(0);
	try {
		const fd = fs.openSync(file, "r");
		try {
			const tmp = Buffer.alloc(12);
			const n = fs.readSync(fd, tmp, 0, 12, 0);
			header = tmp.subarray(0, n);
		} finally {
			fs.closeSync(fd);
		}
	} catch (error) {
		throw new AftError("E_MEDIA_NOT_FOUND", `media not readable: ${file} (${error.code ?? error.message})`);
	}
	const looksRiffWave = header.length >= 12 && readFourCC(header, 0) === "RIFF" && readFourCC(header, 8) === "WAVE";
	if (looksRiffWave) {
		const buf = fs.readFileSync(file);
		try {
			const wav = parseWavRiff(buf);
			return { ...wav, decoder: "wav" };
		} catch (error) {
			if (error instanceof WavError && error.code === "E_WAV_UNSUPPORTED") {
				return decodeWithFfmpeg(file);
			}
			throw error;
		}
	}
	return decodeWithFfmpeg(file);
}

/** Run aft extract into a unique scratch path and decode the extracted audio. */
export function extractAndDecodeAudio(media, options = {}) {
	const extracted = aftExtract(media, options);
	const decoded = decodeAudioFile(extracted.extracted);
	return {
		...decoded,
		via: "aft",
		extracted: extracted.extracted,
		reencoded: extracted.reencoded,
		requested: extracted.requested,
		media,
	};
}
