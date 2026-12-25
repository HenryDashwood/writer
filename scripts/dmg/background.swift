import AppKit

// Finder draws the real app, alias, labels and title bar over this artwork.
let size = NSSize(width: 620, height: 340)
let image = NSImage(size: size)

func color(_ rgb: Int) -> NSColor {
    NSColor(srgbRed: CGFloat(rgb >> 16) / 255,
            green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: 1)
}

func centered(_ text: String, font: String, points: CGFloat, kern: CGFloat, ink: Int, y: CGFloat) {
    let typeface = NSFont(name: font, size: points)
        ?? NSFont(name: "Georgia", size: points)
        ?? NSFont(name: "TimesNewRomanPSMT", size: points)!
    let line = NSAttributedString(string: text, attributes: [
        .font: typeface, .foregroundColor: color(ink), .kern: kern,
    ])
    let rect = line.size()
    line.draw(at: NSPoint(x: (size.width - rect.width) / 2, y: size.height - y - rect.height / 2))
}

func star(_ path: CGMutablePath, x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
    path.move(to: CGPoint(x: x, y: y - height))
    for (dx, dy) in [(width, 0), (0, height), (-width, 0), (0, -height)] {
        path.addQuadCurve(to: CGPoint(x: x + dx, y: y + dy), control: CGPoint(x: x, y: y))
    }
    path.closeSubpath()
}

for scale in [1, 2] {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 620 * scale, pixelsHigh: 340 * scale,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let context = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    let cg = context.cgContext
    cg.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    color(0xfaf7ef).setFill()
    NSRect(origin: .zero, size: size).fill()
    centered("Install Writer", font: "IowanOldStyle-Roman", points: 36, kern: -1.5, ink: 0x201e1a, y: 53)
    centered("Drag Writer into Applications.", font: "Georgia", points: 16, kern: 0, ink: 0x595145, y: 89)

    // Arrow and stars, in a 156 × 80 box centred between the two icons.
    cg.translateBy(x: 232, y: size.height - 149)
    cg.scaleBy(x: 1, y: -1)
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 8, y: 52))
    path.addQuadCurve(to: CGPoint(x: 139, y: 46), control: CGPoint(x: 73, y: 0))
    path.addQuadCurve(to: CGPoint(x: 8, y: 52), control: CGPoint(x: 74, y: 11))
    path.addLines(between: [CGPoint(x: 145, y: 50), CGPoint(x: 113, y: 47),
                            CGPoint(x: 132, y: 41), CGPoint(x: 129, y: 23)])
    path.closeSubpath()
    star(path, x: 48, y: 56, width: 7, height: 9)
    star(path, x: 97, y: 9, width: 5, height: 7)
    cg.addPath(path)
    cg.setFillColor(color(0xbb801f).cgColor)
    cg.fillPath()
    NSGraphicsContext.restoreGraphicsState()
    rep.size = size
    image.addRepresentation(rep)
}
let data = NSBitmapImageRep.tiffRepresentationOfImageReps(in: image.representations, using: .lzw, factor: 0)!
try data.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
