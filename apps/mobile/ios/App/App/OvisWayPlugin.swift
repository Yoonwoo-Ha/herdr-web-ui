import Capacitor
import Foundation
import OvisHomeCore
import OvisWay
import WebKit

/// The way to a PC from any network for the app's own page (next/bridge/tunnel.ts), in a build that has it. What a
/// PC has is asked through a door on 127.0.0.1 that `open` names, not through here. BridgeGate lets only the shell's
/// pages call it: that of a PC, or a frame, would hear of the doors to all other PCs.
@objc(OvisWayPlugin)
public class OvisWayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OvisWayPlugin"
    public let jsName = "OvisWay"
    public let pluginMethods: [CAPPluginMethod] = ["key", "drop", "keep", "open", "close", "again", "file", "only"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let tunnels = Tunnels.shared
    private var pageObserver: NSObjectProtocol?
    private var last: Task<Void, Never>?
    /// The rule that this web view has.
    var rule: WKContentRuleList?

    public override func load() {
        tunnels?.hears { [weak self] pc, state, doors in
            // a way that the page may not ask at is down for it, and it takes another one
            self?.tell(doors) { self?.notifyListeners("changed", data: ["pc": pc, "state": $0 ? state : #"{"phase":"off","door":"http://127.0.0.1:0"}"#]) }
        }
        // whatever the page before it held open, in the web view before this one or in this
        tunnels?.left()
        pageObserver = NotificationCenter.default.addObserver(forName: .ovisPageCommitted, object: nil, queue: nil) { [tunnels] _ in tunnels?.left() }
    }

    deinit {
        if let pageObserver { NotificationCenter.default.removeObserver(pageObserver) }
    }

    /// Lets the page ask at the doors there are now, then tells it whether it may, one after the other. Not a page that
    /// came instead: it may be a PC's own.
    private func tell(_ doors: Set<Int>, _ how: @escaping (_ may: Bool) -> Void) {
        DispatchQueue.main.async {
            OvisSsh.doors = doors
            let before = self.last
            self.last = Task { @MainActor in
                await before?.value
                var may = true
                do {
                    let now = try await OvisSsh.rule(self.rule)
                    if let now, now !== self.rule, let controller = self.webView?.configuration.userContentController {
                        controller.removeAllContentRuleLists()
                        controller.add(now)
                        self.rule = now
                    }
                } catch { may = false }
                if Home.sameOrigin(self.webView?.url, PCStore.shellOrigin) { how(may) }
            }
        }
    }

    private func ask(_ call: CAPPluginCall, more: String = "") {
        guard let tunnels, let shell = PCStore.shellOrigin, let scheme = shell.scheme, let host = shell.host else {
            call.reject("This build has no page of its own")
            return
        }
        tunnels.ask(call.methodName, pc: call.getString("pc") ?? "", more: more, origin: "\(scheme)://\(host)") { [weak self] said, doors in
            self?.tell(doors) { may in
                guard may else { return call.reject("The page may not ask at this phone's own ports") }
                switch said {
                case let .success(said): call.resolve(["is": said.map { $0 as Any } ?? NSNull()])
                case let .failure(error): call.reject(error.localizedDescription)
                }
            }
        }
    }

    /// The key that a PC is to know this phone by.
    @objc func key(_ call: CAPPluginCall) { ask(call) }
    /// Forgets the key to a PC: the next one is new.
    @objc func drop(_ call: CAPPluginCall) { ask(call) }
    /// Where a PC is to be found, as it says itself: a JSON list.
    @objc func keep(_ call: CAPPluginCall) { ask(call, more: call.getString("addresses") ?? "") }
    /// The state of the line to a PC, which is held from now until `close`: a JSON object with the door the page asks it at. Refused where the phone does not know yet where the PC is.
    @objc func open(_ call: CAPPluginCall) { ask(call) }
    @objc func close(_ call: CAPPluginCall) { ask(call) }
    @objc func again(_ call: CAPPluginCall) { ask(call) }
    /// The address of one file of a PC, for a picture or a frame.
    @objc func file(_ call: CAPPluginCall) { ask(call, more: call.getString("path") ?? "") }
    /// Drops the keys of all PCs but those in `pcs`, a JSON list.
    @objc func only(_ call: CAPPluginCall) { ask(call, more: call.getString("pcs") ?? "") }
}
