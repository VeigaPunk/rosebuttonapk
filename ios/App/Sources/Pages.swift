import RosebuttonKit
import UIKit
import WebKit

/// Gives the pages their files, and `RosebuttonNative` its answers.
final class Pages: NSObject {
    private static let scheme = "rosebutton"
    private let app: Rosebutton
    private let work = DispatchQueue(label: "dev.rosebutton.pages", qos: .userInitiated, attributes: .concurrent)
    /// The requests that WebKit still wants answered. Only used on the main thread.
    private var open: Set<ObjectIdentifier> = []

    init(_ app: Rosebutton) { self.app = app }

    func configuration() -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(self, forURLScheme: Pages.scheme)
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = .all
        c.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "copy")
        return c
    }

    /// Android's pages call the app and wait for its word. In WebKit only `prompt` waits, so the calls travel through that.
    private var bridge: String {
        let names = String(decoding: (try? JSONSerialization.data(withJSONObject: app.names)) ?? Data("[]".utf8), as: UTF8.self)
        return """
        (() => {
          if (location.protocol !== "\(Pages.scheme):") return;
          const ask = window.prompt.bind(window), native = {};
          for (const name of \(names)) native[name] = (...given) => ask("\(Pages.scheme):" + name, JSON.stringify(given));
          Object.defineProperty(window, "RosebuttonNative", { value: Object.freeze(native) });
          if (!navigator.clipboard) Object.defineProperty(navigator, "clipboard", { value: { writeText: (text) => webkit.messageHandlers.copy.postMessage(String(text)) } });
        })();
        """
    }
}

extension Pages: WKScriptMessageHandlerWithReply {
    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let text = message.body as? String else { return replyHandler(nil, "nothing to copy") }
        UIPasteboard.general.string = text
        replyHandler(nil, nil)
    }
}

extension Pages: WKURLSchemeHandler {
    func webView(_: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        open.insert(id)
        let request = task.request
        guard let url = request.url else { return }
        work.async { [self] in
            let answer = app.answer(address: url.absoluteString, method: request.httpMethod ?? "GET", range: request.value(forHTTPHeaderField: "Range"))
            /// Whether WebKit still listened.
            func tell(_ what: () -> Void) -> Bool {
                DispatchQueue.main.sync {
                    guard open.contains(id) else { return false }
                    what()
                    return true
                }
            }
            defer { answer.close() }
            guard let head = HTTPURLResponse(url: url, statusCode: Int(answer.status), httpVersion: "HTTP/1.1", headerFields: answer.headers), tell({ task.didReceive(head) }) else { return }
            while let part = answer.next() { if !tell({ task.didReceive(part) }) { return } }
            _ = tell {
                open.remove(id)
                task.didFinish()
            }
        }
    }

    func webView(_: WKWebView, stop task: WKURLSchemeTask) { open.remove(ObjectIdentifier(task)) }
}

extension Pages: WKUIDelegate {
    func webView(_: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard frame.isMainFrame, frame.securityOrigin.protocol == Pages.scheme, prompt.hasPrefix(Pages.scheme + ":") else { return completionHandler(nil) }
        // The page waits, the app doesn't: a call may last as long as a server somewhere takes.
        work.async { [app] in
            let answer = app.call(name: String(prompt.dropFirst(Pages.scheme.count + 1)), arguments: defaultText ?? "[]")
            DispatchQueue.main.async { completionHandler(answer) }
        }
    }

    func webView(_: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame _: WKFrameInfo, completionHandler: @escaping () -> Void) {
        ask(message, [("OK", { completionHandler() })])
    }

    func webView(_: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame _: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        ask(message, [("Cancel", { completionHandler(false) }), ("OK", { completionHandler(true) })])
    }

    @MainActor private func ask(_ message: String, _ answers: [(String, () -> Void)]) {
        guard let top = PhoneSide.top else { answers[0].1(); return }
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        for (word, then) in answers { a.addAction(UIAlertAction(title: word, style: word == "Cancel" ? .cancel : .default) { _ in then() }) }
        top.present(a, animated: true)
    }
}
