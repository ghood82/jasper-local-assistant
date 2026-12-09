import AVFoundation
import Foundation
import Speech

// Only small text events cross the pipe to the trusted dashboard. Audio stays in memory.
func emit(_ type: String, _ text: String = "") {
    let body = ["type": type, "text": String(text.prefix(4000))]
    if var data = try? JSONSerialization.data(withJSONObject: body) {
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
}

struct SpeechFailure: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

@available(macOS 26, *)
func listen(module: any SpeechModule, results: @escaping () async throws -> Void) async throws {
    let analyzer = SpeechAnalyzer(modules: [module])
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
        throw SpeechFailure("No compatible Mac speech format is available.")
    }
    try await analyzer.prepareToAnalyze(in: format)
    guard await AVCaptureDevice.requestAccess(for: .audio) else {
        throw SpeechFailure("Allow microphone access in System Settings to use Mac Voice.")
    }
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let from = input.outputFormat(forBus: 0)
    guard from.sampleRate > 0, from.channelCount > 0, let converter = AVAudioConverter(from: from, to: format) else {
        throw SpeechFailure("Mac Voice could not open the default microphone.")
    }
    let (stream, writer) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(16))
    input.installTap(onBus: 0, bufferSize: 2048, format: from) { buffer, _ in
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * format.sampleRate / from.sampleRate)) + 8
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
        var sent = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, state in
            if sent { state.pointee = .noDataNow; return nil }
            sent = true
            state.pointee = .haveData
            return buffer
        }
        if status != .error && output.frameLength > 0 { writer.yield(AnalyzerInput(buffer: output)) }
    }
    defer { engine.stop(); input.removeTap(onBus: 0); writer.finish() }
    try await analyzer.start(inputSequence: stream)
    try engine.start()
    emit("ready")
    try await results()
}

func legacy(_ mode: String) async throws {
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
          recognizer.supportsOnDeviceRecognition else {
        throw SpeechFailure("Enable English Dictation in System Settings > Keyboard, or press ⌘J to type or use macOS Dictation.")
    }
    if mode == "--availability" { emit("available", "system dictation"); return }
    let authorization = await withCheckedContinuation { continuation in
        SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
    }
    guard authorization == .authorized else { throw SpeechFailure("Allow Speech Recognition for Jasper in Privacy & Security, or use ⌘J.") }
    guard await AVCaptureDevice.requestAccess(for: .audio) else { throw SpeechFailure("Allow microphone access for Jasper in Privacy & Security, or use ⌘J.") }
    guard recognizer.supportsOnDeviceRecognition else { throw SpeechFailure("On-device English Dictation is unavailable.") }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.channelCount > 0, format.sampleRate > 0 else { throw SpeechFailure("Mac Voice could not open the default microphone.") }
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
    defer { engine.stop(); input.removeTap(onBus: 0); request.endAudio() }
    try engine.start()
    let (messages, writer) = AsyncThrowingStream<(String, Bool), Error>.makeStream(bufferingPolicy: .bufferingNewest(8))
    let task = recognizer.recognitionTask(with: request) { result, error in
        if let result {
            writer.yield((result.bestTranscription.formattedString, result.isFinal))
            if result.isFinal { writer.finish(); return }
        }
        if let error { writer.finish(throwing: error) }
    }
    defer { task.cancel() }
    emit("ready")
    // Dictation can keep a partial open until the audio stream ends. Finish the current
    // utterance after the recognizer has delivered the same words for a quiet interval.
    var endpoint: Task<Void, Never>?
    defer { endpoint?.cancel() }
    for try await (words, final) in messages {
        endpoint?.cancel()
        emit(final ? "final" : "partial", words)
        if final { return }
        if !words.isEmpty {
            endpoint = Task {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if !Task.isCancelled { writer.yield((words, true)); writer.finish() }
            }
        }
    }
}

@available(macOS 26, *)
func run(_ mode: String) async throws {
    let locales = await SpeechTranscriber.installedLocales
    let locale = locales.first(where: { $0.identifier == Locale.current.identifier && $0.language.languageCode?.identifier == "en" })
        ?? locales.first(where: { $0.identifier == "en_US" })
        ?? locales.first(where: { $0.language.languageCode?.identifier == "en" })
        ?? Locale(identifier: "en-US")
    let speech = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
    let dictation = DictationTranscriber(locale: locale, preset: .progressiveShortDictation)
    // Never request an asset installation. Either Apple's existing language assets suffice
    // or the caller receives an actionable error before the microphone is opened.
    if SpeechTranscriber.isAvailable, await AssetInventory.status(forModules: [speech]) == .installed {
        if mode == "--availability" { emit("available"); return }
        try await listen(module: speech) {
            for try await result in speech.results {
                emit(result.isFinal ? "final" : "partial", String(result.text.characters))
            }
        }
    } else if await AssetInventory.status(forModules: [dictation]) == .installed {
        if mode == "--availability" { emit("available"); return }
        try await listen(module: dictation) {
            for try await result in dictation.results {
                emit(result.isFinal ? "final" : "partial", String(result.text.characters))
            }
        }
    } else {
        try await legacy(mode)
    }
}

@main
struct MacSpeech {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        guard args.count == 1, ["--listen", "--availability", "--selftest"].contains(args[0]) else { exit(2) }
        if args[0] == "--selftest" { emit("partial", "test"); emit("final", "test"); return }
        if args[0] == "--listen" {
            // A closed parent pipe stops capture even if Electron exits unexpectedly.
            FileHandle.standardInput.readabilityHandler = { handle in
                if handle.availableData.isEmpty { exit(0) }
            }
        }
        do {
            if #available(macOS 26, *) { try await run(args[0]) } else { try await legacy(args[0]) }
            if args[0] == "--listen" { emit("end") }
        } catch {
            emit("error", (error as? SpeechFailure)?.message ?? "The on-device Mac speech service could not start or stopped unexpectedly.")
            exit(1)
        }
    }
}
