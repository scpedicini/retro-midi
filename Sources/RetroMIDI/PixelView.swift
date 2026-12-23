import AppKit
import UniformTypeIdentifiers

enum Hit: Equatable {
    case controlBox, minimize, maximize, title, menu(Int)
    case play, pause, stop, open, track, speakers, radio(Int)
}

enum MenuID: Equatable {
    case bar(Int)
    case control
}

/// One line of a pixel drop-down menu. Titles mark their mnemonic with "&".
struct MenuEntry {
    var title = ""
    var enabled = true
    var checked = false
    var isSeparator = false
    var action: (() -> Void)?

    static let separator = MenuEntry(isSeparator: true)
}

/// The whole window, drawn as a Windows 3.1-style pixel bitmap and scaled up without smoothing.
/// Menus are drawn into the same bitmap, so they look and behave like Windows 3.1 menus.
final class PixelView: NSView, NSMenuItemValidation {
    /// Layout coordinates are 320x289; the bitmap drops the outer 4px, leaving a 1px black edge.
    static let layoutW = 320, layoutH = 289, inset = 4
    static let W = layoutW - 2 * inset, H = layoutH - 2 * inset
    static let midiExtensions: Set<String> = ["mid", "midi", "rmi", "kar", "smf"]

    let model: PlayerModel
    private let canvas = PixelCanvas(width: PixelView.W, height: PixelView.H)
    private(set) var scale: CGFloat = 2
    private var hits: [(Hit, IRect)] = []
    private var pressed: Hit?
    private var pressedInside = false
    private var dragFraction: Double?
    private var dropHover = false
    private var timer: Timer?
    private var observers: [NSObjectProtocol] = []

    // Menu state.
    private var openMenu: MenuID?
    private var menuEntries: [MenuEntry] = []
    private var menuHover: Int?
    private var menuItemRects: [IRect] = []
    private var menuRect: IRect?
    private var menuTitleRects: [IRect] = []

    private let menuTitles = ["&File", "&Synth", "&Mapper", "&Help"]
    // Track geometry, shared by drawing and hit-testing.
    private let trackX0 = 17, trackX1 = PixelView.layoutW - 18, thumbW = 11

    init(model: PlayerModel) {
        self.model = model
        super.init(frame: NSRect(x: 0, y: 0, width: CGFloat(Self.W) * 2, height: CGFloat(Self.H) * 2))
        registerForDraggedTypes([.fileURL])
    }

