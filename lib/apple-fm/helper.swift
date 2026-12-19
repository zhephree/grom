import Foundation
import FoundationModels

func emitJSON(_ object: [String: Any], to handle: FileHandle) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
          var text = String(data: data, encoding: .utf8) else { return }
    text += "\n"
    handle.write(text.data(using: .utf8)!)
}

func fail(_ code: String, _ message: String, extra: [String: Any] = [:], exitCode: Int32 = 1) -> Never {
    var object: [String: Any] = ["error": message, "code": code]
    for (key, value) in extra { object[key] = value }
    emitJSON(object, to: FileHandle.standardError)
    exit(exitCode)
}

func reasonName(_ reason: SystemLanguageModel.Availability.UnavailableReason) -> String {
    switch reason {
    case .deviceNotEligible: return "deviceNotEligible"
    case .appleIntelligenceNotEnabled: return "appleIntelligenceNotEnabled"
    case .modelNotReady: return "modelNotReady"
    @unknown default: return "unknown"
    }
}

func availabilityReason(_ model: SystemLanguageModel) -> String? {
    switch model.availability {
    case .available: return nil
    case .unavailable(let reason): return reasonName(reason)
    }
}

func runCheck() {
    let model = SystemLanguageModel.default
    var out: [String: Any] = [:]
    if let reason = availabilityReason(model) {
        out["available"] = false
        out["reason"] = reason
    } else {
        out["available"] = true
        out["reason"] = NSNull()
    }
    out["contextSize"] = model.contextSize
    out["osVersion"] = ProcessInfo.processInfo.operatingSystemVersionString
    out["supportsCurrentLocale"] = model.supportsLocale()
    if #available(macOS 27.0, *) {
        out["variant"] = model.variant.displayName
    }
    emitJSON(out, to: FileHandle.standardOutput)
}

func handleLanguageModelError(_ error: Error) {
    if #available(macOS 27.0, *), let lm = error as? LanguageModelError {
        switch lm {
        case .contextSizeExceeded(let info):
            fail("context_size_exceeded",
                 "prompt exceeds the on-device context window (\(info.tokenCount) tokens > \(info.contextSize))",
                 extra: ["tokenCount": info.tokenCount, "contextSize": info.contextSize], exitCode: 3)
        case .guardrailViolation:
            fail("guardrail_violation", "Apple Foundation Models refused the request (guardrail)", exitCode: 5)
        case .refusal(let info):
            fail("refusal", "Apple Foundation Models refused the request: \(String(describing: info))", exitCode: 5)
        case .rateLimited:
            fail("rate_limited", "Apple Foundation Models is rate limiting requests", exitCode: 7)
        case .timeout:
            fail("timeout", "Apple Foundation Models timed out", exitCode: 8)
        case .unsupportedLanguageOrLocale:
            fail("unsupported_language", "Apple Foundation Models does not support the current language or locale", exitCode: 6)
        case .unsupportedCapability(let info):
            fail("unsupported_capability", "unsupported capability: \(info.debugDescription)", exitCode: 6)
        case .unsupportedGenerationGuide(let info):
            fail("unsupported_guide", "unsupported generation guide: \(info.debugDescription)", exitCode: 6)
        case .unsupportedTranscriptContent(let info):
            fail("unsupported_content", "unsupported transcript content: \(info.debugDescription)", exitCode: 6)
        @unknown default:
            fail("generation_failed", String(describing: lm))
        }
    }
    let desc = String(describing: error)
    if desc.contains("exceededContextWindowSize") {
        fail("context_size_exceeded", desc, exitCode: 3)
    }
    if desc.contains("guardrailViolation") {
        fail("guardrail_violation", desc, exitCode: 5)
    }
    if desc.contains("unsupportedLanguageOrLocale") {
        fail("unsupported_language", desc, exitCode: 6)
    }
    if desc.contains("assetsUnavailable") || desc.contains("modelNotReady") {
        fail("unavailable", desc, exitCode: 4)
    }
    if desc.contains("timeout") || desc.contains("Timeout") {
        fail("timeout", desc, exitCode: 8)
    }
    fail("generation_failed", desc)
}

func runGeneration() async {
    let model = SystemLanguageModel.default
    if let reason = availabilityReason(model) {
        fail("unavailable", "Apple Foundation Models unavailable (\(reason))", extra: ["reason": reason], exitCode: 4)
    }
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let prompt = String(data: input, encoding: .utf8),
          !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        fail("empty_prompt", "no prompt provided on stdin")
    }
    let contextSize = model.contextSize
    precondition(contextSize > 0)
    var promptTokens: Int? = nil
    if #available(macOS 26.4, *) {
        do {
            promptTokens = try await model.tokenCount(for: prompt)
        } catch {
            handleLanguageModelError(error)
        }
    }
    // Leave room for the response; generation still fails cleanly if the
    // estimate is off by a few tokens.
    let reserve = min(max(512, contextSize / 4), 2048)
    if let used = promptTokens, used + reserve > contextSize {
        fail("context_size_exceeded",
             "prompt needs \(used) tokens; on-device context window is \(contextSize) tokens",
             extra: ["tokenCount": used, "contextSize": contextSize, "reserve": reserve], exitCode: 3)
    }
    let remaining = promptTokens.map { max(256, contextSize - $0 - 64) } ?? max(256, contextSize - reserve)
    let options = GenerationOptions(maximumResponseTokens: remaining)
    let session = LanguageModelSession(model: model)
    do {
        let response = try await session.respond(to: prompt, options: options)
        let content = response.content
        if let data = content.data(using: .utf8) {
            FileHandle.standardOutput.write(data)
        }
    } catch {
        handleLanguageModelError(error)
    }
}

@main
struct AppleFMHelper {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        if args.contains("--check") {
            runCheck()
            return
        }
        if args.contains("--version") {
            emitJSON(["model": "apple-fm"], to: FileHandle.standardOutput)
            return
        }
        await runGeneration()
    }
}
