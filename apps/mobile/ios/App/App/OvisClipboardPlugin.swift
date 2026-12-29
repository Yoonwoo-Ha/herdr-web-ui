import Capacitor
import Foundation
import OvisHomeCore
import UIKit

/// Native iOS clipboard bridge for the terminal and input line (apps/web/bridge/lib/clipboard.ts).
/// WKWebView's navigator.clipboard fails on plain HTTP addresses, expires after asynchronous
/// OSC 52 round trips, and can refuse programmatic reads; UIPasteboard.general works across
/// every origin the app opens, while checking `hasStrings`/`hasImages` first avoids prompting
/// when the pasteboard holds no matching representation.
/// Android's twin: apps/mobile/android/app/src/main/java/sh/ovis/app/OvisClipboardPlugin.java.
@objc(OvisClipboardPlugin)
public class OvisClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OvisClipboardPlugin"
    public let jsName = "OvisClipboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "writeText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)
    ]

    private static let maxTextLength = 2 * 1024 * 1024
    private static let maxImageBytes = 20 * 1024 * 1024

    @objc func writeText(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("Text is required", "invalid_text")
            return
        }
        guard text.utf16.count <= Self.maxTextLength else {
            call.reject("Text is too large for the clipboard", "too_large")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve()
        }
    }

    @objc func readText(_ call: CAPPluginCall) {
        paste(call, includeImage: false)
    }

    @objc func read(_ call: CAPPluginCall) {
        paste(call, includeImage: true)
    }

    private func paste(_ call: CAPPluginCall, includeImage: Bool) {
        let sender = DirectCallGate.sender(call.callbackId)
        DispatchQueue.main.async {
            guard let sender, let controller = self.bridge?.viewController, controller.viewIfLoaded?.window != nil else {
                call.reject("Clipboard read is unavailable", "not_allowed")
                return
            }
            let policy = { BridgeGate.clipboardRead(sender: sender, visible: self.webView?.url, shell: PCStore.shellOrigin) }
            switch policy() {
            case .deny: call.reject("The requesting page changed", "not_allowed")
            case .allow: self.readBoard(call, includeImage: includeImage)
            case .confirm:
                guard controller.presentedViewController == nil else {
                    call.reject("Another sheet is open", "not_allowed")
                    return
                }
                let ko = Locale.preferredLanguages.first?.hasPrefix("ko") == true
                let sheet = UIAlertController(title: ko ? "클립보드 붙여넣기" : "Paste clipboard?",
                    message: ko ? "\(sender.absoluteString)에 붙여넣을까요?" : "Paste into \(sender.absoluteString)?", preferredStyle: .alert)
                sheet.addAction(UIAlertAction(title: ko ? "취소" : "Cancel", style: .cancel) { _ in call.reject("Paste cancelled", "cancelled") })
                sheet.addAction(UIAlertAction(title: ko ? "붙여넣기" : "Paste", style: .default) { _ in
                    guard controller.viewIfLoaded?.window != nil, policy() == .confirm else {
                        call.reject("The requesting page changed", "not_allowed")
                        return
                    }
                    self.readBoard(call, includeImage: includeImage)
                })
                controller.present(sheet, animated: true)
            }
        }
    }

    private func readBoard(_ call: CAPPluginCall, includeImage: Bool) {
        let board = UIPasteboard.general
        if board.hasStrings, let text = board.string, !text.isEmpty {
            call.resolve(["text": text])
            return
        }
        if includeImage, board.hasImages, let image = board.image, let png = image.pngData() {
            guard png.count <= Self.maxImageBytes else {
                call.reject("The clipboard image is too large", "too_large")
                return
            }
            call.resolve(["image": ["type": "image/png", "data": png.base64EncodedString()]])
            return
        }
        call.resolve(["text": ""])
    }
}
