import AppKit
import ApplicationServices
import Foundation

struct PopupCandidate {
  let label: String
  let description: String
  let element: AXUIElement
}

struct ThermostatRowCandidate {
  let name: String
  let currentValue: String
  let element: AXUIElement
}

struct OpenedThermostatSheet {
  let accessoryName: String
  let sheet: AXUIElement
}

struct HelperError: Error, CustomStringConvertible {
  let description: String
}

func axValue(_ element: AXUIElement, _ attribute: String) -> AnyObject? {
  var value: CFTypeRef?
  let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
  return error == .success ? value : nil
}

func axText(_ value: AnyObject?) -> String {
  if let string = value as? String { return string }
  if let number = value as? NSNumber { return number.stringValue }
  return ""
}

func findFirstWindow(for appElement: AXUIElement) throws -> AXUIElement {
  guard let windows = axValue(appElement, kAXWindowsAttribute as String) as? [AXUIElement], !windows.isEmpty else {
    throw HelperError(description: "ControllerForHomeKit has no accessible windows.")
  }

  if let standard = windows.first(where: {
    axText(axValue($0, kAXSubroleAttribute as String)) == kAXStandardWindowSubrole as String
  }) {
    return standard
  }

  return windows[0]
}

func findExistingSheet(in window: AXUIElement) -> AXUIElement? {
  guard let children = axValue(window, kAXChildrenAttribute as String) as? [AXUIElement] else {
    return nil
  }

  return children.first(where: { axText(axValue($0, kAXRoleAttribute as String)) == kAXSheetRole as String })
}

func findSheet(in window: AXUIElement) throws -> AXUIElement {
  guard let children = axValue(window, kAXChildrenAttribute as String) as? [AXUIElement] else {
    throw HelperError(description: "ControllerForHomeKit window has no accessible children.")
  }

  if let sheet = children.first(where: { axText(axValue($0, kAXRoleAttribute as String)) == kAXSheetRole as String }) {
    return sheet
  }

  throw HelperError(description: "Could not find an open thermostat details sheet in ControllerForHomeKit.")
}

func collectPopupCandidates(in element: AXUIElement, depth: Int = 0) -> [PopupCandidate] {
  guard depth <= 12 else { return [] }

  var results: [PopupCandidate] = []

  if let children = axValue(element, kAXChildrenAttribute as String) as? [AXUIElement], children.count == 2 {
    let firstRole = axText(axValue(children[0], kAXRoleAttribute as String))
    let secondRole = axText(axValue(children[1], kAXRoleAttribute as String))
    let label = axText(axValue(children[0], kAXDescriptionAttribute as String))
    let description = axText(axValue(children[1], kAXDescriptionAttribute as String))
    if firstRole == kAXStaticTextRole as String,
       secondRole == kAXPopUpButtonRole as String,
       description.contains("°F") {
      results.append(PopupCandidate(label: label, description: description, element: children[1]))
    }
  }

  if let children = axValue(element, kAXChildrenAttribute as String) as? [AXUIElement] {
    for child in children {
      results.append(contentsOf: collectPopupCandidates(in: child, depth: depth + 1))
    }
  }

  return results
}

func thermostatRowCandidate(from element: AXUIElement) -> ThermostatRowCandidate? {
  guard let children = axValue(element, kAXChildrenAttribute as String) as? [AXUIElement], !children.isEmpty else {
    return nil
  }

  var name = axText(axValue(element, kAXIdentifierAttribute as String))
  var currentValue = ""

  for child in children {
    let role = axText(axValue(child, kAXRoleAttribute as String))
    if role == kAXStaticTextRole as String {
      let description = axText(axValue(child, kAXDescriptionAttribute as String))
      if name.isEmpty, !description.isEmpty {
        name = description
      }
      continue
    }
    if role == kAXPopUpButtonRole as String {
      let description = axText(axValue(child, kAXDescriptionAttribute as String))
      if description.contains("°F") {
        currentValue = description
      }
    }
  }

  guard !name.isEmpty, !currentValue.isEmpty else { return nil }
  return ThermostatRowCandidate(name: name, currentValue: currentValue, element: element)
}

func collectThermostatRows(in element: AXUIElement, depth: Int = 0) -> [ThermostatRowCandidate] {
  guard depth <= 12 else { return [] }

  var results: [ThermostatRowCandidate] = []
  if let candidate = thermostatRowCandidate(from: element) {
    results.append(candidate)
  }

  if let children = axValue(element, kAXChildrenAttribute as String) as? [AXUIElement] {
    for child in children {
      results.append(contentsOf: collectThermostatRows(in: child, depth: depth + 1))
    }
  }

  return results
}

func normalizedMatchKey(_ text: String) -> String {
  text
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased()
}

