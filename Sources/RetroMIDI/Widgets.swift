import AppKit

/// Windows 3.1-style widgets shared by the main window, its menus and dialogs.
extension PixelCanvas {

    // MARK: Text with an "&" mnemonic, like Windows resource strings ("E&xit")

    static func stripMnemonic(_ s: String) -> String { s.replacingOccurrences(of: "&", with: "") }

    static func mnemonic(_ s: String) -> Character? {
        guard let i = s.firstIndex(of: "&"), s.index(after: i) < s.endIndex else { return nil }
        return Character(s[s.index(after: i)].lowercased())
    }

    /// Draws a label and underlines the character after "&".
    @discardableResult
    func mnemonicText(_ s: String, _ x: Int, _ y: Int, _ c: CGColor) -> Int {
        let plain = Self.stripMnemonic(s)
        let w = text(plain, x, y, c)
        if let i = s.firstIndex(of: "&"), s.index(after: i) < s.endIndex {
            let prefix = String(s[s.startIndex..<i])
            let ch = s[s.index(after: i)]
            let ux = x + (prefix.isEmpty ? 0 : textWidth(prefix) + 1)
            hline(ux, ux + charWidth(ch) - 1, y + 11, c)
        }
        return w
    }

    /// Splits text into lines no wider than `width`.
    func wrap(_ s: String, width: Int) -> [String] {
        var lines: [String] = []
        var line = ""
        for word in s.split(separator: " ", omittingEmptySubsequences: false) {
            let candidate = line.isEmpty ? String(word) : line + " " + word
            if textWidth(candidate) <= width || line.isEmpty {
                line = candidate
            } else {
                lines.append(line)
                line = String(word)
            }
        }
        lines.append(line)
        return lines
    }

    // MARK: 3D pieces

    /// A push button: rounded black outline, 2px white highlight, 2px gray shadow.
    func bevel(_ r: IRect, pressed: Bool) {
        fill(r.x + 1, r.y + 1, r.w - 2, r.h - 2, Pal.gray)
        hline(r.x + 1, r.x + r.w - 2, r.y, Pal.black)
        hline(r.x + 1, r.x + r.w - 2, r.y + r.h - 1, Pal.black)
        vline(r.x, r.y + 1, r.y + r.h - 2, Pal.black)
        vline(r.x + r.w - 1, r.y + 1, r.y + r.h - 2, Pal.black)
        let x0 = r.x + 1, y0 = r.y + 1, x1 = r.x + r.w - 2, y1 = r.y + r.h - 2
        if pressed {
            hline(x0, x1, y0, Pal.dark)
            vline(x0, y0, y1, Pal.dark)
        } else {
            hline(x0, x1 - 1, y0, Pal.white); hline(x0, x1 - 2, y0 + 1, Pal.white)
            vline(x0, y0, y1 - 1, Pal.white); vline(x0 + 1, y0, y1 - 2, Pal.white)
            hline(x0, x1, y1, Pal.dark); hline(x0 + 1, x1, y1 - 1, Pal.dark)
            vline(x1, y0, y1, Pal.dark); vline(x1 - 1, y0 + 1, y1, Pal.dark)
        }
    }

    /// A labelled push button. The default button gets the extra black ring Windows 3.1 used.
    func button(_ r: IRect, _ label: String, pressed: Bool, isDefault: Bool) {
        var inner = r
        if isDefault {
            hline(r.x + 1, r.x + r.w - 2, r.y, Pal.black)
            hline(r.x + 1, r.x + r.w - 2, r.y + r.h - 1, Pal.black)
            vline(r.x, r.y + 1, r.y + r.h - 2, Pal.black)
            vline(r.x + r.w - 1, r.y + 1, r.y + r.h - 2, Pal.black)
            inner = IRect(x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2)
        }
        bevel(inner, pressed: pressed)
        let o = pressed ? 1 : 0
        let tw = textWidth(Self.stripMnemonic(label))
        mnemonicText(label, inner.x + (inner.w - tw) / 2 + o, inner.y + (inner.h - 12) / 2 + o, Pal.black)
    }

