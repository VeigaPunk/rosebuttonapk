import XCTest

/// Uses the app as a person would, and its server as another program on the phone would. Screenshots go to SHOTS_DIR.
final class RosebuttonUITests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() { continueAfterFailure = false }

    override func tearDown() {
        guard (testRun?.failureCount ?? 0) > 0, let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] else { return }
        shot("FAIL-" + name.filter(\.isLetter))
        try? app.debugDescription.write(toFile: dir + "/FAIL-" + name.filter(\.isLetter) + ".txt", atomically: true, encoding: .utf8)
    }

    private func pause(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }

    private func shot(_ name: String) {
        pause(1)
        guard let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
    }

    private func find(_ part: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@ OR value CONTAINS[c] %@", part, part)).firstMatch
    }

    private func see(_ part: String, _ wait: TimeInterval = 30, line: UInt = #line) { XCTAssertTrue(find(part).waitForExistence(timeout: wait), "no “\(part)” on the page", line: line) }

    private func launch(reset: Bool) {
        app.launchArguments = reset ? ["-reset"] : []
        app.launch()
    }

    /// A tab by its name: the Back button stands before the tabs once there is a way back.
    private func tabButton(_ at: Int) -> XCUIElement { app.buttons[["rosebutton tab", "rosebuttonxxt tab", "bridge tab", "studio tab"][at]] }

    private func tab(_ at: Int, line: UInt = #line) {
        let b = tabButton(at)
        XCTAssertTrue(b.waitForExistence(timeout: 30), line: line)
        b.tap()
        let chosen = expectation(for: NSPredicate(format: "isSelected == true"), evaluatedWith: b)
        wait(for: [chosen], timeout: 10)
    }

    /// Scrolls the page until it can be touched.
    private func reach(_ e: XCUIElement, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: 30), line: line)
        let page = app.webViews.firstMatch.frame
        for _ in 0 ..< 40 {
            let y = e.frame.midY
            // The pages keep a bar at the top.
            if y > page.minY + 150, y < page.maxY - 60 { return }
            let up = y >= page.maxY - 60, far = abs(y - page.midY) > page.height
            let a = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: up ? 0.85 : 0.35)), b = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: up ? 0.35 : 0.85))
            a.press(forDuration: 0.02, thenDragTo: b, withVelocity: far ? .fast : .default, thenHoldForDuration: far ? 0 : 0.1)
            pause(far ? 0.8 : 0.3)
        }
        XCTFail("\(e) cannot be reached", line: line)
    }

    private func field(_ name: String) -> XCUIElement {
        app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@ AND elementType IN %@", name, [XCUIElement.ElementType.textField, .textView].map(\.rawValue))).firstMatch
    }

    private func press(_ name: String, line: UInt = #line) {
        // What works like a switch is one for the system, and styles write some words in capitals.
        let b = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@ AND elementType IN %@", name, [XCUIElement.ElementType.button, .switch].map(\.rawValue))).firstMatch
        reach(b, line: line)
        b.tap()
    }

    private func type(_ text: String, into e: XCUIElement, line: UInt = #line) {
        reach(e, line: line)
        // At its end, so that what it holds is before the cursor and can be deleted.
        e.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        let lesson = app.buttons["Continue"]
        if app.keyboards.firstMatch.waitForExistence(timeout: 6), lesson.exists { lesson.tap() }
        // What it holds can be the very words that stand in it while it is empty.
        if let old = e.value as? String, !old.isEmpty { app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count)) }
        app.typeText(text)
        let done = app.toolbars.buttons["Done"]
        if done.exists { done.tap() }
        pause(0.5)
    }

    /// The bridge answers on this phone at port 5190.
    private func ask(_ path: String, _ body: [String: Any]? = nil, line: UInt = #line) throws -> [String: Any] {
        var r = URLRequest(url: URL(string: "http://127.0.0.1:5190" + path)!, timeoutInterval: 20)
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        var got: Data?, problem: Error?
        let done = expectation(description: path)
        URLSession.shared.dataTask(with: r) { data, _, error in got = data; problem = error; done.fulfill() }.resume()
        wait(for: [done], timeout: 25)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(got, "\(String(describing: problem))", line: line)) as? [String: Any], line: line)
    }

    func test1Tabs() throws {
        launch(reset: true)
        see("rosebutton", 60)
        shot("01-inspector")
        tab(1)
        see("Format color")
        shot("02-xxt")
        tab(2)
        see("Command console")
        shot("03-bridge")
        tab(3)
        see("OpenDesign Generate")
        shot("04-studio")
        app.webViews.links["Direction"].firstMatch.tap()
        see("Platform plan")
        XCTAssertTrue(tabButton(3).isSelected)
        shot("05-direction")
        // Back returns to Studio with its tab still marked.
        let back = app.buttons["shell-back"]
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        see("OpenDesign Generate")
        XCTAssertTrue(tabButton(3).isSelected)
        // The tab that was open is open again after a start.
        tab(1)
        see("Format color")
        launch(reset: false)
        see("Format color", 60)
        XCUIDevice.shared.orientation = .landscapeLeft
        pause(2)
        shot("06-landscape")
        XCUIDevice.shared.orientation = .portrait
    }

    func test2Bridge() throws {
        launch(reset: true)
        tab(2)
        see("Command console")
        let line = field("Bridge command")
        type("rumble 10 10", into: line)
        press("Send")
        pause(2)
        shot("10-command")
        press("Resolve press")
        pause(2)
        shot("11-press")
        press("Feed frame")
        pause(2)
        shot("12-frame")
        press("Measure demo")
        pause(3)
        shot("13-measure")

        let health = try ask("/health")
        XCTAssertEqual(health["ok"] as? Bool, true)
        XCTAssertEqual(health["bridge"] as? String, "rosebutton")
        XCTAssertNotNil(try ask("/state")["schema"])
        XCTAssertNotNil(try ask("/command", ["command": "rumble 10 10"])["ok"])
        // iOS may close the server while the app sleeps; it is there again afterwards.
        XCUIDevice.shared.press(.home)
        pause(5)
        app.activate()
        pause(2)
        XCTAssertEqual(try ask("/health")["ok"] as? Bool, true)
        // The inspector page talks to the same server.
        tab(0)
        pause(4)
        shot("14-inspector")
    }

    func test3Colours() throws {
        launch(reset: true)
        tab(1)
        see("Format color")
        press("rebeccapurple")
        see("#663399")
        shot("20-colour")
        press("Sample pixel")
        pause(2)
        shot("21-pixel")
        reach(find("Load sample.png"))
        shot("22-font")
        let copy = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'copy'")).firstMatch
        if copy.exists {
            reach(copy)
            copy.tap()
            pause(1)
            shot("23-copied")
        }
    }

    func test4Studio() throws {
        launch(reset: true)
        tab(3)
        see("OpenDesign Generate")
        let wide = field("Prompt").frame.width
        type("A red rose on a desk", into: field("Prompt"))
        // Writing must not leave the page enlarged.
        XCTAssertEqual(field("Prompt").frame.width, wide, accuracy: 2)
        press("Dry run (free)")
        pause(3)
        shot("30-dry-run")
        press("Sample pixel")
        pause(2)
        shot("31-inspector")
        press("Adversarial self-test")
        pause(4)
        shot("32-self-test")
        type("test-model", into: field("OpenDesign model"))
        press("Save settings")
        pause(2)
        shot("33-settings")
        launch(reset: false)
        see("OpenDesign Generate", 60)
        let model = field("OpenDesign model")
        reach(model)
        XCTAssertEqual(model.value as? String, "test-model")
        press("Probe services")
        pause(6)
        shot("34-services")
    }
}
