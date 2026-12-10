import AppKit

enum Pal {
    static let black = CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1)
    static let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
    static let gray = CGColor(srgbRed: 0xC0 / 255.0, green: 0xC0 / 255.0, blue: 0xC0 / 255.0, alpha: 1)
    static let dark = CGColor(srgbRed: 0x80 / 255.0, green: 0x80 / 255.0, blue: 0x80 / 255.0, alpha: 1)
    static let navy = CGColor(srgbRed: 0, green: 0, blue: 0x80 / 255.0, alpha: 1)
    static let teal = CGColor(srgbRed: 0, green: 0x80 / 255.0, blue: 0x80 / 255.0, alpha: 1)

    static func ns(_ c: CGColor) -> NSColor { NSColor(cgColor: c) ?? .black }
}

struct IRect {
    var x, y, w, h: Int
    func contains(_ px: Int, _ py: Int) -> Bool { px >= x && px < x + w && py >= y && py < y + h }
}

/// A 1x bitmap drawn with top-left origin and no antialiasing, so every pixel is deliberate.
final class PixelCanvas {
    let width: Int, height: Int
    let ctx: CGContext
    let font: NSFont

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
        ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: 1, y: -1)
        ctx.setShouldAntialias(false)
        ctx.setAllowsAntialiasing(false)
        ctx.setShouldSmoothFonts(false)
        ctx.setAllowsFontSmoothing(false)
        ctx.interpolationQuality = .none
        font = NSFont(name: "Geneva", size: 10) ?? .systemFont(ofSize: 10)
    }

    func image() -> CGImage? { ctx.makeImage() }

    func fill(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ c: CGColor) {
        guard w > 0, h > 0 else { return }
        ctx.setFillColor(c)
        ctx.fill(CGRect(x: x, y: y, width: w, height: h))
    }
    func fill(_ r: IRect, _ c: CGColor) { fill(r.x, r.y, r.w, r.h, c) }
    func hline(_ x0: Int, _ x1: Int, _ y: Int, _ c: CGColor) { fill(x0, y, x1 - x0 + 1, 1, c) }
    func vline(_ x: Int, _ y0: Int, _ y1: Int, _ c: CGColor) { fill(x, y0, 1, y1 - y0 + 1, c) }
    func pixel(_ x: Int, _ y: Int, _ c: CGColor) { fill(x, y, 1, 1, c) }

    func frame(_ r: IRect, _ c: CGColor) {
        hline(r.x, r.x + r.w - 1, r.y, c)
        hline(r.x, r.x + r.w - 1, r.y + r.h - 1, c)
        vline(r.x, r.y, r.y + r.h - 1, c)
        vline(r.x + r.w - 1, r.y, r.y + r.h - 1, c)
    }

    private struct Glyph {
        let image: CGImage?
        let width: Int
    }
    private var glyphs: [String: Glyph] = [:]
    static let glyphBox = 16

    /// Draws one character once and caches it, so text is laid out like a bitmap font: every
    /// glyph sits on whole pixels with a 1px gap. Characters in the glyph atlas come from it;
    /// anything else is rendered from Geneva.
    private func glyph(_ ch: Character, _ color: CGColor) -> Glyph {
        let key = "\(ch)|\(color.components ?? [])"
        if let g = glyphs[key] { return g }
        let g = GlyphAtlas.glyphs[ch].map { atlasGlyph($0, color) } ?? genevaGlyph(ch, color)
        glyphs[key] = g
        return g
    }

    private func atlasGlyph(_ m: GlyphAtlas.Mask, _ color: CGColor) -> Glyph {
        let box = Self.glyphBox
        guard m.rows.contains(where: { $0.contains(true) }) else { return Glyph(image: nil, width: m.width) }
        let sc = CGContext(data: nil, width: m.width, height: box, bitsPerComponent: 8, bytesPerRow: m.width * 4,
                           space: CGColorSpace(name: CGColorSpace.sRGB)!,
                           bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let comps = color.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil)?
            .components ?? [0, 0, 0, 1]
        let rgb = (0..<3).map { UInt8((comps[$0] * 255).rounded()) }
        let data = sc.data!.assumingMemoryBound(to: UInt8.self)
        for (y, row) in m.rows.enumerated() {   // memory row 0 is the image's top
            for (x, on) in row.enumerated() where on {
                let i = (y * m.width + x) * 4
                data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255
            }
        }
        return Glyph(image: sc.makeImage(), width: m.width)
    }

    /// Renders a character from Geneva 10 and crops it to its inked columns. This is how the
    /// glyph atlas was made (--glyph-atlas), and the fallback for characters it doesn't have.
    private func genevaGlyph(_ ch: Character, _ color: CGColor) -> Glyph {
        let box = Self.glyphBox, scratchW = 40
        let g: Glyph
        if ch == " " {
            g = Glyph(image: nil, width: 3)
        } else {
            let sc = CGContext(data: nil, width: scratchW, height: box, bitsPerComponent: 8, bytesPerRow: scratchW * 4,
                               space: CGColorSpace(name: CGColorSpace.sRGB)!,
                               bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            sc.translateBy(x: 0, y: CGFloat(box))
            sc.scaleBy(x: 1, y: -1)
            sc.setShouldAntialias(false)
            sc.setAllowsAntialiasing(false)
            sc.setShouldSmoothFonts(false)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: sc, flipped: true)
            (String(ch) as NSString).draw(at: NSPoint(x: 8, y: 0),
                                          withAttributes: [.font: font, .foregroundColor: Pal.ns(color)])
            NSGraphicsContext.restoreGraphicsState()
            var minX = Int.max, maxX = -1
            if let data = sc.data?.assumingMemoryBound(to: UInt8.self) {
                for y in 0..<box {
                    for x in 0..<scratchW where data[y * scratchW * 4 + x * 4 + 3] > 127 {
                        minX = min(minX, x)
                        maxX = max(maxX, x)
                    }
                }
            }
            if maxX < 0 {
                g = Glyph(image: nil, width: 3)
            } else if ch == "V" {
                g = handDrawnV(like: glyph("U", color), color)
            } else {
                let img = sc.makeImage()?.cropping(to: CGRect(x: minX, y: 0, width: maxX - minX + 1, height: box))
                g = Glyph(image: img, width: maxX - minX + 1)
            }
        }
        return g
    }

    /// Geneva's unsmoothed capital V reads as a Y ("DRV" looks like "DRY"), so draw a V in the
    /// same box as the font's U: two diagonals meeting at the bottom.
    private func handDrawnV(like u: Glyph, _ color: CGColor) -> Glyph {
        let box = Self.glyphBox, w = max(5, u.width)
        guard let uImg = u.image, let data = uImg.dataProvider?.data, let bytes = CFDataGetBytePtr(data) else {
            return u
        }
        var top = box, bottom = -1
        for y in 0..<box {
            for x in 0..<uImg.width where bytes[y * uImg.bytesPerRow + x * 4 + 3] > 127 {
                top = min(top, y); bottom = max(bottom, y)
            }
        }
        guard bottom > top else { return u }
        let sc = CGContext(data: nil, width: w, height: box, bitsPerComponent: 8, bytesPerRow: w * 4,
                           space: CGColorSpace(name: CGColorSpace.sRGB)!,
                           bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        sc.setFillColor(color)
        let rows = bottom - top + 1
        for r in 0..<rows {
            let off = Int((Double(r) * Double(w - 1) / 2 / Double(rows - 1)).rounded())
            // CG rows run bottom-up in this context; the image's row 0 is its top.
            let y = box - 1 - (top + r)
            sc.fill(CGRect(x: off, y: y, width: 1, height: 1))
            sc.fill(CGRect(x: w - 1 - off, y: y, width: 1, height: 1))
        }
        return Glyph(image: sc.makeImage(), width: w)
    }

    func charWidth(_ ch: Character) -> Int { glyph(ch, Pal.black).width }

    func textWidth(_ s: String, bold: Bool = false) -> Int {
        guard !s.isEmpty else { return 0 }
        // Bold draws each glyph twice, 1px apart, and advances one extra pixel per character.
        return s.reduce(0) { $0 + glyph($1, Pal.black).width + 1 } - 1 + (bold ? s.count : 0)
    }

    /// Draws text with its top-left at (x, y). Bold is the old trick: draw it twice, 1px apart.
    @discardableResult
    func text(_ s: String, _ x: Int, _ y: Int, _ c: CGColor, bold: Bool = false, underlineFirst: Bool = false) -> Int {
        let box = Self.glyphBox
        var cx = x
        for ch in s {
            let g = glyph(ch, c)
            if let img = g.image {
                for dx in (bold ? [0, 1] : [0]) {
                    ctx.saveGState()
                    ctx.translateBy(x: CGFloat(cx + dx), y: CGFloat(y - 1 + box))
                    ctx.scaleBy(x: 1, y: -1)
                    ctx.draw(img, in: CGRect(x: 0, y: 0, width: g.width, height: box))
                    ctx.restoreGState()
                }
            }
            cx += g.width + 1 + (bold ? 1 : 0)
        }
        if underlineFirst, let first = s.first {
            hline(x, x + glyph(first, c).width - 1, y + 11, c)
        }
        return textWidth(s, bold: bold)
    }

    /// Draws ASCII-art pixels; characters not in the palette are transparent.
    func sprite(_ rows: [String], _ x: Int, _ y: Int, _ palette: [Character: CGColor]) {
        for (j, row) in rows.enumerated() {
            for (i, ch) in row.enumerated() {
                if let c = palette[ch] { pixel(x + i, y + j, c) }
            }
        }
    }
}

