import Capacitor
import Foundation
import OvisHomeCore
import OvisPushCore
import UIKit
import UserNotifications

/// The endpoint is the relay's for this phone's APNs token, one
/// per PC (PcSlots), as the relay pins each endpoint to the PC's key; the token itself stays at the relay.
/// The keys are the phone's (OvisPushCore), shared with the extension that decrypts
/// (OvisNotifications).
@objc(OvisPushPlugin)
public class OvisPushPlugin: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    public let identifier = "OvisPushPlugin"
    public let jsName = "OvisPush"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "checkPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "subscribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSubscription", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unsubscribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listAlerts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismiss", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "subscribeAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unsubscribeAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeRing", returnType: CAPPluginReturnPromise)
    ]

    /// The account's doorbell (subscribeAccount), and what an app from before PcSlots kept for each page's address.
    private typealias Endpoint = PcSlots.Kept

    private enum Failure: Error { case registration, relay, configuration }
    private var tokenWaiters: [CheckedContinuation<String, Error>] = []
    private var tokenTimeout: DispatchWorkItem?

    public override func load() {
        bridge?.notificationRouter.pushNotificationHandler = self
        NotificationCenter.default.addObserver(self, selector: #selector(registered(_:)),
                                               name: .capacitorDidRegisterForRemoteNotifications, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(registrationFailed(_:)),
                                               name: .capacitorDidFailToRegisterForRemoteNotifications, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    public func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    public func didReceive(response: UNNotificationResponse) {
        Self.tapped(response)
    }

    /// The alert last opened, by its request's identifier: a tap that launched the app may come both ways (the scene's
    /// connection options and the notification centre's delegate), and opens once.
    private static var lastTapped: String?

    /// The person tapped an alert, here or as it launched the app (SceneDelegate): its pane opens on the PC that sent
    /// it (HerdrBridgeViewController.openAlert). What decides is the PC's own encrypted alert, opened again here with
    /// the phone's keys, never what the notification shows: nothing unencrypted in it steers the app, and a tap works
    /// where the extension ran out of time. An alert's other actions, and a dismissal, open nothing.
    static func tapped(_ response: UNNotificationResponse) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let request = response.notification.request
        let open = {
            guard request.identifier != lastTapped else { return }
            lastTapped = request.identifier
            guard let plain = opened(request.content) else { return }
            if Alert.accountRing(plain) {
                HerdrBridgeViewController.openRing()
                return
            }
            guard let alert = Alert.payload(plain) else { return }
            HerdrBridgeViewController.openAlert(alert, stored: slots().sender(alert.endpoint)?.pages ?? [])
        }
        if Thread.isMainThread { open() } else { DispatchQueue.main.async(execute: open) }
    }

    /// The PC's own alert in a notification, opened with the phone's keys, or nil for one that is none of a PC's.
    private static func opened(_ content: UNNotificationContent) -> Data? {
        guard let sealed = content.userInfo["ovis"] as? String, let message = Data(base64Encoded: sealed),
              let keys = try? keyStore().read() else { return nil }
        return try? WebPushDecrypt.decrypt(message, keys: keys)
    }

    private func permission(_ status: UNAuthorizationStatus) -> String {
        switch status {
        case .notDetermined: return "prompt"
        case .denied: return "denied"
        case .authorized, .provisional, .ephemeral: return "granted"
        @unknown default: return "denied"
        }
    }

    @objc public override func checkPermissions(_ call: CAPPluginCall) {
        Task {
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            call.resolve(["notifications": permission(settings.authorizationStatus)])
        }
    }

    @objc public override func requestPermissions(_ call: CAPPluginCall) {
        Task {
            do {
                _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                let settings = await UNUserNotificationCenter.current().notificationSettings()
                call.resolve(["notifications": permission(settings.authorizationStatus)])
            } catch { call.reject("Could not request notifications", "failed") }
        }
    }

    /// The PC whose page asks (Home.alertsPc: a relay PC by its page's own scope, also in the hosted app kept as the PC),
    /// only where a PC's own page is on screen. While the person chooses another way the PC stays current, but the page
    /// asking is the hosted Connect a PC screen or the app's own, which get what a page with no PC gets: no subscription
    /// to read, replace or forget.
    @MainActor private var shownPc: String? {
        guard let shown = bridge?.viewController as? HerdrBridgeViewController, shown.showsPc else { return nil }
        return Home.alertsPc(shown.webView?.url, current: PCStore.current, appOrigin: PCStore.shellOrigin)
    }

    /// `renew`: the page has its PC drop the endpoints it had before (`earlier` in the answer, apps/web/bridge/lib/push.ts
    /// subscribeApp), so one that grows old is replaced before the relay drops it. A page that does not say so keeps the
    /// old one: its PC would ring twice.
    @objc func subscribe(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let page = shownPc else {
                call.reject("Push needs an open PC", "no_pc")
                return
            }
            guard let vapidKey = vapidKey(call) else {
                call.reject("applicationServerKey must be the PC's VAPID public key", "invalid_key")
                return
            }
            do {
                let center = UNUserNotificationCenter.current()
                var settings = await center.notificationSettings()
                if settings.authorizationStatus == .notDetermined {
                    _ = try await center.requestAuthorization(options: [.alert, .sound])
                    settings = await center.notificationSettings()
                }
                guard permission(settings.authorizationStatus) == "granted" else {
                    call.reject("Notifications are off for Ovis", "permission")
                    return
                }
                let keys = try keyStore().getOrCreate()
                let renew = call.getBool("renew") == true
                let entry = try await pcEndpoint(for: vapidKey, page: page, renew: renew)
                guard shownPc == page else {
                    call.reject("Push needs an open PC", "no_pc")
                    return
                }
                var slots = Self.slots()
                let saved = slots.save(vapidKey, page: page, endpoint: entry.endpoint, token: entry.token, environment: entry.environment, now: Date().timeIntervalSince1970, one: renew)
                try Self.keep(slots)
                call.resolve(["subscription": subscription(entry.endpoint, keys), "earlier": saved.was])
            } catch { call.reject("Could not set up push", "failed") }
        }
    }

    /// The account's doorbell (apps/web/bridge/lib/account/doorbell.ts): this phone at the relay for the account service's key, kept
    /// apart from every PC's endpoint. It never asks for notifications: it answers `permission` unless they are allowed.
    /// Any page with the bridge may call it, as `subscribe`: what it hands back is an endpoint pinned to the key the page
    /// named and the phone's one key pair, which every PC this phone subscribed for holds already.
    @objc func subscribeAccount(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let vapidKey = vapidKey(call) else {
                call.reject("applicationServerKey must be the account service's VAPID public key", "invalid_key")
                return
            }
            let settings = await UNUserNotificationCenter.current().notificationSettings()
            guard permission(settings.authorizationStatus) == "granted" else {
                call.reject("Notifications are off for Ovis", "permission")
                return
            }
            do {
                let keys = try keyStore().getOrCreate()
                let entry = try await endpoint(for: vapidKey, saved: savedEndpoint(Self.accountKey))
                UserDefaults.standard.set(try JSONEncoder().encode(entry), forKey: Self.accountKey)
                call.resolve(["subscription": subscription(entry.endpoint, keys)])
            } catch { call.reject("Could not set up push", "failed") }
        }
    }

    /// The doorbell's endpoint is forgotten once the sign-in is gone, which the account service was told first.
    @objc func unsubscribeAccount(_ call: CAPPluginCall) {
        Task { @MainActor in
            UserDefaults.standard.removeObject(forKey: Self.accountKey)
            call.resolve()
        }
    }

    /// A ring tapped and not answered yet (HerdrBridgeViewController.openRing), in memory only: the shell's page looks at
    /// it (`keep`), and takes it once its answer is decided (apps/web/bridge/lib/account/doorbell.ts).
    static var ringTapped = false

    @objc func takeRing(_ call: CAPPluginCall) {
        let keep = call.getBool("keep") ?? false
        Task { @MainActor in
            let ring = Self.ringTapped
            if !keep { Self.ringTapped = false }
            call.resolve(["ring": ring])
        }
    }

    /// `applicationServerKey`, when it is an uncompressed P-256 point in base64url, as the Push API takes one.
    private func vapidKey(_ call: CAPPluginCall) -> String? {
        guard let key = call.getString("applicationServerKey"), key.range(of: "^[A-Za-z0-9_-]+={0,2}$", options: .regularExpression) != nil,
              let point = decodeURL(key), point.count == 65, point.first == 4 else { return nil }
        return key
    }

    /// The relay's endpoint for `vapidKey`: `saved` while the device token, the key and the APNs environment it was made
    /// for still hold, else a new one.
    @MainActor private func endpoint(for vapidKey: String, saved: Endpoint?) async throws -> Endpoint {
        let token = try await deviceToken()
        let environment = try apnsEnvironment()
        if let saved, saved.token == token, saved.vapidKey == vapidKey, saved.environment == environment { return saved }
        let endpoint = try await register(token: token, vapidKey: vapidKey, environment: environment)
        return Endpoint(endpoint: endpoint, token: token, vapidKey: vapidKey, environment: environment)
    }

    /// The PC's endpoint: the kept one while it was made for this device token and environment, and with `renew` a new one
    /// in time, where the relay gives it.
    @MainActor private func pcEndpoint(for vapidKey: String, page: String, renew: Bool) async throws -> Endpoint {
        let kept = Self.slots().of(vapidKey, page: page)
        let saved = kept.map { Endpoint(endpoint: $0.endpoint, token: $0.token, vapidKey: vapidKey, environment: $0.environment) }
        let entry = try await endpoint(for: vapidKey, saved: saved)
        guard renew, let kept, entry.endpoint == kept.endpoint, kept.ageing(Date().timeIntervalSince1970) else { return entry }
        return (try? await endpoint(for: vapidKey, saved: nil)) ?? entry
    }

    @objc func getSubscription(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                guard let page = shownPc, let saved = Self.slots().held(page) else {
                    call.resolve(["subscription": NSNull()])
                    return
                }
                if call.getBool("endpointOnly") == true {
                    call.resolve(["subscription": ["endpoint": saved.endpoint], "earlier": saved.was])
                    return
                }
                guard let keys = try keyStore().read() else {
                    call.resolve(["subscription": NSNull()])
                    return
                }
                call.resolve(["subscription": subscription(saved.endpoint, keys)])
            } catch PushKeyStore.Failure.damaged {
                call.resolve(["subscription": NSNull()])
            } catch { call.reject("The push keys could not be read", "failed") }
        }
    }

    @objc func unsubscribe(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                if let page = shownPc {
                    var slots = Self.slots()
                    slots.remove(page)
                    try Self.keep(slots)
                }
                call.resolve()
            } catch { call.reject("Could not forget the endpoint", "failed") }
        }
    }

    /// { alerts: [{ id, pane_id, machine_id, kind }] }: the open PC's pane alerts up on this phone, never another PC's, for
    /// its page to close those that are over (apps/web/bridge/lib/notifications.ts closeAlerts). An alert that does not say
    /// which PC sent it (an older PC) is not listed, and stays.
    @objc func listAlerts(_ call: CAPPluginCall) {
        Task { @MainActor in
            let alerts = await openPcAlerts()
            call.resolve(["alerts": alerts.map { id, alert -> [String: Any] in
                ["id": id, "pane_id": alert.pane ?? "", "machine_id": alert.machine as Any? ?? NSNull(), "kind": alert.kind as Any? ?? NSNull()]
            }])
        }
    }

    /// Closes the open PC's alerts of `ids` (listAlerts), each alone: every push has an identifier of its own.
    @objc func dismiss(_ call: CAPPluginCall) {
        let ids = Set((call.getArray("ids") ?? []).compactMap { $0 as? String })
        Task { @MainActor in
            let over = await openPcAlerts().map { $0.id }.filter(ids.contains)
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: over)
            call.resolve()
        }
    }

    @MainActor private func openPcAlerts() async -> [(id: String, alert: Alert.Payload)] {
        guard let page = shownPc, let pc = Self.slots().at(page) else { return [] }
        return await UNUserNotificationCenter.current().deliveredNotifications().compactMap { delivered in
            guard let alert = Self.opened(delivered.request.content).flatMap(Alert.payload), alert.pane?.isEmpty == false,
                  pc.had(alert.endpoint) else { return nil }
            return (delivered.request.identifier, alert)
        }
    }

    /// What an app from before PcSlots kept its endpoints under, by page address.
    private static let endpointPrefix = "ovis.push.endpoint."

    private static let slotsKey = "ovis.push.pcs"

    /// The doorbell's slot: no PC's.
    private static let accountKey = "ovis.push.account"

    /// The PCs' endpoints. What an app from before the slots kept is read as slots until the next change writes them.
    private static func slots() -> PcSlots {
        let defaults = UserDefaults.standard
        if let data = defaults.data(forKey: slotsKey) { return (try? JSONDecoder().decode(PcSlots.self, from: data)) ?? PcSlots() }
        var kept: [String: Endpoint] = [:]
        for (key, value) in defaults.dictionaryRepresentation() where key.hasPrefix(endpointPrefix) {
            guard let data = value as? Data, let entry = try? JSONDecoder().decode(Endpoint.self, from: data) else { continue }
            kept[String(key.dropFirst(endpointPrefix.count))] = entry
        }
        return PcSlots(migrating: kept)
    }

    private static func keep(_ slots: PcSlots) throws {
        let defaults = UserDefaults.standard
        defaults.set(try JSONEncoder().encode(slots), forKey: slotsKey)
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(endpointPrefix) { defaults.removeObject(forKey: key) }
    }

    /// Whether the saved PC `key` has an endpoint: it may send this phone alerts.
    static func hasEndpoint(_ key: String) -> Bool { slots().at(key) != nil }

    /// The person removed the saved PC `key`.
    static func forgetEndpoint(_ key: String) {
        var next = slots()
        next.forget(key)
        try? keep(next)
    }

    private func savedEndpoint(_ key: String) -> Endpoint? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Endpoint.self, from: data)
    }

    private func keyStore() throws -> PushKeyStore { try Self.keyStore() }

    private static func keyStore() throws -> PushKeyStore {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "OvisPushKeychainGroup") as? String,
              !group.isEmpty else { throw Failure.configuration }
        return PushKeyStore(accessGroup: group)
    }

    private func subscription(_ endpoint: String, _ keys: PushKeys) -> [String: Any] {
        [
            "endpoint": endpoint,
            "expirationTime": NSNull(),
            "keys": ["p256dh": encodeURL(keys.publicPoint), "auth": encodeURL(keys.auth)]
        ]
    }

    private func encodeURL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    private func decodeURL(_ text: String) -> Data? {
        let base = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: base + String(repeating: "=", count: (4 - base.count % 4) % 4))
    }

    /// Register each time subscribe is asked: APNs can rotate the token since the last launch.
    @MainActor private func deviceToken() async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            tokenWaiters.append(continuation)
            guard tokenWaiters.count == 1 else { return }
            let timeout = DispatchWorkItem { [weak self] in
                self?.finishToken(.failure(Failure.registration))
            }
            tokenTimeout = timeout
            DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: timeout)
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    @objc private func registered(_ notification: Notification) {
        guard let data = notification.object as? Data else { return }
        let token = data.map { String(format: "%02x", $0) }.joined()
        DispatchQueue.main.async { self.finishToken(.success(token)) }
    }

    @objc private func registrationFailed(_ notification: Notification) {
        DispatchQueue.main.async { self.finishToken(.failure(Failure.registration)) }
    }

    private func finishToken(_ result: Result<String, Error>) {
        tokenTimeout?.cancel()
        tokenTimeout = nil
        let waiters = tokenWaiters
        tokenWaiters.removeAll()
        for waiter in waiters { waiter.resume(with: result) }
    }

    private func register(token: String, vapidKey: String, environment: String) async throws -> String {
        let relay = (Bundle.main.object(forInfoDictionaryKey: "OvisPushRelay") as? String) ?? "https://push.ovis.sh"
        guard let url = URL(string: relay + "/v1/register") else { throw Failure.configuration }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "token": token, "environment": environment, "vapid_key": vapidKey
        ])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 201,
              let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let endpoint = json["endpoint"] as? String,
              endpoint.hasPrefix(relay + "/v1/push/") else { throw Failure.relay }
        return endpoint
    }

    private func apnsEnvironment() throws -> String {
        #if targetEnvironment(simulator)
        return "sandbox"
        #else
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision") else {
            return "production"
        }
        // The signed provisioning envelope contains one XML plist with its entitlements.
        let data = try Data(contentsOf: url)
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8)),
              let profile = try PropertyListSerialization.propertyList(
                from: data.subdata(in: start.lowerBound..<end.upperBound), format: nil
              ) as? [String: Any],
              let entitlements = profile["Entitlements"] as? [String: Any],
              let environment = entitlements["aps-environment"] as? String else {
            throw Failure.configuration
        }
        return environment == "development" ? "sandbox" : "production"
        #endif
    }
}
