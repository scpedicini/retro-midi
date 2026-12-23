import AppKit

/// A Windows 3.1-style modal "About" box, drawn in the same pixels as the main window.
final class AboutDialog {
    static func run(over parent: NSWindow?, scale: CGFloat) {
        let view = AboutView(scale: scale)
        let window = RetroWindow(contentRect: NSRect(origin: .zero, size: view.frame.size),
                                 styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = view
        window.hasShadow = true
        window.isReleasedWhenClosed = false
        if let p = parent {
            window.setFrameOrigin(NSPoint(x: p.frame.midX - view.frame.width / 2,
                                          y: p.frame.midY - view.frame.height / 2))
        } else {
            window.center()
        }
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
        NSApp.runModal(for: window)
        window.orderOut(nil)
        parent?.makeKeyAndOrderFront(nil)
    }
}

final class AboutView: NSView {
    private enum Part: Equatable { case title, controlBox, ok }

    static let W = 304
    private let scale: CGFloat
    private let canvas: PixelCanvas
    private let lines: [(String, Bool)]     // (text, bold); "-" draws a divider
    private let textX = 52
    private var pressed: Part?
    private var pressedInside = false
    private var okRect = IRect(x: 0, y: 0, w: 0, h: 0)

    static var version: String {
        let info = Bundle.main.infoDictionary
        guard let v = info?["CFBundleShortVersionString"] as? String else { return "Development build" }
        return "Version \(v)" + ((info?["CFBundleVersion"] as? String).map { " (build \($0))" } ?? "")
    }

    private static func content(version: String) -> [(String, Bool)] { [
        ("RetroMIDI", true),
        (version, false),
        ("", false),
        ("Plays MIDI files the way old Windows PCs did.", false),
        ("", false),
        ("Windows 3.1: Yamaha OPL2 FM with the MSADLIB.DRV instrument patches.", false),
        ("Windows 95: Yamaha OPL3 FM with the Win9x FM driver patches.", false),
        ("Windows 98/XP: Microsoft GS Wavetable samples (GM.DLS).", false),
        ("Roland Sound Canvas: original SC-55 ROMs.", false),
        ("IBM PC speaker: one timer square wave through a 2.25-inch cone.", false),
        ("-", false),
        ("FM synthesis: libADLMIDI by Wohlstand", false),
        ("Sample playback: FluidSynth", false),
        ("88emu (gearmulator) by The Usual Suspects, with Nuked-SC55 by nukeykt", false),
        ("", false),
        ("Free software under the GNU GPL version 3. Source code and licenses: github.com/scpedicini/retro-midi", false),
    ] }

    init(scale: CGFloat, version: String = AboutView.version) {
        self.scale = scale
        // Wrap once with a scratch canvas to find the height.
        let probe = PixelCanvas(width: 1, height: 1)
        var wrapped: [(String, Bool)] = []
        for (text, bold) in Self.content(version: version) {
            if text.isEmpty || text == "-" { wrapped.append((text, bold)); continue }
            for line in probe.wrap(text, width: Self.W - 52 - 14) { wrapped.append((line, bold)) }
        }
        lines = wrapped
        let textH = lines.reduce(0) { $0 + ($1.0 == "-" ? 9 : ($1.0.isEmpty ? 6 : 12)) }
        let h = 20 + 12 + textH + 14 + 24 + 10
        canvas = PixelCanvas(width: Self.W, height: h)
        super.init(frame: NSRect(x: 0, y: 0, width: CGFloat(Self.W) * scale, height: CGFloat(h) * scale))
    }

    required init?(coder: NSCoder) { fatalError() }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private func render() {
        let c = canvas, W = Self.W, H = canvas.height
        c.fill(0, 0, W, H, Pal.white)
        c.frame(IRect(x: 0, y: 0, w: W, h: H), Pal.black)
        // Title bar: control box and caption (dialogs have no minimize/maximize).
        c.controlBox(1, 1, open: false)
        c.vline(19, 1, 18, Pal.black)
        c.caption(IRect(x: 20, y: 1, w: W - 21, h: 18), "About RetroMIDI", active: window?.isKeyWindow ?? true)
        c.hline(1, W - 2, 19, Pal.black)

        c.appIcon(12, 30)
        var y = 32
        for (text, bold) in lines {
            if text == "-" {
                c.hline(textX, W - 14, y + 4, Pal.black)
                y += 9
            } else if text.isEmpty {
                y += 6
            } else {
                c.text(text, textX, y, Pal.black, bold: bold)
                y += 12
            }
        }
        okRect = IRect(x: (W - 64) / 2, y: H - 10 - 24, w: 64, h: 24)
        c.button(okRect, "OK", pressed: pressed == .ok && pressedInside, isDefault: true)
    }

    override func draw(_ dirtyRect: NSRect) {
        render()
        guard let img = canvas.image(), let g = NSGraphicsContext.current?.cgContext else { return }
        g.saveGState()
        g.interpolationQuality = .none
        g.translateBy(x: 0, y: bounds.height)
        g.scaleBy(x: 1, y: -1)
        g.draw(img, in: CGRect(origin: .zero, size: bounds.size))
        g.restoreGState()
    }

    private func part(at e: NSEvent) -> Part? {
        let p = convert(e.locationInWindow, from: nil)
        let x = Int(floor(p.x / scale)), y = Int(floor(p.y / scale))
        if okRect.contains(x, y) { return .ok }
        if IRect(x: 1, y: 1, w: 18, h: 18).contains(x, y) { return .controlBox }
        if IRect(x: 20, y: 1, w: Self.W - 21, h: 18).contains(x, y) { return .title }
        return nil
    }

    private func dismiss() {
        NSApp.stopModal()
    }

    override func mouseDown(with e: NSEvent) {
        switch part(at: e) {
        case .title: window?.performDrag(with: e)
        case .controlBox: dismiss()
        case .ok:
            pressed = .ok
            pressedInside = true
            needsDisplay = true
        case nil: break
        }
    }

    override func mouseDragged(with e: NSEvent) {
        guard pressed == .ok else { return }
        pressedInside = part(at: e) == .ok
        needsDisplay = true
    }

    override func mouseUp(with e: NSEvent) {
        defer { pressed = nil; pressedInside = false; needsDisplay = true }
        if pressed == .ok && part(at: e) == .ok { dismiss() }
    }

    override func keyDown(with e: NSEvent) {
        switch e.keyCode {
        case 36, 76, 53, 49: dismiss()            // Return, Enter, Esc, Space
        default:
            if e.charactersIgnoringModifiers?.lowercased() == "o" { dismiss() } else { super.keyDown(with: e) }
        }
    }

    /// For --snapshot: draws the dialog without a window.
    func snapshotImage() -> CGImage? {
        render()
        return canvas.image()
    }
}
