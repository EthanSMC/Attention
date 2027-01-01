// Local, one-shot measurements of explicitly selected images only.
// No screenshot, clipboard, browser profile, URL, audio, or upload APIs.
import Foundation
import Vision
import ImageIO
import CryptoKit

enum VisionFailure: Error { case input, decode, duplicate, unsupported }

struct Frame: Encodable {
    let ordinal: Int
    let width: Int
    let height: Int
    let confidentLines: Int
    let lowConfidence: Int
    let han: Int
    let units: Int
    let novelUnits: Int
    let repeated: Int
    let distinctImage: Bool
    let multiline: Bool
    let lowerThirdLines: Int
}
struct Summary: Encodable {
    let method: String
    let frames: [Frame]
    let novelUnits: Int
    let commonLines: Int
    let repeatedUnits: Int
}
private func normalized(_ value: String) -> String {
    let s = value.precomposedStringWithCompatibilityMapping
    return String(s.filter { !$0.isWhitespace && ($0.isLetter || $0.isNumber) })
}
private func hanCount(_ text: String) -> Int {
    text.unicodeScalars.filter { scalar in
        (0x3400...0x9fff).contains(scalar.value) || (0x20000...0x2a6df).contains(scalar.value)
    }.count
}
private func load(_ path: String) throws -> CGImage {
    let url = URL(fileURLWithPath: path)
    let props = try url.resourceValues(forKeys: [.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])
    guard props.isRegularFile == true, props.isSymbolicLink != true,
          let size = props.fileSize, size < 20_000_000,
          let source = CGImageSourceCreateWithURL(url as CFURL,nil),
          let meta = CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
          let width = meta[kCGImagePropertyPixelWidth] as? Int,
          let height = meta[kCGImagePropertyPixelHeight] as? Int,
          width > 50, height > 50, width <= 12000, height <= 12000,
          width * height <= 40_000_000 else { throw VisionFailure.input }
    let settings: [CFString:Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways:true,
        kCGImageSourceCreateThumbnailWithTransform:true,
        kCGImageSourceThumbnailMaxPixelSize:3000,
        kCGImageSourceShouldCacheImmediately:true
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source,0,settings as CFDictionary) else {
        throw VisionFailure.decode
    }
    return image
}
private func analyze(_ files:[String]) throws -> Summary {
    var seen = Set<String>()
    var fingerprints = Set<SHA256.Digest>()
    var frames = [Frame]()
    var frequency = [String:Int]()
    guard (1...40).contains(files.count) else { throw VisionFailure.input }
    for (index,file) in files.enumerated() {
        try autoreleasepool {
            let image = try load(file)
            let fingerprint = SHA256.hash(data:try Data(contentsOf:URL(fileURLWithPath:file),options:.mappedIfSafe))
            let novel = fingerprints.insert(fingerprint).inserted
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            let allowed = try request.supportedRecognitionLanguages()
            let langs = ["zh-Hans","zh-Hant","en-US"].filter { allowed.contains($0) }
            guard langs.contains("zh-Hans") else { throw VisionFailure.unsupported }
            request.recognitionLanguages = langs
            request.usesLanguageCorrection = true
            request.minimumTextHeight = 0.010
            try VNImageRequestHandler(cgImage:image,options:[:]).perform([request])
            var n=0, low=0, han=0, units=0, added=0, duplicate=0, lower=0
            var onPage = Set<String>()
            for item in request.results ?? [] {
                guard let candidate = item.topCandidates(1).first else { continue }
                let line = normalized(candidate.string)
                if candidate.confidence < 0.65 { low+=1; continue }
                guard line.count >= 3, line.contains(where:{$0.isLetter}),
                    !line.contains("小红书号"), !line.contains("小红书ID"), line != "小红书" else { continue }
                n+=1
                if item.boundingBox.midY < 0.39 { lower+=1 }
                han+=hanCount(line)
                units+=line.count
                if onPage.insert(line).inserted { frequency[line,default:0]+=1 }
                if seen.insert(line).inserted { added+=line.count } else { duplicate+=1 }
            }
            frames.append(Frame(ordinal:index+1, width:image.width, height:image.height,
                confidentLines:n, lowConfidence:low, han:han, units:units, novelUnits:added,
                repeated:duplicate, distinctImage:novel, multiline:n>=3&&han>=20, lowerThirdLines:lower))
        }
    }
    let common=frequency.filter { $0.value>=max(2,(files.count+1)/2) }
    return Summary(method:"Apple Vision local text recognition",frames:frames,
        novelUnits:frames.reduce(0){$0+$1.novelUnits},commonLines:common.count,
        repeatedUnits:common.keys.reduce(0){$0+$1.count})
}
do {
    let result=try analyze(Array(CommandLine.arguments.dropFirst()))
    print(String(decoding:try JSONEncoder().encode(result),as:UTF8.self))
} catch {
    FileHandle.standardError.write(Data("Vision could not verify the selected input\n".utf8))
    exit(1)
}
