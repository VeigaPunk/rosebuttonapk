import RosebuttonKit
import UIKit
import WebKit

private func color(_ hex: Int) -> UIColor { UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }

/// The Android app's window: a strip of tabs and one page below it.
final class Shell: UIViewController {
    private let app = Start.app
    private let pages = Pages(Start.app)
    private let strip = UIStackView()
    private lazy var web = WKWebView(frame: .zero, configuration: pages.configuration())
    private let back = UIButton(type: .system)
    private lazy var stripStart = strip.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor)
    private var watch: NSKeyValueObservation?
    private var backWatch: NSKeyValueObservation?
    private var ended = Date.distantPast

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = color(0x101114)
        strip.distribution = .fillEqually
        strip.backgroundColor = color(0x181A1F)
        for (at, name) in app.tabs.enumerated() {
            let b = UIButton(type: .custom, primaryAction: UIAction(title: name) { [weak self] _ in self?.open(at) })
            b.titleLabel?.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: 13), maximumPointSize: 20)
            b.titleLabel?.adjustsFontForContentSizeCategory = true
            b.titleLabel?.adjustsFontSizeToFitWidth = true
            b.setTitleColor(color(0xD8D8DC), for: .normal)
            b.setTitleColor(color(0x101114), for: .selected)
            b.accessibilityLabel = app.tabWords[at]
            strip.addArrangedSubview(b)
        }
        web.navigationDelegate = self
        web.uiDelegate = pages
        web.isOpaque = false
        web.backgroundColor = color(0x0B0C0F)
        web.scrollView.backgroundColor = color(0x0B0C0F)
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsBackForwardNavigationGestures = true
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        for v in [strip, web] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
            v.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor).isActive = true
        }
        NSLayoutConstraint.activate([
            stripStart, web.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            strip.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), strip.heightAnchor.constraint(equalToConstant: 48),
            web.topAnchor.constraint(equalTo: strip.bottomAnchor), web.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])
        // Links inside a page and the way back change the page without a tab.
        watch = web.observe(\.url) { [weak self] web, _ in
            guard let self, let at = web.url?.absoluteString, case let tab = Int(self.app.tabOf(address: at)), tab >= 0 else { return }
            self.mark(tab)
        }
        // A way back that VoiceOver and iPad users can find, which a left-edge swipe is not.
        var style = UIButton.Configuration.plain()
        style.image = UIImage(systemName: "chevron.left")
        style.baseForegroundColor = color(0xFF8C00)
        // Square like the strip it stands in; iOS 26 rounds a button's own background.
        style.cornerStyle = .fixed
        style.background.cornerRadius = 0
        style.background.backgroundColor = color(0x181A1F)
        back.configuration = style
        back.accessibilityLabel = "Back"
        back.accessibilityIdentifier = "shell-back"
        back.isHidden = true
        back.addAction(UIAction { [weak self] _ in
            guard let self, self.web.canGoBack else { return }
            self.web.goBack()
        }, for: .touchUpInside)
        // It stands before the tabs, which make room for it, so it covers nothing of the page.
        view.addSubview(back)
        back.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            back.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            back.topAnchor.constraint(equalTo: strip.topAnchor),
            back.bottomAnchor.constraint(equalTo: strip.bottomAnchor),
            back.widthAnchor.constraint(equalToConstant: 44),
        ])
        backWatch = web.observe(\.canGoBack) { [weak self] web, _ in
            self?.back.isHidden = !web.canGoBack
            self?.stripStart.constant = web.canGoBack ? 44 : 0
        }
        open(UserDefaults.standard.integer(forKey: "tab"))
    }

    private func open(_ tab: Int) {
        mark(tab)
        if let url = URL(string: app.address(tab: Int32(tab))) { web.load(URLRequest(url: url)) }
    }

    private func mark(_ tab: Int) {
        UserDefaults.standard.set(tab, forKey: "tab")
        for case let (at, b as UIButton) in strip.arrangedSubviews.enumerated() {
            b.isSelected = at == tab
            b.backgroundColor = at == tab ? color(0xFF8C00) : .clear
        }
    }
}

extension Shell: WKNavigationDelegate {
    func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let to = action.request.url?.absoluteString ?? ""
        // Frames may show what a page makes itself; the window stays with the app's own pages.
        let inside = action.targetFrame?.isMainFrame == false && (to.hasPrefix("blob:") || to.hasPrefix("data:"))
        decisionHandler(app.isOwn(address: to) || inside ? .allow : .cancel)
    }

    func webView(_ web: WKWebView, didFinish _: WKNavigation!) {
        if let script = app.scriptFor(address: web.url?.absoluteString) { web.evaluateJavaScript(script) }
    }

    func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
        // iOS took the page's memory. A page that ends again at once is left alone.
        if Date().timeIntervalSince(ended) > 10 { web.reload() }
        ended = Date()
    }
}