    /// Minimize / maximize arrow button from the title bar.
    func titleButton(_ r: IRect, up: Bool, pressed: Bool) {
        fill(r, Pal.gray)
        if pressed {
            hline(r.x, r.x + r.w - 1, r.y, Pal.dark)
            vline(r.x, r.y, r.y + r.h - 1, Pal.dark)
        } else {
            hline(r.x, r.x + r.w - 2, r.y, Pal.white)
            vline(r.x, r.y, r.y + r.h - 2, Pal.white)
            hline(r.x, r.x + r.w - 1, r.y + r.h - 1, Pal.dark)
            hline(r.x + 1, r.x + r.w - 1, r.y + r.h - 2, Pal.dark)
            vline(r.x + r.w - 1, r.y, r.y + r.h - 1, Pal.dark)
            vline(r.x + r.w - 2, r.y + 1, r.y + r.h - 1, Pal.dark)
        }
        let o = pressed ? 1 : 0
        let cx = r.x + r.w / 2 - 1 + o, cy = r.y + r.h / 2 - 2 + o
        for i in 0..<4 {
            hline(cx - i, cx + i, up ? cy + i : cy + 3 - i, Pal.black)
        }
    }

    /// The control-menu box at the left of a title bar (the "spacebar" icon).
    func controlBox(_ x: Int, _ y: Int, open: Bool) {
        fill(x, y, 18, 18, open ? Pal.navy : Pal.gray)
        fill(x + 3, y + 7, 13, 4, open ? Pal.black : Pal.dark)
        fill(x + 2, y + 6, 12, 3, Pal.white)
        frame(IRect(x: x + 2, y: y + 6, w: 12, h: 3), Pal.black)
    }

    /// A caption bar: navy with white bold text when active, white with black text when not.
    /// A title too long for the bar ends in "..." instead of running past it (over the buttons and
    /// the window's border). Capitals sit 5px from the top and 5px from the bottom.
    func caption(_ r: IRect, _ title: String, active: Bool) {
        fill(r, active ? Pal.navy : Pal.white)
        let t = fitted(title, maxWidth: r.w - 4, bold: true)
        let tw = textWidth(t, bold: true)
        text(t, r.x + max(2, (r.w - tw) / 2), r.y + 4, active ? Pal.white : Pal.black, bold: true)
    }

    /// Shortens text with "..." to fit `maxWidth`.
    func fitted(_ s: String, maxWidth: Int, bold: Bool = false) -> String {
        if textWidth(s, bold: bold) <= maxWidth { return s }
        var t = s
        while !t.isEmpty && textWidth(t + "...", bold: bold) > maxWidth { t.removeLast() }
        return t + "..."
    }

    static let checkRows = [
        "......#",
        ".....##",
        "#...###",
        "##.###.",
        "#####..",
        ".###...",
        "..#....",
    ]

    func checkmark(_ x: Int, _ y: Int, _ c: CGColor) {
        sprite(Self.checkRows, x, y, ["#": c])
    }

    // MARK: App icon (32x32): a tiny Windows 3.1 window holding an eighth note

    func appIcon(_ x: Int, _ y: Int) {
        fill(x + 2, y + 4, 28, 24, Pal.gray)
        frame(IRect(x: x + 2, y: y + 4, w: 28, h: 24), Pal.black)
        fill(x + 3, y + 5, 26, 5, Pal.navy)
        fill(x + 3, y + 5, 5, 5, Pal.gray); fill(x + 4, y + 7, 3, 1, Pal.white)
        hline(x + 3, x + 28, y + 10, Pal.black)
        fill(x + 4, y + 12, 24, 14, Pal.white)
        frame(IRect(x: x + 4, y: y + 12, w: 24, h: 14), Pal.black)
        fill(x + 17, y + 14, 2, 8, Pal.black)
        fill(x + 19, y + 14, 2, 1, Pal.black); fill(x + 20, y + 15, 2, 1, Pal.black)
        fill(x + 21, y + 16, 2, 2, Pal.black); fill(x + 21, y + 18, 1, 1, Pal.black)
        fill(x + 13, y + 21, 5, 3, Pal.black); fill(x + 14, y + 20, 4, 1, Pal.black)
    }
}