/// The bitmap font shared with the web version: `glyphs.txt` in the app's resources (from
/// assets/glyphs.txt). It was made from Geneva 10 by `RetroMIDI --glyph-atlas`, so it draws
/// exactly what Geneva did.
enum GlyphAtlas {
    struct Mask {
        let width: Int
        let rows: [[Bool]]   // glyphBox rows; row 0 is drawn 1px above the text's y
    }

    /// Set before first use to draw everything from Geneva (for --glyph-atlas).
    static var disabled = false

    static let glyphs: [Character: Mask] = {
        guard !disabled, let url = Bundle.main.url(forResource: "glyphs", withExtension: "txt"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
        return parse(text)
    }()

    /// Format: for each glyph a line "U+0041 5" (code point, width), then 16 rows of "#" and ".".
    static func parse(_ text: String) -> [Character: Mask] {
        var out: [Character: Mask] = [:]
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).filter { !$0.hasPrefix("# ") }
        var i = 0
        while i < lines.count {
            let head = lines[i].split(separator: " ")
            i += 1
            guard head.count == 2, head[0].hasPrefix("U+"), let cp = UInt32(head[0].dropFirst(2), radix: 16),
                  let scalar = Unicode.Scalar(cp), let w = Int(head[1]), i + PixelCanvas.glyphBox <= lines.count
            else { continue }
            let rows = lines[i..<(i + PixelCanvas.glyphBox)].map { row in (0..<w).map { row.count > $0 && Array(row)[$0] == "#" } }
            i += PixelCanvas.glyphBox
            out[Character(scalar)] = Mask(width: w, rows: rows)
        }
        return out
    }

