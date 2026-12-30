import RosebuttonKit
import Security
import UIKit

/// What the bridge asks of the iPhone itself. It calls from any thread.
final class PhoneSide: Phone {
    @MainActor static var top: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var c = scenes.flatMap(\.windows).first { $0.isKeyWindow }?.rootViewController
        while let next = c?.presentedViewController, !next.isBeingDismissed { c = next }
        return c
    }

    func media(path: String) -> String { Media.look(path) }
    func pictureSize(path: String, atMs: Int64) -> PictureSize? { Pictures.read(path, atMs).map { PictureSize(width: Int32($0.width), height: Int32($0.height), alpha: Pictures.hasAlpha($0)) } }
    func draw(drawing: Drawing) -> Bool { Pictures.draw(drawing) }
    func compose(paths: [String], tracks: [KotlinInt], file: String) -> String? { Media.copy(zip(paths, tracks).map { ($0, $1.intValue) }, to: file) }
    func encodeAac(path: String, track: Int32, bitrate: Int32, file: String) -> String? { Media.encode(path, Int(track), Int(bitrate), to: file) }

    func share(path: String) -> String? {
        onMain {
            guard let top = PhoneSide.top else { return "no screen to share from" }
            let url = URL(fileURLWithPath: path)
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            // Share copies are staged in temp: remove them once the sheet closes, shared or cancelled, never after Save.
            sheet.completionWithItemsHandler = { _, _, _, _ in
                let base = FileManager.default.temporaryDirectory.standardizedFileURL.path
                let temp = base.hasSuffix("/") ? base : base + "/"
                let folder = url.deletingLastPathComponent().standardizedFileURL
                if folder.path.hasPrefix(temp), folder.lastPathComponent.hasPrefix("rosebutton-share-") {
                    try? FileManager.default.removeItem(at: folder)
                } else if url.standardizedFileURL.path.hasPrefix(temp) {
                    try? FileManager.default.removeItem(at: url)
                }
            }
            sheet.popoverPresentationController?.sourceView = top.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.maxY, width: 0, height: 0)
            top.present(sheet, animated: true)
            return nil
        }
    }

    func open(address: String) -> Bool {
        onMain {
            guard let to = URL(string: address), UIApplication.shared.canOpenURL(to) else { return false }
            UIApplication.shared.open(to)
            return true
        }
    }

    private func onMain<T>(_ what: @MainActor () -> T) -> T {
        if Thread.isMainThread { return MainActor.assumeIsolated(what) }
        return DispatchQueue.main.sync { MainActor.assumeIsolated(what) }
    }

    func masterKey() -> String? {
        let item: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "dev.rosebutton.apk", kSecAttrAccount: "settings"]
        PhoneSide.key.lock()
        defer { PhoneSide.key.unlock() }
        var found: CFTypeRef?
        if SecItemCopyMatching(item.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found) == errSecSuccess, let data = found as? Data, data.count == 32 { return hex(data) }
        var fresh = Data(count: 32)
        guard fresh.withUnsafeMutableBytes({ SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }) == errSecSuccess else { return nil }
        // It stays on this phone, and a locked phone may use it once it was opened after a start.
        let status = SecItemAdd(item.merging([kSecValueData: fresh, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
        return status == errSecSuccess ? hex(fresh) : nil
    }

    private static let key = NSLock()
    private func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    func send(orders: PadOrders) -> Bool { Pad.shared.carryOut(orders) }
}
