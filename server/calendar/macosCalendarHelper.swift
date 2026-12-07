import Foundation
import EventKit
import AppKit

struct CalendarArgs: Decodable {
    var mode: String?
    var calendarIds: [String]?
    var calendarNames: [String]?
    var timeMin: String?
    var timeMax: String?
    var limit: Int?
}

func printJSON(_ value: Any) {
    do {
        let data = try JSONSerialization.data(withJSONObject: value, options: [])
        print(String(data: data, encoding: .utf8) ?? "{}")
    } catch {
        print("{\"ok\":false,\"error\":\"Could not encode Calendar response.\"}")
    }
}

func parseDate(_ value: String?) -> Date? {
    guard let value = value, !value.isEmpty else { return nil }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: value) { return date }
    let standard = ISO8601DateFormatter()
    standard.formatOptions = [.withInternetDateTime]
    return standard.date(from: value)
}

func iso(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
}

func authorizationStatusText(_ status: EKAuthorizationStatus) -> String {
    if #available(macOS 14.0, *) {
        if status == .fullAccess { return "fullAccess" }
        if status == .writeOnly { return "writeOnly" }
    }

    switch status {
    case .notDetermined:
        return "notDetermined"
    case .restricted:
        return "restricted"
    case .denied:
        return "denied"
    case .authorized:
        return "authorized"
    case .fullAccess:
        return "fullAccess"
    case .writeOnly:
        return "writeOnly"
    @unknown default:
        return "unknown"
    }
}

func hasCalendarReadAccess(_ status: EKAuthorizationStatus) -> Bool {
    if #available(macOS 14.0, *) {
        return status == .fullAccess
    }
    switch status {
    case .authorized:
        return true
    default:
        return false
    }
}

let rawArgs = ProcessInfo.processInfo.environment["JASPER_CALENDAR_ARGS"] ?? "{}"
let args = (try? JSONDecoder().decode(CalendarArgs.self, from: Data(rawArgs.utf8))) ?? CalendarArgs()

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let store = EKEventStore()
let initialStatus = EKEventStore.authorizationStatus(for: .event)
var finalStatus = initialStatus
var granted = hasCalendarReadAccess(initialStatus)
var requestError = ""

if !granted && initialStatus == .notDetermined {
    app.setActivationPolicy(.regular)
    app.activate(ignoringOtherApps: true)
    var requestFinished = false

    if #available(macOS 14.0, *) {
        store.requestFullAccessToEvents { accessGranted, error in
            granted = accessGranted
            requestError = error?.localizedDescription ?? ""
            finalStatus = EKEventStore.authorizationStatus(for: .event)
            requestFinished = true
        }
    } else {
        store.requestAccess(to: .event) { accessGranted, error in
            granted = accessGranted
            requestError = error?.localizedDescription ?? ""
            finalStatus = EKEventStore.authorizationStatus(for: .event)
            requestFinished = true
        }
    }

    let deadline = Date().addingTimeInterval(20)
    while !requestFinished && Date() < deadline {
        RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.1))
    }

    if !requestFinished {
        printJSON([
            "ok": false,
            "error": "Timed out waiting for Calendar permission.",
            "authorizationStatus": authorizationStatusText(EKEventStore.authorizationStatus(for: .event)),
            "initialAuthorizationStatus": authorizationStatusText(initialStatus),
            "bundleIdentifier": Bundle.main.bundleIdentifier ?? "",
        ])
        exit(0)
    }
} else {
    finalStatus = EKEventStore.authorizationStatus(for: .event)
    granted = hasCalendarReadAccess(finalStatus)
}

if !granted {
    printJSON([
        "ok": false,
        "error": requestError.isEmpty ? "Calendar access was not granted." : requestError,
        "authorizationStatus": authorizationStatusText(finalStatus),
        "initialAuthorizationStatus": authorizationStatusText(initialStatus),
        "bundleIdentifier": Bundle.main.bundleIdentifier ?? "",
    ])
    exit(0)
}

let calendars = store.calendars(for: .event)
let calendarRecords: [[String: Any]] = calendars.map { calendar in
    [
        "id": calendar.calendarIdentifier,
        "name": calendar.title,
        "sourceName": calendar.source.title,
        "sourceType": "\(calendar.source.sourceType.rawValue)",
        "writable": calendar.allowsContentModifications,
        "color": "",
    ]
}

if args.mode == "list" {
    printJSON([
        "ok": true,
        "authorizationStatus": authorizationStatusText(finalStatus),
        "bundleIdentifier": Bundle.main.bundleIdentifier ?? "",
        "calendars": calendarRecords,
    ])
    exit(0)
}

let selectedIds = Set(args.calendarIds ?? [])
let selectedNames = Set((args.calendarNames ?? []).map { $0.lowercased() })
let selectedCalendars = calendars.filter { calendar in
    if selectedIds.isEmpty && selectedNames.isEmpty { return true }
    let searchText = [
        calendar.title,
        calendar.source.title,
        "\(calendar.source.sourceType.rawValue)",
    ].joined(separator: " ").lowercased()
    return selectedIds.contains(calendar.calendarIdentifier)
        || selectedNames.contains(calendar.title.lowercased())
        || selectedNames.contains(calendar.source.title.lowercased())
        || selectedNames.contains { searchText.contains($0) }
}

let now = Date()
let start = parseDate(args.timeMin) ?? now
let end = parseDate(args.timeMax) ?? Calendar.current.date(byAdding: .day, value: 14, to: now) ?? now.addingTimeInterval(14 * 24 * 60 * 60)
let limit = max(1, min(100, args.limit ?? 25))
let predicate = store.predicateForEvents(withStart: start, end: end, calendars: selectedCalendars)
let events = store.events(matching: predicate)
    .sorted { $0.startDate < $1.startDate }
    .prefix(limit)
    .map { event -> [String: Any] in
        [
            "id": event.eventIdentifier ?? "\(event.calendar.calendarIdentifier):\(event.startDate.timeIntervalSince1970)",
            "title": event.title ?? "(No title)",
            "startDate": iso(event.startDate),
            "endDate": iso(event.endDate ?? event.startDate),
            "isAllDay": event.isAllDay,
            "location": event.location ?? "",
            "calendarId": event.calendar.calendarIdentifier,
            "calendarName": event.calendar.title,
        ]
    }

printJSON([
    "ok": true,
    "authorizationStatus": authorizationStatusText(finalStatus),
    "bundleIdentifier": Bundle.main.bundleIdentifier ?? "",
    "calendars": calendarRecords,
    "events": Array(events),
])