    /// Characters in the atlas: printable ASCII and Latin-1.
    static let coverage: [Unicode.Scalar] = (Array(0x20...0x7E) + Array(0xA1...0xFF)).compactMap(Unicode.Scalar.init)

    /// Draws each covered character from Geneva the way the app always has and writes the atlas.
    static func write(to url: URL) throws {
        var out = """
        # RetroMIDI's bitmap font, drawn from Geneva 10 by `RetroMIDI --glyph-atlas` (see PixelCanvas.swift).
        # The Mac app and the web version both draw text from this file.
        # Each glyph: "U+code width", then \(PixelCanvas.glyphBox) rows of # (ink) and . (none). Row 0 is 1px above the text's top.

        """
        var partial = 0
        for scalar in coverage {
            let ch = Character(scalar)
            let probe = PixelCanvas(width: 40, height: PixelCanvas.glyphBox)
            let w = probe.charWidth(ch)
            probe.text(String(ch), 0, 1, Pal.black)
            let data = probe.ctx.data!.assumingMemoryBound(to: UInt8.self)
            let stride = probe.ctx.bytesPerRow
            out += String(format: "U+%04X %d\n", scalar.value, w)
            for y in 0..<PixelCanvas.glyphBox {
                out += String((0..<w).map { x -> Character in
                    let a = data[y * stride + x * 4 + 3]
                    if a != 0 && a != 255 { partial += 1 }
                    return a > 127 ? "#" : "."
                }) + "\n"
            }
        }
        if partial > 0 { throw EngineError.failed("\(partial) partly transparent pixels; the atlas would be lossy") }
        try out.write(to: url, atomically: true, encoding: .utf8)
    }
}