func preferredThermostatRow(from candidates: [ThermostatRowCandidate], preferredName: String?) -> ThermostatRowCandidate? {
  let preferredKey = normalizedMatchKey(preferredName ?? "")
  if !preferredKey.isEmpty {
    if let exact = candidates.first(where: { normalizedMatchKey($0.name) == preferredKey }) {
      return exact
    }
    if let fuzzy = candidates.first(where: {
      let name = normalizedMatchKey($0.name)
      return name.contains(preferredKey) || preferredKey.contains(name)
    }) {
      return fuzzy
    }
  }

  return candidates.first
}

func sheetAccessoryName(_ sheet: AXUIElement) -> String {
  if let children = axValue(sheet, kAXChildrenAttribute as String) as? [AXUIElement] {
    for child in children {
      let role = axText(axValue(child, kAXRoleAttribute as String))
      if role == kAXHeadingRole as String {
        let description = axText(axValue(child, kAXDescriptionAttribute as String))
        if !description.isEmpty, description != "THERMOSTAT" {
          return description
        }
      }
      let nestedName = sheetAccessoryName(child)
      if !nestedName.isEmpty {
        return nestedName
      }
    }
  }
  return ""
}

func cgPoint(_ value: AnyObject?) -> CGPoint? {
  guard let value else { return nil }
  let axValue = value as! AXValue
  guard AXValueGetType(axValue) == .cgPoint else { return nil }
  var point = CGPoint.zero
  guard AXValueGetValue(axValue, .cgPoint, &point) else { return nil }
  return point
}

func cgSize(_ value: AnyObject?) -> CGSize? {
  guard let value else { return nil }
  let axValue = value as! AXValue
  guard AXValueGetType(axValue) == .cgSize else { return nil }
  var size = CGSize.zero
  guard AXValueGetValue(axValue, .cgSize, &size) else { return nil }
  return size
}

func click(at point: CGPoint) throws {
  guard let source = CGEventSource(stateID: .combinedSessionState) else {
    throw HelperError(description: "Could not create mouse event source.")
  }

  let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
  let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
  down?.post(tap: .cghidEventTap)
  up?.post(tap: .cghidEventTap)
}

func clickElementCenter(_ element: AXUIElement) throws {
  guard
    let position = cgPoint(axValue(element, kAXPositionAttribute as String)),
    let size = cgSize(axValue(element, kAXSizeAttribute as String))
  else {
    throw HelperError(description: "ControllerForHomeKit did not expose screen bounds for the thermostat row.")
  }

  let center = CGPoint(x: position.x + (size.width / 2), y: position.y + (size.height / 2))
  try click(at: center)
}

func deepestScrollableElement(in element: AXUIElement, depth: Int = 0) -> (element: AXUIElement, depth: Int)? {
  guard depth <= 12 else { return nil }

  var bestMatch: (element: AXUIElement, depth: Int)?
  var actionNamesCF: CFArray?
  if AXUIElementCopyActionNames(element, &actionNamesCF) == .success,
     let actions = actionNamesCF as? [String],
     actions.contains("AXScrollDownByPage") {
    bestMatch = (element, depth)
  }

  if let children = axValue(element, kAXChildrenAttribute as String) as? [AXUIElement] {
    for child in children {
      if let nested = deepestScrollableElement(in: child, depth: depth + 1),
         nested.depth >= (bestMatch?.depth ?? -1) {
        bestMatch = nested
      }
    }
  }

  return bestMatch
}

func revealTemperatureControls(in sheet: AXUIElement) throws -> [PopupCandidate] {
  var popupCandidates = collectPopupCandidates(in: sheet)
  if !popupCandidates.isEmpty {
    return popupCandidates
  }

  guard let scrollTarget = deepestScrollableElement(in: sheet)?.element else {
    throw HelperError(description: "ControllerForHomeKit did not expose a scrollable thermostat details container.")
  }

  for _ in 0..<4 {
    let scrollError = AXUIElementPerformAction(scrollTarget, "AXScrollDownByPage" as CFString)
    guard scrollError == .success else {
      throw HelperError(description: "Could not scroll the ControllerForHomeKit thermostat details view (AX error \(scrollError.rawValue)).")
    }
    usleep(350_000)
    popupCandidates = collectPopupCandidates(in: sheet)
    if !popupCandidates.isEmpty {
      return popupCandidates
    }
  }

  throw HelperError(description: "ControllerForHomeKit did not expose a thermostat temperature control in the current sheet.")
}

func typeText(_ text: String) throws {
  guard let source = CGEventSource(stateID: .combinedSessionState) else {
    throw HelperError(description: "Could not create keyboard event source.")
  }

  for scalar in text.unicodeScalars {
    let unicodeScalar = UniChar(scalar.value)
    let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true)
    down?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [unicodeScalar])
    down?.post(tap: .cghidEventTap)

    let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
    up?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [unicodeScalar])
    up?.post(tap: .cghidEventTap)
    usleep(20_000)
  }
}

func pressReturn() throws {
  guard let source = CGEventSource(stateID: .combinedSessionState) else {
    throw HelperError(description: "Could not create keyboard event source.")
  }
  let keyCode: CGKeyCode = 36
  CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true)?.post(tap: .cghidEventTap)
  CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false)?.post(tap: .cghidEventTap)
}

