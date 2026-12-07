import CoreGraphics
import Foundation

struct PointerCommand: Decodable {
  let type: String
  let x: Double?
  let y: Double?
}

enum HelperError: Error {
  case missingEventSource
}

let source = CGEventSource(stateID: .combinedSessionState)
var mouseDown = false

func displayBounds() -> CGRect {
  CGDisplayBounds(CGMainDisplayID())
}

func clampPoint(x: Double?, y: Double?) -> CGPoint {
  let bounds = displayBounds()
  let resolvedX = min(max(CGFloat(x ?? Double(bounds.midX)), bounds.minX), bounds.maxX - 1)
  let resolvedY = min(max(CGFloat(y ?? Double(bounds.midY)), bounds.minY), bounds.maxY - 1)
  return CGPoint(x: resolvedX, y: resolvedY)
}

func postMouse(_ type: CGEventType, point: CGPoint) throws {
  guard let source else {
    throw HelperError.missingEventSource
  }
  guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left) else {
    throw HelperError.missingEventSource
  }
  event.post(tap: .cghidEventTap)
}

func releaseMouse(at point: CGPoint) {
  if mouseDown {
    try? postMouse(.leftMouseUp, point: point)
    mouseDown = false
  }
}

print("READY")
fflush(stdout)

while let line = readLine() {
  guard let data = line.data(using: .utf8) else {
    continue
  }

  do {
    let command = try JSONDecoder().decode(PointerCommand.self, from: data)
    let point = clampPoint(x: command.x, y: command.y)

    switch command.type {
    case "move":
      try postMouse(mouseDown ? .leftMouseDragged : .mouseMoved, point: point)
    case "down":
      if !mouseDown {
        try postMouse(.leftMouseDown, point: point)
        mouseDown = true
      }
    case "up", "lost", "stop":
      releaseMouse(at: point)
    default:
      break
    }

    print("OK")
    fflush(stdout)
  } catch {
    print("ERR \(error)")
    fflush(stdout)
  }
}

releaseMouse(at: clampPoint(x: nil, y: nil))