    required init?(coder: NSCoder) { fatalError() }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        timer?.invalidate()
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        guard let window else { return }
        let t = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.model.tick()
            // Only redraw when something visible changed (the clock, the thumb's pixel, state, text).
            let sig = self.sceneSignature()
            if sig != self.lastSignature {
                self.lastSignature = sig
                self.needsDisplay = true
            }
        }
        RunLoop.main.add(t, forMode: .common)   // keep the clock running behind dialogs
        timer = t
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] n in
                if n.name == NSWindow.didResignKeyNotification { self?.closeMenu() }
                self?.needsDisplay = true
            })
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect],
                                       owner: self, userInfo: nil))
    }

    private var lastSignature = ""

    private func sceneSignature() -> String {
        let pos = model.position, dur = model.duration
        let thumbPx = dur > 0 ? Int(Double(trackX1 - trackX0 + 1 - thumbW) * min(1, pos / dur)) : 0
        return "\(model.state)|\(Int(pos))|\(Int(dur))|\(thumbPx)|\(model.profile)|\(model.mapper)|"
            + "\(model.cheapSpeakers)|\(model.fileName ?? "")|\(model.statusText ?? "")"
    }

    private var isActive: Bool { window?.isKeyWindow ?? true }

    // MARK: Drawing

    override func draw(_ dirtyRect: NSRect) {
        renderScene()
        guard let img = canvas.image(), let g = NSGraphicsContext.current?.cgContext else { return }
        g.saveGState()
        g.interpolationQuality = .none
        g.translateBy(x: 0, y: bounds.height)
        g.scaleBy(x: 1, y: -1)
        g.draw(img, in: CGRect(origin: .zero, size: bounds.size))
        g.restoreGState()
    }

    func renderScene() {
        let c = canvas, W = Self.layoutW, H = Self.layoutH
        hits.removeAll()
        c.ctx.saveGState()
        c.ctx.translateBy(x: CGFloat(-Self.inset), y: CGFloat(-Self.inset))

        c.fill(0, 0, W, H, Pal.white)
        c.frame(IRect(x: 4, y: 4, w: W - 8, h: H - 8), Pal.black)

        drawTitleBar()
        drawMenuBar()
        drawInfoBox()
        drawTrack()
        drawTransport()
        drawHardwareGroup()
        drawStatusBar()
        drawOpenMenu()

        c.ctx.restoreGState()
    }

    private func add(_ h: Hit, _ r: IRect) { hits.append((h, r)) }

    private func drawTitleBar() {
        let c = canvas, W = Self.layoutW
        let y = 5, h = 18
        c.controlBox(5, y, open: openMenu == .control)
        add(.controlBox, IRect(x: 5, y: y, w: 18, h: h))
        c.vline(23, y, y + h - 1, Pal.black)
        let capX = 24, capW = W - 6 - 37 - capX   // keeps the maximize button inside the 1px border
        var title = "RetroMIDI"
        if let name = model.fileName { title += " - " + name }
        c.caption(IRect(x: capX, y: y, w: capW, h: h), title, active: isActive)
        add(.title, IRect(x: capX, y: y, w: capW, h: h))
        c.vline(capX + capW, y, y + h - 1, Pal.black)
        let minX = capX + capW + 1
        c.titleButton(IRect(x: minX, y: y, w: 18, h: h), up: false, pressed: pressed == .minimize && pressedInside)
        add(.minimize, IRect(x: minX, y: y, w: 18, h: h))
        c.vline(minX + 18, y, y + h - 1, Pal.black)
        c.titleButton(IRect(x: minX + 19, y: y, w: 18, h: h), up: true, pressed: pressed == .maximize && pressedInside)
        add(.maximize, IRect(x: minX + 19, y: y, w: 18, h: h))
        c.hline(5, W - 6, 23, Pal.black)
    }

    private func drawMenuBar() {
        let c = canvas, W = Self.layoutW
        let y = 24
        c.fill(5, y, W - 10, 16, Pal.white)
        var x = 7
        menuTitleRects.removeAll()
        for (i, t) in menuTitles.enumerated() {
            let w = c.textWidth(PixelCanvas.stripMnemonic(t)) + 12
            let r = IRect(x: x, y: y, w: w, h: 16)  // the bar's full height: no white row above or below
            let open = openMenu == .bar(i)
            if open { c.fill(r, Pal.navy) }
            c.mnemonicText(t, x + 6, y + 2, open ? Pal.white : Pal.black)
            add(.menu(i), r)
            menuTitleRects.append(r)
            x += w
        }
        c.hline(5, W - 6, y + 16, Pal.black)
    }

    private func drawInfoBox() {
        let c = canvas, W = Self.layoutW
        let box = IRect(x: 13, y: 48, w: W - 26, h: 54)
        c.fill(box, dropHover ? Pal.navy : Pal.white)
        c.frame(box, Pal.black)
        let ink = dropHover ? Pal.white : Pal.black
        let x = box.x + 4
        var y = box.y + 3
        if dropHover {
            c.text("Drop to play this file", x, y + 18, ink, bold: true)
            return
        }
        if let name = model.fileName {
            c.text(fit(name, maxWidth: box.w - 80, bold: true), x, y, ink, bold: true)
            let pos = dragFraction.map { $0 * model.duration } ?? model.position
            let time = "\(clock(pos)) / \(clock(model.duration))"
            c.text(time, box.x + box.w - 5 - c.textWidth(time), y, ink)
        } else {
            c.text("Drop a .MID file here", x, y, ink, bold: true)
        }
        y += 12
        c.text(model.profile.hardwareLine, x, y, ink)
        y += 12
        c.text(model.profile.voiceLine, x, y, ink)
        y += 12
        var mapper = "MIDI Mapper: " + model.mapper.shortTitle
        if model.mapper == .auto, let r = model.resolvedMapper {
            mapper = "MIDI Mapper: Auto, " + (r == .all ? "all channels" : r.shortTitle)
        }
        c.text(mapper, x, y, ink)
    }

    private func drawTrack() {
        let c = canvas
        let y = 108
        c.fill(trackX0, y + 6, trackX1 - trackX0 + 1, 6, Pal.white)
        c.frame(IRect(x: trackX0, y: y + 6, w: trackX1 - trackX0 + 1, h: 6), Pal.black)
        for i in 0...10 {
            let tx = trackX0 + thumbW / 2 + (trackX1 - trackX0 - thumbW) * i / 10
            c.vline(tx, y + 20, y + (i % 5 == 0 ? 24 : 22), Pal.black)
        }
        let frac: Double
        if let f = dragFraction { frac = f } else if model.duration > 0 { frac = min(1, model.position / model.duration) } else { frac = 0 }
        let tx = trackX0 + Int(Double(trackX1 - trackX0 + 1 - thumbW) * frac)
        c.bevel(IRect(x: tx, y: y, w: thumbW, h: 18), pressed: false)
        add(.track, IRect(x: trackX0, y: y, w: trackX1 - trackX0 + 1, h: 26))
    }

    private func drawTransport() {
        let c = canvas
        let y = 138
        let buttons: [(Hit, (Int, Int) -> Void)] = [
            (.play, { x, yy in for i in 0..<9 { let w = 5 - abs(i - 4); c.fill(x - 2, yy - 4 + i, w, 1, Pal.black) } }),
            (.pause, { x, yy in c.fill(x - 3, yy - 4, 2, 9, Pal.black); c.fill(x + 1, yy - 4, 2, 9, Pal.black) }),
            (.stop, { x, yy in c.fill(x - 3, yy - 3, 7, 7, Pal.black) }),
            (.open, { x, yy in
                for i in 0..<4 { c.hline(x - i, x + i, yy - 4 + i, Pal.black) }
                c.fill(x - 4, yy + 2, 9, 2, Pal.black)
            }),
        ]
        var x = 13
        for (hit, icon) in buttons {
            let r = IRect(x: x, y: y, w: 28, h: 22)
            let down = (pressed == hit && pressedInside)
            let active = (hit == .play && model.state == .playing) || (hit == .pause && model.state == .paused)
            c.bevel(r, pressed: down || active)
            let o = (down || active) ? 1 : 0
            icon(r.x + r.w / 2 + o, r.y + r.h / 2 + o)
            add(hit, r)
            x += 31
        }
        let bx = x + 12, by = y + 5
        checkbox(bx, by, checked: model.cheapSpeakers)
        let label = "Cheap speakers"
        c.text(label, bx + 17, by, Pal.black)
        add(.speakers, IRect(x: bx, y: by - 2, w: 17 + c.textWidth(label) + 2, h: 16))
    }

    private func drawHardwareGroup() {
        let c = canvas, W = Self.layoutW
        let top = 171, bottom = 261
        let gx0 = 13, gx1 = W - 14
        c.hline(gx0, gx1, top, Pal.black)
        c.hline(gx0, gx1, bottom, Pal.black)
        c.vline(gx0, top, bottom, Pal.black)
        c.vline(gx1, top, bottom, Pal.black)
        let label = " Sound Hardware "
        c.fill(gx0 + 6, top - 1, c.textWidth(label), 3, Pal.white)
        c.text(label, gx0 + 6, top - 6, Pal.black)
        for p in Profile.allCases {
            let ry = top + 9 + p.rawValue * 16
            radio(gx0 + 8, ry, selected: model.profile == p)
            c.text(p.radioLabel, gx0 + 26, ry, Pal.black)
            add(.radio(p.rawValue), IRect(x: gx0 + 6, y: ry - 2, w: gx1 - gx0 - 12, h: 16))
        }
    }

    private func drawStatusBar() {
        let c = canvas, W = Self.layoutW
        let y = 268
        c.hline(5, W - 6, y, Pal.black)
        c.text(fit(model.statusText ?? hint, maxWidth: W - 20), 10, y + 3, Pal.black)
    }

    private var hint: String {
        switch model.state {
        case .empty: return "Drag a MIDI file onto this window, or File > Open."
        case .playing: return "Playing.  Space = pause, 1-5 = hardware, S = speakers"
        case .paused: return "Paused.  Space = play"
        case .stopped: return "Stopped.  Space = play"
        }
    }

    // MARK: Flat widgets

    private func checkbox(_ x: Int, _ y: Int, checked: Bool) {
        let c = canvas
        c.fill(x, y, 12, 12, Pal.white)
        c.frame(IRect(x: x, y: y, w: 12, h: 12), Pal.black)
        if checked {   // Windows 3.1 used an X, not a tick.
            for i in 0..<8 {
                c.pixel(x + 2 + i, y + 2 + i, Pal.black)
                c.pixel(x + 9 - i, y + 2 + i, Pal.black)
            }
        }
    }

    private static let radioRows = [
        "....####....",
        "..##wwww##..",
        ".#wwwwwwww#.",
        ".#wwwwwwww#.",
        "#wwwwwwwwww#",
        "#wwwwwwwwww#",
        "#wwwwwwwwww#",
        "#wwwwwwwwww#",
        ".#wwwwwwww#.",
        ".#wwwwwwww#.",
        "..##wwww##..",
        "....####....",
    ]
    private static let radioDot = [".##.", "####", "####", ".##."]

    private func radio(_ x: Int, _ y: Int, selected: Bool) {
        canvas.sprite(Self.radioRows, x, y, ["#": Pal.black, "w": Pal.white])
        if selected { canvas.sprite(Self.radioDot, x + 4, y + 4, ["#": Pal.black]) }
    }

    private func fit(_ s: String, maxWidth: Int, bold: Bool = false) -> String {
        canvas.fitted(s, maxWidth: maxWidth, bold: bold)
    }

    private func clock(_ s: Double) -> String {
        let t = max(0, Int(s.rounded(.down)))
        return String(format: "%d:%02d", t / 60, t % 60)
    }

    // MARK: Pixel drop-down menus

    private func entries(for id: MenuID) -> [MenuEntry] {
        let m = model
        switch id {
        case .control:
            return [
                MenuEntry(title: "&Restore", enabled: scale != 2, action: { [weak self] in self?.setScale(2) }),
                MenuEntry(title: "Mi&nimize", action: { [weak self] in self?.window?.miniaturize(nil) }),
                MenuEntry(title: "Ma&ximize", enabled: scale == 2, action: { [weak self] in self?.setScale(3) }),
                .separator,
                MenuEntry(title: "&Close", action: { NSApp.terminate(nil) }),
            ]
        case .bar(0):
            return [
                MenuEntry(title: "&Open...", action: { [weak self] in self?.openDocument(nil) }),
                MenuEntry(title: "&Export WAV...", enabled: m.midi != nil, action: { [weak self] in self?.exportWAV(nil) }),
                .separator,
                MenuEntry(title: "&Locate GM.SF2...", action: { [weak self] in self?.locateSoundFont(nil) }),
                MenuEntry(title: "Locate Sound Canvas &ROMs...", action: { [weak self] in self?.locateCanvas(nil) }),
                .separator,
                MenuEntry(title: "E&xit", action: { NSApp.terminate(nil) }),
            ]
        case .bar(1):
            let mn: [Profile: String] = [.win31: "Windows &3.1 - Sound Blaster (OPL2 FM)",
                                         .win95: "Windows &95 - Sound Blaster 16 (OPL3 FM)",
                                         .win98: "Windows 98/&XP - GS Wavetable SW Synth",
                                         .pcSpeaker: "IBM &PC Speaker"]
            return Profile.allCases.map { p in
                MenuEntry(title: mn[p] ?? p.radioLabel, checked: m.profile == p, action: { [weak self] in self?.chooseProfile(p) })
            } + [
                .separator,
                MenuEntry(title: "Cheap &speakers", checked: m.cheapSpeakers, action: { m.setCheapSpeakers(!m.cheapSpeakers) }),
            ]
        case .bar(2):
            let mn: [MapperMode: String] = [.auto: "&Auto (like Windows did)", .base: "&Base-level only (ch 13-16)",
                                            .extended: "&Extended only (ch 1-10)", .all: "All &16 channels"]
            return MapperMode.allCases.map { mode in
                MenuEntry(title: mn[mode] ?? mode.menuTitle, checked: m.mapper == mode, action: { m.setMapper(mode) })
            }
        default:
            return [MenuEntry(title: "&About RetroMIDI...", action: { [weak self] in self?.showAbout(nil) })]
        }
    }

    private func open(_ id: MenuID, highlightFirst: Bool = false) {
        openMenu = id
        menuEntries = entries(for: id)
        menuHover = highlightFirst ? menuEntries.firstIndex { !$0.isSeparator } : nil
        menuRect = nil                 // the old menu's hit areas; rebuilt on the next draw
        menuItemRects = []
        needsDisplay = true
    }

    private func closeMenu() {
        guard openMenu != nil else { return }
        openMenu = nil
        menuHover = nil
        menuRect = nil
        menuItemRects = []
        needsDisplay = true
    }

    private func choose(_ index: Int) {
        guard index < menuEntries.count else { return }
        let e = menuEntries[index]
        guard !e.isSeparator, e.enabled else { return }
        closeMenu()
        display()
        e.action?()
        needsDisplay = true
    }

    private func drawOpenMenu() {
        guard let id = openMenu else { return }
        menuEntries = entries(for: id)
        let c = canvas
        let itemH = 14, sepH = 5, gutter = 16
        let textW = menuEntries.filter { !$0.isSeparator }.map { c.textWidth(PixelCanvas.stripMnemonic($0.title)) }.max() ?? 40
        let w = 1 + gutter + textW + 16 + 1
        // Items run edge to edge inside the 1px frame, so a highlight meets the border with no white strip.
        let h = 1 + menuEntries.reduce(0) { $0 + ($1.isSeparator ? sepH : itemH) } + 1
        var x: Int, y: Int
        switch id {
        case .control: x = 4; y = 23
        case .bar(let i): x = menuTitleRects.indices.contains(i) ? menuTitleRects[i].x : 7; y = 40
        }
        x = min(x, Self.layoutW - 4 - w - 2)
        let r = IRect(x: x, y: y, w: w, h: h)
        c.fill(x + 2, y + 2, w, h, Pal.dark)        // drop shadow
        c.fill(r, Pal.white)
        c.frame(r, Pal.black)
        menuRect = r
        menuItemRects = []
        var cy = y + 1
        for (i, e) in menuEntries.enumerated() {
            if e.isSeparator {
                let sr = IRect(x: x + 1, y: cy, w: w - 2, h: sepH)
                c.hline(x + 1, x + w - 2, cy + 2, Pal.black)
                menuItemRects.append(sr)
                cy += sepH
                continue
            }
            let ir = IRect(x: x + 1, y: cy, w: w - 2, h: itemH)
            let lit = menuHover == i
            if lit { c.fill(ir, Pal.navy) }
            let ink = e.enabled ? (lit ? Pal.white : Pal.black) : (lit ? Pal.gray : Pal.dark)
            if e.checked { c.checkmark(x + 5, cy + 4, ink) }
            c.mnemonicText(e.title, x + 1 + gutter, cy + 1, ink)
            menuItemRects.append(ir)
            cy += itemH
        }
    }

    private func menuItem(at p: (Int, Int)) -> Int? {
        guard let r = menuRect, r.contains(p.0, p.1) else { return nil }
        guard let i = menuItemRects.firstIndex(where: { $0.contains(p.0, p.1) }), i < menuEntries.count else { return nil }
        return menuEntries[i].isSeparator ? nil : i
    }

    private func menuTitle(at p: (Int, Int)) -> MenuID? {
        if let i = menuTitleRects.firstIndex(where: { $0.contains(p.0, p.1) }) { return .bar(i) }
        if IRect(x: 5, y: 5, w: 18, h: 18).contains(p.0, p.1) { return .control }
        return nil
    }

    /// While a menu is open, hovering another menu title switches to it, as in Windows.
    private func insideMenu(_ p: (Int, Int)) -> Bool { menuRect?.contains(p.0, p.1) ?? false }

    private func trackMenu(at p: (Int, Int)) {
        if !insideMenu(p), let t = menuTitle(at: p), t != openMenu {
            open(t)
        } else {
            let h = menuItem(at: p)
            if h != menuHover { menuHover = h; needsDisplay = true }
        }
    }

    private func moveHover(_ step: Int) {
        guard !menuEntries.isEmpty else { return }
        var i = menuHover ?? (step > 0 ? -1 : menuEntries.count)
        for _ in 0..<menuEntries.count {
            i = (i + step + menuEntries.count) % menuEntries.count
            if !menuEntries[i].isSeparator { menuHover = i; break }
        }
        needsDisplay = true
    }

    private func switchMenu(_ step: Int) {
        let order: [MenuID] = [.control] + menuTitles.indices.map { .bar($0) }
        guard let cur = openMenu, let i = order.firstIndex(of: cur) else { return }
        open(order[(i + step + order.count) % order.count], highlightFirst: true)
    }

    // MARK: Mouse

    private func logical(_ e: NSEvent) -> (Int, Int) {
        let p = convert(e.locationInWindow, from: nil)
        return (Int(floor(p.x / scale)) + Self.inset, Int(floor(p.y / scale)) + Self.inset)
    }

    private func hit(at p: (Int, Int)) -> Hit? {
        hits.last { $0.1.contains(p.0, p.1) }?.0
    }

    private func trackFraction(_ x: Int) -> Double {
        let span = Double(trackX1 - trackX0 + 1 - thumbW)
        return min(1, max(0, Double(x - trackX0 - thumbW / 2) / span))
    }

    override func mouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        let p = logical(e)

        if let current = openMenu {
            if insideMenu(p) {
                trackMenu(at: p)                       // chosen on mouse-up
            } else if let t = menuTitle(at: p) {
                if t == current {
                    if t == .control && e.clickCount >= 2 { NSApp.terminate(nil) }
                    closeMenu()
                } else {
                    open(t)
                }
            } else {
                closeMenu()                            // a click outside only closes the menu
            }
            return
        }

        guard let h = hit(at: p) else { return }
        switch h {
        case .title:
            window?.performDrag(with: e)
        case .controlBox:
            if e.clickCount >= 2 { NSApp.terminate(nil) } else { open(.control) }
        case .menu(let i):
            open(.bar(i))
        case .track:
            guard model.midi != nil else { return }
            pressed = .track
            dragFraction = trackFraction(p.0)
        default:
            pressed = h
            pressedInside = true
        }
        needsDisplay = true
    }

    override func mouseMoved(with e: NSEvent) {
        if openMenu != nil { trackMenu(at: logical(e)) }
    }

    override func mouseDragged(with e: NSEvent) {
        let p = logical(e)
        if openMenu != nil { trackMenu(at: p); return }
        if pressed == .track {
            dragFraction = trackFraction(p.0)
        } else if let pr = pressed {
            pressedInside = hit(at: p) == pr
        }
        needsDisplay = true
    }

    override func mouseUp(with e: NSEvent) {
        let p = logical(e)
        if openMenu != nil {
            pressed = nil
            pressedInside = false
            dragFraction = nil
            if let i = menuItem(at: p) {
                choose(i)
            } else if menuTitle(at: p) == nil, menuRect.map({ !$0.contains(p.0, p.1) }) ?? true {
                closeMenu()                            // pressed on a title, released elsewhere
            }
            return
        }
        if pressed == .track, let f = dragFraction {
            model.seek(to: f * model.duration)
        } else if let pr = pressed, hit(at: p) == pr {
            perform(pr)
        }
        pressed = nil
        pressedInside = false
        dragFraction = nil
        needsDisplay = true
    }

    private func perform(_ h: Hit) {
        switch h {
        case .play: model.play()
        case .pause: model.togglePlay()
        case .stop: model.stop()
        case .open: openDocument(nil)
        case .speakers: model.setCheapSpeakers(!model.cheapSpeakers)
        case .radio(let i): if let p = Profile(rawValue: i) { chooseProfile(p) }
        case .minimize: window?.miniaturize(nil)
        case .maximize: setScale(scale == 2 ? 3 : 2)
        default: break
        }
    }

    func setScale(_ s: CGFloat) {
        guard let w = window else { return }
        scale = s
        let size = NSSize(width: CGFloat(Self.W) * s, height: CGFloat(Self.H) * s)
        var f = w.frame
        let top = f.maxY
        f.size = size
        f.origin.y = top - size.height
        w.setFrame(f, display: true)
        setFrameSize(size)
    }

    // MARK: Keyboard

    override func keyDown(with e: NSEvent) {
        let ch = e.charactersIgnoringModifiers?.lowercased() ?? ""

        if openMenu != nil {
            if e.isARepeat && ![125, 126].contains(e.keyCode) { return }   // a held Option+S must not pick "&speakers"
            switch e.keyCode {
            case 53: closeMenu()                                       // Esc
            case 126: moveHover(-1)                                    // Up
            case 125: moveHover(1)                                     // Down
            case 123: switchMenu(-1)                                   // Left
            case 124: switchMenu(1)                                    // Right
            case 36, 76: if let i = menuHover { choose(i) }            // Return / Enter
            default:
                if let c = ch.first, let i = menuEntries.firstIndex(where: { PixelCanvas.mnemonic($0.title) == c && $0.enabled }) {
                    choose(i)
                }
            }
            return
        }

        // Alt+letter in Windows; Option+letter here. Option+Space opens the control menu. F10 opens File.
        if e.modifierFlags.contains(.option) {
            if ch == " " { open(.control, highlightFirst: true); return }
            if let c = ch.first, let i = menuTitles.firstIndex(where: { PixelCanvas.mnemonic($0) == c }) {
                open(.bar(i), highlightFirst: true)
                return
            }
        }
        if e.keyCode == 109 { open(.bar(0), highlightFirst: true); return }

        switch ch {
        case " ": model.togglePlay()
        case "1": chooseProfile(.win31)
        case "2": chooseProfile(.win95)
        case "3": chooseProfile(.win98)
        case "4": chooseProfile(.soundCanvas)
        case "5": chooseProfile(.pcSpeaker)
        case "s": model.setCheapSpeakers(!model.cheapSpeakers)
        default:
            switch e.keyCode {
            case 123: model.seek(to: model.position - 5)
            case 124: model.seek(to: model.position + 5)
            default: super.keyDown(with: e)
            }
        }
        needsDisplay = true
    }

    // MARK: Mac menu bar validation

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(selectProfile(_:)): item.state = item.tag == model.profile.rawValue ? .on : .off
        case #selector(selectMapper(_:)): item.state = item.tag == model.mapper.rawValue ? .on : .off
        case #selector(toggleSpeakers(_:)): item.state = model.cheapSpeakers ? .on : .off
        case #selector(exportWAV(_:)): return model.midi != nil
        case #selector(togglePlayback(_:)), #selector(stopPlayback(_:)): return model.midi != nil
        default: break
        }
        return true
    }

    // MARK: Actions (shared by the pixel menus and the Mac menu bar)

    @objc func openDocument(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = Self.midiExtensions.compactMap { UTType(filenameExtension: $0) } + [.midi]
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url { model.open(url) }
    }

    @objc func exportWAV(_ sender: Any?) {
        guard model.midi != nil else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.wav]
        let base = (model.fileURL?.deletingPathExtension().lastPathComponent ?? "song")
        let speakers = model.cheapSpeakers ? " speakers" : ""
        panel.nameFieldStringValue = "\(base) (\(model.profile.shortName)\(speakers)).wav"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        model.flash("Exporting \(url.lastPathComponent)...", seconds: 120)
        model.export(to: url) { [weak self] msg in self?.model.flash(msg) }
    }

    @objc func locateSoundFont(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.message = "Windows 98 mode needs GM.SF2: Microsoft's GS Wavetable sound bank (GM.DLS from "
            + "C:\\Windows\\System32\\drivers on any Windows PC) converted to SoundFont format. "
            + "It can't be included with RetroMIDI. RetroMIDI keeps its own copy of the file you choose."
        panel.allowedContentTypes = ["sf2", "dls"].compactMap { UTType(filenameExtension: $0) }
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try SoundFontLocator.adopt(url)
            model.soundFontChanged()
            model.flash("Using \(url.lastPathComponent)")
        } catch {
            model.flash("Can't copy \(url.lastPathComponent): \(error.localizedDescription)", seconds: 8)
        }
    }

    @objc func locateCanvas(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.message = "Select the Roland SC-55 v1.21 ZIP, a folder, or all five ROM files. RetroMIDI keeps a verified copy."
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        guard panel.runModal() == .OK else { return }
        let urls = panel.urls
        let selectAfterImport = sender is Profile
        let previous = model.profile
        model.flash("Checking Sound Canvas ROMs...", seconds: 120)
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try SoundCanvasROMs.adopt(urls) }
            DispatchQueue.main.async {
                switch result {
                case .success:
                    self.model.flash("Sound Canvas ROMs verified")
                    if selectAfterImport && self.model.profile == previous {
                        self.model.setProfile(.soundCanvas)
                    }
                    SoundCanvasService.shared.warm { error in
                        if let error { self.model.flash(String(describing: error), seconds: 8) }
                    }
                case .failure(let error):
                    let alert = NSAlert()
                    alert.messageText = "Could not install Sound Canvas ROMs"
                    alert.informativeText = String(describing: error)
                    self.model.flash("Sound Canvas ROM import failed")
                    alert.runModal()
                }
            }
        }
    }

    /// Switches hardware. Picking Windows 98 without a sound font asks for one straight away.
    func chooseProfile(_ p: Profile) {
        if p == .soundCanvas && !SoundCanvasROMs.installed {
            locateCanvas(p)
            return
        }
        model.setProfile(p)
        if p == .win98 && SoundFontLocator.path == nil {
            DispatchQueue.main.async { [weak self] in self?.askForSoundFont() }
        }
    }

    /// Explains what Windows 98 mode needs, with a link to download it and a way to pick it.
    private func askForSoundFont() {
        let alert = NSAlert()
        alert.messageText = "Windows 98 mode needs GM.SF2"
        alert.informativeText = "It's Microsoft's GS Wavetable sound bank (3 MB), which can't be included with "
            + "RetroMIDI. Download gm.sf2, then choose Locate GM.SF2 and pick the downloaded file."
        alert.addButton(withTitle: "Locate GM.SF2...")
        alert.addButton(withTitle: "Download GM.SF2")
        alert.addButton(withTitle: "Cancel")
        switch alert.runModal() {
        case .alertFirstButtonReturn: locateSoundFont(nil)
        case .alertSecondButtonReturn: NSWorkspace.shared.open(SoundFontLocator.downloadPage)
        default: break
        }
    }

    @objc func selectProfile(_ sender: NSMenuItem) {
        if let p = Profile(rawValue: sender.tag) { chooseProfile(p) }
    }

    @objc func selectMapper(_ sender: NSMenuItem) {
        if let m = MapperMode(rawValue: sender.tag) { model.setMapper(m) }
    }

    @objc func toggleSpeakers(_ sender: Any?) { model.setCheapSpeakers(!model.cheapSpeakers) }
    @objc func togglePlayback(_ sender: Any?) { model.togglePlay() }
    @objc func stopPlayback(_ sender: Any?) { model.stop() }
    @objc func toggleScale(_ sender: Any?) { setScale(scale == 2 ? 3 : 2) }

    @objc func showAbout(_ sender: Any?) {
        closeMenu()
        AboutDialog.run(over: window, scale: scale)
        needsDisplay = true
    }

    // MARK: Drag and drop

    private func midiURL(_ info: NSDraggingInfo) -> URL? {
        let urls = info.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                                       options: [.urlReadingFileURLsOnly: true]) as? [URL]
        return urls?.first { Self.midiExtensions.contains($0.pathExtension.lowercased()) }
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard midiURL(sender) != nil else { return [] }
        closeMenu()
        dropHover = true
        needsDisplay = true
        return .copy
    }

    override func draggingExited(_ sender: NSDraggingInfo?) {
        dropHover = false
        needsDisplay = true
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        dropHover = false
        guard let url = midiURL(sender) else { return false }
        model.open(url)
        needsDisplay = true
        return true
    }

    // MARK: Snapshots (for checking the look without a window)

    /// Opens a menu with an item highlighted, for --snapshot.
    func previewMenu(_ id: MenuID, hover: Int?) {
        renderScene()                 // lays out the menu titles
        open(id)
        menuHover = hover
    }

    func writeSnapshot(to url: URL, scale s: Int = 2) throws {
        renderScene()
        guard let img = canvas.image() else { throw EngineError.failed("no image") }
        try writeScaledPNG(img, to: url, scale: s)
    }
}

func writeScaledPNG(_ img: CGImage, to url: URL, scale s: Int) throws {
    let w = img.width * s, h = img.height * s
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.interpolationQuality = .none
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let out = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { throw EngineError.failed("png") }
    CGImageDestinationAddImage(dest, out, nil)
    CGImageDestinationFinalize(dest)
}