func activateControllerApp() throws -> AXUIElement {
  guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.janandre.HomeKitTimers").first else {
    throw HelperError(description: "ControllerForHomeKit is not running.")
  }

  _ = app.activate()
  usleep(350_000)
  return AXUIElementCreateApplication(app.processIdentifier)
}

func openThermostatSheetIfNeeded(in window: AXUIElement, preferredAccessoryName: String?) throws -> OpenedThermostatSheet {
  if let existingSheet = findExistingSheet(in: window) {
    let accessoryName = sheetAccessoryName(existingSheet)
    return OpenedThermostatSheet(accessoryName: accessoryName, sheet: existingSheet)
  }

  let thermostatRows = collectThermostatRows(in: window)
  guard let targetRow = preferredThermostatRow(from: thermostatRows, preferredName: preferredAccessoryName) else {
    throw HelperError(description: "ControllerForHomeKit did not expose a thermostat accessory in the Accessories view.")
  }

  try clickElementCenter(targetRow.element)

  for _ in 0..<10 {
    usleep(150_000)
    if let openedSheet = findExistingSheet(in: window) {
      let accessoryName = sheetAccessoryName(openedSheet)
      return OpenedThermostatSheet(accessoryName: accessoryName.isEmpty ? targetRow.name : accessoryName, sheet: openedSheet)
    }
  }

  throw HelperError(description: "Could not open the thermostat details sheet for \(targetRow.name) in ControllerForHomeKit.")
}

func preferredPopup(from candidates: [PopupCandidate]) -> PopupCandidate? {
  let preferredLabels = [
    "Target Temperature",
    "Heating Threshold Temperature",
    "Target Heating Threshold Temperature",
  ]

  for label in preferredLabels {
    if let match = candidates.first(where: { $0.label == label }) {
      return match
    }
  }

  return candidates.first
}

func roundedFahrenheitText(_ value: String) -> String {
  let match = value.range(of: #"[-+]?\d+(?:\.\d+)?"#, options: .regularExpression)
  guard let match else { return value }
  let number = Double(value[match]) ?? 0
  return String(Int(number.rounded()))
}

func runSetTemperature(requestedTemperatureF: Int, preferredAccessoryName: String?) throws {
  let appElement = try activateControllerApp()
  let window = try findFirstWindow(for: appElement)
  let openedTarget = try openThermostatSheetIfNeeded(in: window, preferredAccessoryName: preferredAccessoryName)
  let sheet = openedTarget.sheet

  let beforeCandidates = try revealTemperatureControls(in: sheet)
  guard let targetPopup = preferredPopup(from: beforeCandidates) else {
    throw HelperError(description: "ControllerForHomeKit did not expose a thermostat temperature control in the current sheet.")
  }

  let beforeDescription = targetPopup.description
  let pressError = AXUIElementPerformAction(targetPopup.element, kAXPressAction as CFString)
  guard pressError == .success else {
    throw HelperError(description: "Could not open the ControllerForHomeKit target temperature menu (AX error \(pressError.rawValue)).")
  }

  usleep(300_000)
  try typeText(String(requestedTemperatureF))
  usleep(80_000)
  try pressReturn()
  usleep(450_000)

  let afterCandidates = collectPopupCandidates(in: sheet)
  let afterPopup = preferredPopup(from: afterCandidates)
  let afterDescription = afterPopup?.description ?? ""
  let afterLabel = afterPopup?.label ?? targetPopup.label
  let accessoryName = openedTarget.accessoryName.isEmpty ? (preferredAccessoryName ?? "") : openedTarget.accessoryName

  let payload: [String: String] = [
    "ok": "true",
    "accessoryName": accessoryName,
    "label": afterLabel,
    "requestedTemperatureF": String(requestedTemperatureF),
    "beforeDescription": beforeDescription,
    "afterDescription": afterDescription,
    "roundedDisplay": roundedFahrenheitText(afterDescription),
  ]
  let data = try JSONSerialization.data(withJSONObject: payload, options: [])
  if let text = String(data: data, encoding: .utf8) {
    print(text)
  }
}

do {
  if CommandLine.arguments.count < 2 {
    throw HelperError(description: "Usage: controllerThermostatHelper.swift <temperatureF> [accessoryName]")
  }
  let targetArgument = CommandLine.arguments[1]
  guard let target = Int(targetArgument) ?? Double(targetArgument).map({ Int($0.rounded()) }) else {
    throw HelperError(description: "A numeric Fahrenheit target is required.")
  }
  let accessoryName = CommandLine.arguments.count >= 3 ? CommandLine.arguments[2] : ProcessInfo.processInfo.environment["JASPER_HOMEKIT_THERMOSTAT_ACCESSORY_NAME"]
  try runSetTemperature(requestedTemperatureF: target, preferredAccessoryName: accessoryName)
} catch {
  fputs("ERROR: \((error as? HelperError)?.description ?? error.localizedDescription)\n", stderr)
  exit(1)
}
