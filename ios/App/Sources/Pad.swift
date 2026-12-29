import CoreHaptics
import GameController
import RosebuttonKit

/// A DualSense, by Bluetooth or cable. The first one there counts.
final class Pad {
    static let shared = Pad()
    /// Everything about the controller happens here.
    private let queue = DispatchQueue(label: "dev.rosebutton.pad", qos: .userInteractive)
    private var app: Rosebutton?
    private var controller: GCController?
    private var motors: [Motor] = []

    func listen(_ app: Rosebutton) {
        self.app = app
        GCController.shouldMonitorBackgroundEvents = false
        let center = NotificationCenter.default
        center.addObserver(forName: .GCControllerDidConnect, object: nil, queue: nil) { [weak self] n in if let c = n.object as? GCController { self?.queue.async { self?.take(c) } } }
        center.addObserver(forName: .GCControllerDidDisconnect, object: nil, queue: nil) { [weak self] n in if let c = n.object as? GCController { self?.queue.async { self?.lose(c) } } }
        for c in GCController.controllers() { queue.async { self.take(c) } }
    }

    private func take(_ c: GCController) {
        guard controller == nil, let pad = c.extendedGamepad as? GCDualSenseGamepad else { return }
        controller = c
        c.handlerQueue = queue
        // Its buttons are for the bridge, not for iOS.
        for b in [pad.buttonHome, pad.buttonOptions, pad.buttonMenu] { b?.preferredSystemGestureState = .disabled }
        if let m = c.motion, m.sensorsRequireManualActivation { m.sensorsActive = true }
        motors = [(GCHapticsLocality.leftHandle, 0.2), (.rightHandle, 0.8)].compactMap { place, sharp in c.haptics?.createEngine(withLocality: place).map { Motor($0, Float(sharp)) } }
        app?.padConnected(name: c.vendorName ?? "DualSense", edge: c.productCategory.localizedCaseInsensitiveContains("edge"))
        pad.valueChangedHandler = { [weak self] _, _ in self?.tell() }
        c.motion?.valueChangedHandler = { [weak self] _ in self?.tell() }
        tell()
    }

    private func lose(_ c: GCController) {
        guard c === controller else { return }
        controller = nil
        motors = []
        app?.padGone()
        GCController.controllers().filter { $0 !== c }.forEach(take)
    }

    private func tell() {
        guard let c = controller, let pad = c.extendedGamepad as? GCDualSenseGamepad else { return }
        let i = PadInput()
        i.leftX = Double(pad.leftThumbstick.xAxis.value); i.leftY = Double(pad.leftThumbstick.yAxis.value)
        i.rightX = Double(pad.rightThumbstick.xAxis.value); i.rightY = Double(pad.rightThumbstick.yAxis.value)
        i.l2 = Double(pad.leftTrigger.value); i.r2 = Double(pad.rightTrigger.value)
        i.l2Down = pad.leftTrigger.value > 0; i.r2Down = pad.rightTrigger.value > 0
        i.up = pad.dpad.up.isPressed; i.down = pad.dpad.down.isPressed; i.left = pad.dpad.left.isPressed; i.right = pad.dpad.right.isPressed
        i.cross = pad.buttonA.isPressed; i.circle = pad.buttonB.isPressed; i.square = pad.buttonX.isPressed; i.triangle = pad.buttonY.isPressed
        i.l1 = pad.leftShoulder.isPressed; i.r1 = pad.rightShoulder.isPressed
        i.l3 = pad.leftThumbstickButton?.isPressed ?? false; i.r3 = pad.rightThumbstickButton?.isPressed ?? false
        i.create = pad.buttonOptions?.isPressed ?? false; i.options = pad.buttonMenu.isPressed; i.home = pad.buttonHome?.isPressed ?? false
        i.touchpad = pad.touchpadButton.isPressed
        i.firstX = Double(pad.touchpadPrimary.xAxis.value); i.firstY = Double(pad.touchpadPrimary.yAxis.value)
        i.secondX = Double(pad.touchpadSecondary.xAxis.value); i.secondY = Double(pad.touchpadSecondary.yAxis.value)
        // The Edge's extra buttons only have names.
        for (name, b) in c.physicalInputProfile.buttons where b.isPressed {
            let n = name.lowercased(), left = n.contains("left")
            if n.contains("paddle"), left || n.contains("right") { if left { i.leftPaddle = true } else { i.rightPaddle = true } }
            if n.contains("function"), left || n.contains("right") { if left { i.leftFunction = true } else { i.rightFunction = true } }
        }
        if let m = c.motion {
            // The same turns as in SDL, from iOS's axes to those of the controller's report.
            let turn = 180 / Double.pi
            i.gyroX = m.rotationRate.x * turn; i.gyroY = m.rotationRate.z * turn; i.gyroZ = -m.rotationRate.y * turn
            i.accelX = -m.acceleration.x; i.accelY = -m.acceleration.y; i.accelZ = -m.acceleration.z
        }
        if let b = c.battery {
            i.battery = Double(b.batteryLevel)
            i.charging = b.batteryState == .charging
            i.full = b.batteryState == .full
        }
        app?.padMoved(input: i)
    }

