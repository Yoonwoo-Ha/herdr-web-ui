import UIKit
import Capacitor

/// What the page cannot read itself: whether the window is of the regular width size class, as the
/// foldable iPhone's open display is and its cover display and every other iPhone held upright are
/// not. The page lays its header into the status bar's band from this and the safe area it reads
/// (src/lib/foldRail.ts), instead of telling the device by its size.
@objc(OvisLayoutPlugin)
public class OvisLayoutPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "OvisLayoutPlugin"
    public let jsName = "OvisLayout"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise)
    ]

    @objc func get(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let traits = self.bridge?.viewController?.view.traitCollection
            call.resolve(["wide": traits?.horizontalSizeClass == .regular])
        }
    }
}
