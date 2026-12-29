import RosebuttonKit
import UIKit

@main
final class Start: UIResponder, UIApplicationDelegate {
    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        _ = Start.app
        return true
    }

    func application(_: UIApplication, configurationForConnecting session: UISceneSession, options _: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: session.role)
        c.delegateClass = Scene.self
        return c
    }

    /// The bridge, its server and the pages, from the Android app's own code.
    static let app: Rosebutton = {
        let files = FileManager.default
        var kept = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("rosebutton", isDirectory: true)
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-reset") { try? files.removeItem(at: kept) }
        #endif
        try? files.createDirectory(at: kept, withIntermediateDirectories: true)
        // As on Android, nothing of it goes into a backup.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? kept.setResourceValues(values)
        let app = Rosebutton(
            phone: PhoneSide(), files: kept.path, assets: Bundle.main.bundleURL.appendingPathComponent("assets").path,
            shownFiles: files.urls(for: .documentDirectory, in: .userDomainMask)[0].path, version: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
        app.start()
        Pad.shared.listen(app)
        return app
    }()
}

final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var slept = false

    func scene(_ scene: UIScene, willConnectTo _: UISceneSession, options _: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: scene)
        w.overrideUserInterfaceStyle = .dark
        w.rootViewController = Shell()
        w.makeKeyAndVisible()
        window = w
    }

    func sceneDidEnterBackground(_: UIScene) { slept = true }

    func sceneWillEnterForeground(_: UIScene) {
        guard slept else { return }
        slept = false
        DispatchQueue.global(qos: .userInitiated).async { Start.app.awake() }
    }
}