    /// Whether there is a controller to do it.
    func carryOut(_ o: PadOrders) -> Bool {
        guard GCController.controllers().contains(where: { $0.extendedGamepad is GCDualSenseGamepad }) else { return false }
        queue.async { [self] in
            guard let c = controller, let pad = c.extendedGamepad as? GCDualSenseGamepad else { return }
            if let r = o.rumble { for (m, power) in zip(motors, [r.low, r.high]) { m.run(Float(power)) } }
            if let l = o.light { c.light?.color = GCColor(red: Float(l.red), green: Float(l.green), blue: Float(l.blue)) }
            if let p = o.players { c.playerIndex = GCControllerPlayerIndex(rawValue: min(Int(p.count), 4) - 1) ?? .indexUnset }
            if let t = o.l2 { set(pad.leftTrigger, t) }
            if let t = o.r2 { set(pad.rightTrigger, t) }
        }
        return true
    }

    private func set(_ trigger: GCDualSenseAdaptiveTrigger, _ t: PadTrigger) {
        let v = t.places.map(\.floatValue)
        func ten() -> (Float, Float, Float, Float, Float, Float, Float, Float, Float, Float) { (v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9]) }
        switch t.mode {
        case "feedback": trigger.setModeFeedback(resistiveStrengths: .init(values: ten()))
        case "vibration": trigger.setModeVibration(amplitudes: .init(values: ten()), frequency: Float(t.frequency))
        case "weapon": trigger.setModeWeaponWithStartPosition(Float(t.start), endPosition: Float(t.end), resistiveStrength: Float(t.strength))
        default: trigger.setModeOff()
        }
    }
}

/// One grip's motor, running at the last power it was given.
private final class Motor {
    private let engine: CHHapticEngine
    private let sharpness: Float
    private var player: CHHapticPatternPlayer?

    init(_ engine: CHHapticEngine, _ sharpness: Float) {
        self.engine = engine
        self.sharpness = sharpness
        engine.playsHapticsOnly = true
        engine.isAutoShutdownEnabled = true
        engine.resetHandler = { [weak self] in self?.player = nil }
    }

    func run(_ power: Float) {
        try? player?.stop(atTime: CHHapticTimeImmediate)
        player = nil
        guard power > 0 else { return }
        do {
            try engine.start()
            let buzz = CHHapticEvent(eventType: .hapticContinuous, parameters: [.init(parameterID: .hapticIntensity, value: power), .init(parameterID: .hapticSharpness, value: sharpness)], relativeTime: 0, duration: TimeInterval(GCHapticDurationInfinite))
            let p = try engine.makePlayer(with: CHHapticPattern(events: [buzz], parameters: []))
            try p.start(atTime: CHHapticTimeImmediate)
            player = p
        } catch { player = nil }
    }
}
