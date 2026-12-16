import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
	discoverSonyDevices,
	FixtureReplay,
	identifyDevicePath,
	parseHidrawIdentity,
	readHidrawOnce,
	verifySonyDevicePath,
	writeOutputFrame,
} from "../src/hid.mjs";
import { buildUsbOutputFrame } from "../src/force.mjs";
import { fixture, scratchDir } from "./helpers.mjs";

test("parseHidrawIdentity filters Sony 054c:0ce6/0df2 USB and BT", () => {
	const usb = parseHidrawIdentity("HID_ID=0003:0000054C:00000CE6\nHID_NAME=DualSense Wireless Controller\nHID_PHYS=usb-0000:00:14.0-3/input3\n");
	assert.equal(usb.vendorId, 0x054c);
	assert.equal(usb.productId, 0x0ce6);
	assert.equal(usb.transport, "usb");
	assert.equal(usb.model, "dualsense");
	assert.equal(usb.name, "DualSense Wireless Controller");
	const edge = parseHidrawIdentity("HID_ID=0003:0000054C:00000DF2\nHID_PHYS=usb-x\n");
	assert.equal(edge.productId, 0x0df2);
	assert.equal(edge.model, "dualsense-edge");
	const bt = parseHidrawIdentity("HID_ID=0005:0000054C:00000CE6\nHID_PHYS=bluetooth-x\n");
	assert.equal(bt.transport, "bt");
	const btPhys = parseHidrawIdentity("HID_ID=0001:0000054C:00000CE6\nHID_PHYS=bluetooth-aa\n");
	assert.equal(btPhys.transport, "bt");
	assert.equal(parseHidrawIdentity("HID_ID=0003:00001050:00000407\nHID_NAME=YubiKey\n"), null);
	assert.equal(parseHidrawIdentity("HID_ID=0003:00000DB0:0000CD0E\n"), null);
	assert.equal(parseHidrawIdentity("garbage\n"), null);
});

test("discoverSonyDevices reads fake sysfs and sorts USB before BT", () => {
	const dir = scratchDir("hid-sysfs-");
	const sysfs = path.join(dir, "sys");
	const dev = path.join(dir, "dev");
	const byid = path.join(dir, "by-id");
	fs.mkdirSync(dev, { recursive: true });
	fs.mkdirSync(byid, { recursive: true });
	const addNode = (name, uevent) => {
		const nodeDir = path.join(sysfs, name, "device");
		fs.mkdirSync(nodeDir, { recursive: true });
		fs.writeFileSync(path.join(nodeDir, "uevent"), uevent);
		fs.writeFileSync(path.join(dev, name), "");
	};
	addNode("hidraw0", "HID_ID=0003:00001050:00000407\n");
	addNode("hidraw5", "HID_ID=0005:0000054C:00000CE6\nHID_NAME=BT DualSense\n");
	addNode("hidraw9", "HID_ID=0003:0000054C:00000DF2\nHID_NAME=USB Edge\n");
	addNode("hidraw2", "HID_ID=0003:0000054C:00000CE6\nHID_NAME=USB DualSense\n");
	fs.symlinkSync(path.join(dev, "hidraw2"), path.join(byid, "usb-Sony-DualSense-if03-hidraw"));
	const found = discoverSonyDevices({ sysfsDir: sysfs, devDir: dev, byIdDir: byid });
	assert.equal(found.length, 3);
	assert.equal(found[0].node, "hidraw2");
	assert.equal(found[0].path, path.join(byid, "usb-Sony-DualSense-if03-hidraw"));
	assert.equal(found[0].transport, "usb");
	assert.equal(found[1].node, "hidraw9");
	assert.equal(found[1].model, "dualsense-edge");
	assert.equal(found[2].node, "hidraw5");
	assert.equal(found[2].transport, "bt");
	const identity = identifyDevicePath(found[0].path, { sysfsDir: sysfs });
	assert.equal(identity.productId, 0x0ce6);
	assert.equal(identity.node, "hidraw2");
	assert.equal(identifyDevicePath("/dev/null", { sysfsDir: sysfs }), null);
});

test("never opens or writes non-Sony devices", () => {
	assert.throws(() => verifySonyDevicePath("/dev/null"), /non-Sony/);
	const frame = buildUsbOutputFrame(new Uint8Array(47));
	assert.equal(frame.length, 48);
	assert.throws(() => writeOutputFrame("/dev/null", frame), /non-Sony/);
	assert.throws(() => writeOutputFrame("/dev/null", new Uint8Array(10)), /non-Sony/);
	assert.throws(() => readHidrawOnce("/dev/null"), /non-Sony/);
});

test("FixtureReplay cycles wire reports", () => {
	const replay = new FixtureReplay(fixture("rest.hex"));
	assert.equal(replay.length, 50);
	const a = replay.next();
	const b = replay.next();
	assert.equal(a.length, 64);
	assert.equal(b.length, 64);
	assert.notEqual(a, b);
	for (let i = 2; i < 50; i++) replay.next();
	assert.deepEqual(replay.next(), a);
	assert.equal(replay.all().length, 50);
	assert.throws(() => new FixtureReplay("", { isText: true }), /no reports/);
});
