import AppKit
import Foundation
import LocalAuthentication

struct Review: Decodable {
    let type: String
    let session: String
    let id: String
    let action: String
    let expiresAt: Double
    let binding: String
}

func decodeReview(_ data: Data, now: Double) throws -> Review {
    let request = try JSONDecoder().decode(Review.self, from: data)
    guard data.count <= 65536, request.type == "review", !request.action.isEmpty,
          !request.session.isEmpty, !request.id.isEmpty, request.binding.count == 64,
          request.expiresAt > now, request.expiresAt <= now + 60000,
          let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          object["args"] is [String: Any] else { throw NSError(domain: "InvalidReview", code: 1) }
    return request
}

// This path never creates NSApplication/LAContext and cannot display authentication.
if CommandLine.arguments == [CommandLine.arguments[0], "--selftest"] {
    let data = Data("{\"type\":\"review\",\"session\":\"fixture-session\",\"id\":\"fixture-request\",\"action\":\"terminal_command\",\"args\":{\"command\":\"pwd\"},\"expiresAt\":61000,\"binding\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}".utf8)
    do {
        _ = try decodeReview(data, now: 1000)
        do { _ = try decodeReview(data, now: 61000); exit(1) } catch {}
        print("Native request parser selftest passed; authentication not evaluated.")
        exit(0)
    } catch { exit(1) }
}
guard CommandLine.arguments.count == 1 else { exit(1) }
var pipeInfo = stat()
guard fstat(3, &pipeInfo) == 0, (pipeInfo.st_mode & S_IFMT) == S_IFSOCK else { exit(1) }
let input = FileHandle.standardInput.readData(ofLength: 65537)
let now = Date().timeIntervalSince1970 * 1000
guard let request = try? decodeReview(input, now: now),
      let object = try? JSONSerialization.jsonObject(with: input),
      let formatted = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]),
      let text = String(data: formatted, encoding: .utf8) else { exit(1) }

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
var context: LAContext?
var completed = false
func finish(_ decision: String) {
    guard !completed else { return }
    completed = true
    context?.invalidate()
    let result: [String: Any] = ["type": "result", "session": request.session, "id": request.id,
                                 "binding": request.binding, "decision": decision]
    if let data = try? JSONSerialization.data(withJSONObject: result), var line = String(data: data, encoding: .utf8) {
        line += "\n"
        try? FileHandle(fileDescriptor: 3, closeOnDealloc: false).write(contentsOf: Data(line.utf8))
    }
    exit(0)
}
let timeout = Timer(timeInterval: max(0, (request.expiresAt - now) / 1000), repeats: false) { _ in finish("rejected") }
RunLoop.main.add(timeout, forMode: .common)
signal(SIGTERM, SIG_IGN)
let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
termination.setEventHandler { finish("rejected") }
termination.resume()

let enrollment = request.action == "enable_local_mac_approvals"
let alert = NSAlert()
alert.messageText = enrollment ? "Enable local Mac approvals for Jasper?" : "Review this one Jasper action"
alert.informativeText = enrollment
    ? "Allow this installed copy to ask you before running sensitive actions. Each future request still needs its own approval. Only enable a copy you downloaded from your trusted Jasper source."
    : "Review the full action, arguments and session below. Authenticate authorizes only this request, once, for up to 60 seconds. Your Mac handles its password; Jasper never receives it."
alert.addButton(withTitle: "Authenticate…")
alert.addButton(withTitle: "Cancel")
alert.buttons[0].keyEquivalent = ""
alert.buttons[1].keyEquivalent = "\u{1b}"
let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 620, height: 330))
scroll.hasVerticalScroller = true
scroll.hasHorizontalScroller = true
let reviewText = NSTextView(frame: scroll.bounds)
reviewText.isEditable = false
reviewText.isSelectable = true
reviewText.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
reviewText.string = String(text.unicodeScalars.map { scalar in
    (0x202A...0x202E).contains(scalar.value) || (0x2066...0x2069).contains(scalar.value)
        ? String(format: "\\u%04X", scalar.value) : String(scalar)
}.joined())
reviewText.isVerticallyResizable = true
reviewText.autoresizingMask = [.width]
scroll.documentView = reviewText
alert.accessoryView = scroll
application.activate(ignoringOtherApps: true)
guard alert.runModal() == .alertFirstButtonReturn,
      Date().timeIntervalSince1970 * 1000 < request.expiresAt else { finish("rejected"); exit(0) }

let freshContext = LAContext()
context = freshContext
freshContext.touchIDAuthenticationAllowableReuseDuration = 0
freshContext.localizedCancelTitle = "Cancel Jasper action"
var evaluationError: NSError?
guard freshContext.canEvaluatePolicy(.deviceOwnerAuthentication, error: &evaluationError) else { finish("unavailable"); exit(0) }
// No setCredential or application password field: macOS owns the password fallback.
freshContext.evaluatePolicy(.deviceOwnerAuthentication,
    localizedReason: enrollment ? "Enable approval prompts for this Jasper build" : "Authorize the exact Jasper action you just reviewed: \(request.action)") { success, _ in
    DispatchQueue.main.async {
        finish(success && Date().timeIntervalSince1970 * 1000 < request.expiresAt ? "approved" : "rejected")
    }
}
application.run()
