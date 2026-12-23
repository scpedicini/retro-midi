import AppKit

/// Borderless windows can't become key unless asked; we draw our own Windows 3.1 frame.
final class RetroWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = PlayerModel()
    var window: RetroWindow!
    var view: PixelView!

    func applicationDidFinishLaunching(_ notification: Notification) {
        model.warmCanvas()
        buildMainMenu()
        view = PixelView(model: model)
        window = RetroWindow(contentRect: view.frame, styleMask: [.borderless, .miniaturizable],
                             backing: .buffered, defer: false)
        window.title = "RetroMIDI"
        window.contentView = view
        window.hasShadow = true
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
        NSApp.activate(ignoringOtherApps: true)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if let url = urls.first { model.open(url) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    private func buildMainMenu() {
        let main = NSMenu()
        func sub(_ title: String, _ items: [NSMenuItem]) {
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let m = NSMenu(title: title)
            items.forEach(m.addItem)
            holder.submenu = m
            main.addItem(holder)
        }
        func it(_ t: String, _ a: Selector?, _ k: String = "", tag: Int = 0) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
            i.tag = tag
            return i
        }
        sub("RetroMIDI", [
            it("About RetroMIDI", #selector(PixelView.showAbout(_:))),
            .separator(),
            it("Hide RetroMIDI", #selector(NSApplication.hide(_:)), "h"),
            it("Quit RetroMIDI", #selector(NSApplication.terminate(_:)), "q"),
        ])
        sub("File", [
            it("Open...", #selector(PixelView.openDocument(_:)), "o"),
            it("Export WAV...", #selector(PixelView.exportWAV(_:)), "e"),
            .separator(),
            it("Locate GM.SF2...", #selector(PixelView.locateSoundFont(_:))),
            it("Locate Sound Canvas ROMs...", #selector(PixelView.locateCanvas(_:))),
            .separator(),
            it("Close", #selector(NSApplication.terminate(_:)), "w"),
        ])
        sub("Synth", Profile.allCases.map { p in
            it(p.radioLabel, #selector(PixelView.selectProfile(_:)), "\(p.rawValue + 1)", tag: p.rawValue)
        } + [
            .separator(),
            it("Cheap speakers", #selector(PixelView.toggleSpeakers(_:)), "k"),
        ])
        sub("Mapper", MapperMode.allCases.map { m in
            it(m.menuTitle, #selector(PixelView.selectMapper(_:)), tag: m.rawValue)
        })
        sub("Controls", [
            it("Play/Pause", #selector(PixelView.togglePlayback(_:)), "p"),
            it("Stop", #selector(PixelView.stopPlayback(_:)), "."),
        ])
        sub("Window", [
            it("Minimize", #selector(NSWindow.miniaturize(_:)), "m"),
            it("Toggle Pixel Size", #selector(PixelView.toggleScale(_:)), "0"),
        ])
        NSApp.mainMenu = main
    }
}

// MARK: - App icon: a tiny Windows 3.1 window holding an eighth note, as 32x32 pixel art

func writeIconset(to dir: URL) throws {
    let c = PixelCanvas(width: 32, height: 32)
    c.appIcon(0, 0)
    guard let img = c.image() else { throw EngineError.failed("icon") }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    for base in [16, 32, 128, 256, 512] {
        for mult in [1, 2] {
            let px = base * mult
            let ctx = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.interpolationQuality = .none
            ctx.draw(img, in: CGRect(x: 0, y: 0, width: px, height: px))
            let name = mult == 1 ? "icon_\(base)x\(base).png" : "icon_\(base)x\(base)@2x.png"
            guard let out = ctx.makeImage(),
                  let dest = CGImageDestinationCreateWithURL(dir.appendingPathComponent(name) as CFURL,
                                                             "public.png" as CFString, 1, nil)
            else { throw EngineError.failed("icon png") }
            CGImageDestinationAddImage(dest, out, nil)
            CGImageDestinationFinalize(dest)
        }
    }
}

// MARK: - Command line (testing and batch rendering)

func usage() -> Never {
    print("""
    RetroMIDI                                   launch the player
    RetroMIDI --render <31|95|98|sc|spk> [--speakers] [--mapper auto|base|extended|all] [--sf2 gm.sf2] [--roms folder] in.mid out.wav
    RetroMIDI --snapshot out.png [--menu N[:item] | --about] [--scale N] [--profile 31|95|98|sc|spk]
              [--mapper MODE] [--speakers] [--version-line TEXT] [in.mid]   draw the window to a PNG
    RetroMIDI --glyph-atlas out.txt             write the bitmap font, drawn from Geneva
    RetroMIDI --info in.mid                     show channel usage and mapper choices
    RetroMIDI --check-roms folder-or-zip
    RetroMIDI --test-sequencer
    RetroMIDI --test-sc tests/fixtures [--roms folder]
    RetroMIDI --selftest in.mid --sc [--seconds N] [--roms folder]
    RetroMIDI --level in.mid                    compare the sliced level measurement with one pass
    """)
    exit(2)
}

func runCLI(_ args: [String]) -> Never {
    var a = Array(args.dropFirst())
    func take(_ flag: String) -> String? {
        guard let i = a.firstIndex(of: flag), i + 1 < a.count else { return nil }
        let v = a[i + 1]
        a.removeSubrange(i...(i + 1))
        return v
    }
    func flag(_ f: String) -> Bool {
        guard let i = a.firstIndex(of: f) else { return false }
        a.remove(at: i)
        return true
    }
    do {
        SoundCanvasROMs.override = take("--roms") ?? ProcessInfo.processInfo.environment["RETROMIDI_SC55_ROMS"]
        if let source = take("--check-roms") {
            SoundCanvasROMs.override = source
            try SoundCanvasROMs.prepare()
            print("Sound Canvas ROMs verified")
        } else if flag("--measure-sc") {
            try CanvasChecks.measure(a)
        } else if flag("--test-sequencer") {
            try CanvasChecks.sequencer()
        } else if let directory = take("--test-sc") {
            try CanvasChecks.offline(URL(fileURLWithPath: directory))
        } else if let p = take("--render") {
            guard let profile: Profile = ["31": .win31, "95": .win95, "98": .win98, "sc": .soundCanvas, "spk": .pcSpeaker][p] else { usage() }
            let speakers = flag("--speakers")
            let modeName = take("--mapper") ?? "auto"
            guard let mode: MapperMode = ["auto": .auto, "base": .base, "extended": .extended, "all": .all][modeName] else { usage() }
            if let sf2 = take("--sf2") {
                guard FileManager.default.isReadableFile(atPath: sf2) else {
                    FileHandle.standardError.write("error: can't read \(sf2)\n".data(using: .utf8)!)
                    exit(1)
                }
                SoundFontLocator.override = sf2
            }
            guard a.count == 2 else { usage() }
            let midi = try MIDIFile(data: Data(contentsOf: URL(fileURLWithPath: a[0])))
            let resolved = midi.resolve(mode, for: profile)
            let start = Date()
            let gain = try Exporter.render(midi: midi, profile: profile, mapper: resolved, cheapSpeakers: speakers,
                                           to: URL(fileURLWithPath: a[1]))
            print(String(format: "%@ -> %@  [%@, mapper %@%@, gain %.2f of %.1f] %.1fs song in %.2fs",
                         a[0], a[1], profile.shortName, resolved.shortTitle, speakers ? ", speakers" : "",
                         gain, profile.maxGain, midi.duration, Date().timeIntervalSince(start)))
        } else if let out = take("--snapshot") {
            let scaleArg = take("--scale")
            if a.contains("--scale") { usage() }   // given without a value
            guard let scale = scaleArg.map({ Int($0) }) ?? 2, (1...8).contains(scale) else { usage() }
            if flag("--about") {
                let view = take("--version-line").map { AboutView(scale: 2, version: $0) } ?? AboutView(scale: 2)
                guard let img = view.snapshotImage() else { usage() }
                try writeScaledPNG(img, to: URL(fileURLWithPath: out), scale: scale)
                print("wrote \(out)")
                exit(0)
            }
            let menuArg = take("--menu")   // e.g. "1:2" = Synth menu, third item highlighted; "c" = control menu
            let profileArg = take("--profile"), mapperArg = take("--mapper")
            let profile: Profile? = profileArg.map { ["31": .win31, "95": .win95, "98": .win98, "sc": .soundCanvas, "spk": .pcSpeaker][$0] } ?? nil
            let mapper: MapperMode? = mapperArg.map { ["auto": .auto, "base": .base, "extended": .extended, "all": .all][$0] } ?? nil
            if (profileArg != nil && profile == nil) || (mapperArg != nil && mapper == nil) { usage() }
            let model = PlayerModel()
            model.previewSettings(profile: profile ?? .win31, mapper: mapper ?? .auto, cheapSpeakers: flag("--speakers"))
            if let path = a.first { try model.loadForPreview(URL(fileURLWithPath: path)) }
            let view = PixelView(model: model)
            if let m = menuArg {
                let parts = m.split(separator: ":")
                let id: MenuID = parts[0] == "c" ? .control : .bar(Int(parts[0]) ?? 0)
                view.previewMenu(id, hover: parts.count > 1 ? Int(parts[1]) : nil)
            }
            try view.writeSnapshot(to: URL(fileURLWithPath: out), scale: scale)
            print("wrote \(out)")
        } else if let path = take("--selftest") {
            if flag("--sc") {
                let seconds = take("--seconds").flatMap(Double.init) ?? 5
                try CanvasChecks.live(URL(fileURLWithPath: path), seconds: seconds)
                exit(0)
            }
            // Drives the real-time path with output muted: play, switch hardware mid-song, seek, pause.
            let model = PlayerModel()
            let saved = (model.profile, model.mapper)
            model.muteForTest()
            model.remembersLevels = flag("--remember-levels")   // off: every level is measured afresh
            func wait(_ s: Double) {
                let end = Date().addingTimeInterval(s)
                while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.03)); model.tick() }
            }
            func report(_ step: String) {
                print(String(format: "%-28@ state=%@ profile=%@ pos=%.2f/%.1f %@", step as NSString,
                             "\(model.state)", model.profile.shortName, model.position, model.duration,
                             model.statusText ?? ""))
            }
            /// Runs until the song is audibly under way; returns how long that took.
            func untilPlaying(limit: Double = 30) -> Double {
                let t0 = Date(), p0 = model.position
                while Date().timeIntervalSince(t0) < limit && !(model.statusText != "Checking the song's level..." && model.position > p0) {
                    RunLoop.main.run(until: Date().addingTimeInterval(0.005)); model.tick()
                }
                return Date().timeIntervalSince(t0)
            }
            model.setProfile(.win31)
            model.open(URL(fileURLWithPath: path)); report("open (win31)")
            report(String(format: "sound after %.2fs", untilPlaying()))
            if flag("--frantic") {
                // Hammer the hardware switch while the other levels are still being measured.
                for p in [Profile.win95, .win98, .win31, .win98, .win95, .win31, .win95] { model.setProfile(p); wait(0.03) }
                report("after frantic switching")
                report(String(format: "win95 sound after %.2fs", untilPlaying()))
                model.setProfile(.win98); report(String(format: "win98 sound after %.2fs", untilPlaying()))
                model.setProfile(.win31); report(String(format: "win31 sound after %.2fs", untilPlaying()))
                wait(0.5)
            }
            wait(1.5); report("after 1.5s")
            model.setProfile(.pcSpeaker); report("switch to PC speaker")
            wait(1.0); report("after 1.0s")
            model.seek(to: model.duration / 2); wait(0.3); report("seek to the middle (PC speaker)")
            model.setProfile(.win95); report("switch to win95")
            wait(1.0); report("after 1.0s")
            model.setProfile(.win98); report("switch to win98")
            wait(1.0); report("after 1.0s")
            model.seek(to: model.duration - 1.0); wait(0.5); report("seek near end (win98)")
            wait(3.5); report("after song end + tail")
            model.play(); wait(0.5); report("play again from start")
            model.pause(); let p0 = model.position; wait(0.6)
            report(model.position == p0 ? "pause holds position" : "PAUSE DRIFTED")
            model.setProfile(.win31); report("switch while paused")
            model.play(); wait(0.5); report("resume")
            model.seek(to: model.duration - 0.5); wait(2.0); report("win31 runs off end")
            model.setProfile(.win98); model.pause()
            model.seek(to: 30); model.seek(to: 60); report("win98 two seeks while paused")
            model.play(); wait(0.5); report("resume (expect ~60.5)")
            model.setProfile(saved.0); model.setMapper(saved.1)
        } else if let path = take("--level") {
            // Compares the sliced level measurement with a single pass through the song.
            if let v = take("--lead-in"), let d = Double(v) { SongLevel.leadIn = d }
            if let v = take("--shortest"), let d = Double(v) { SongLevel.shortestSlice = d }
            let midi = try MIDIFile(data: Data(contentsOf: URL(fileURLWithPath: path)))
            for p in Profile.allCases where p.level == .measured {
                let mode = midi.resolve(.auto, for: p)
                do {
                    var t = Date()
                    let whole = try SongLevel.measurePeak(midi: midi, profile: p, mapper: mode, sampleRate: AudioOut.sampleRate, sliceLimit: 1)
                    let wholeTime = Date().timeIntervalSince(t)
                    t = Date()
                    let sliced = try SongLevel.measurePeak(midi: midi, profile: p, mapper: mode, sampleRate: AudioOut.sampleRate)
                    let slicedTime = Date().timeIntervalSince(t)
                    print(String(format: "%@\t%.4f\t%.4f\t%+.2f\t%.3f\t%.3f\t%.0f\t%@", p.shortName, whole, sliced,
                                 20 * log10(Double(max(sliced, 1e-9)) / Double(max(whole, 1e-9))), wholeTime, slicedTime,
                                 midi.duration, (path as NSString).lastPathComponent))
                } catch {
                    print("\(p.shortName)\tERR\t\(error)\t\((path as NSString).lastPathComponent)")
                }
            }
        } else if let out = take("--glyph-atlas") {
            GlyphAtlas.disabled = true
            try GlyphAtlas.write(to: URL(fileURLWithPath: out))
            print("wrote \(out)")
        } else if let dir = take("--iconset") {
            try writeIconset(to: URL(fileURLWithPath: dir))
            print("wrote \(dir)")
        } else if let path = take("--info") {
            let midi = try MIDIFile(data: Data(contentsOf: URL(fileURLWithPath: path)))
            print(String(format: "format %d, %d tracks, %.1f seconds", midi.format, midi.tracks.count, midi.duration))
            let used = midi.noteCounts.enumerated().filter { $0.element > 0 }.map { "ch\($0.offset + 1)=\($0.element)" }
            print("notes: " + used.joined(separator: " "))
            print("dual-authored (MPC extended + base-level): \(midi.isDualAuthored)")
            for p in Profile.allCases { print("  auto mapper for \(p.shortName): \(midi.resolve(.auto, for: p).shortTitle)") }
        } else {
            usage()
        }
    } catch {
        FileHandle.standardError.write("error: \(error)\n".data(using: .utf8)!)
        exit(1)
    }
    exit(0)
}

let args = CommandLine.arguments
if args.count > 1 && args[1].hasPrefix("--") && !args[1].hasPrefix("-NS") {
    runCLI(args)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
