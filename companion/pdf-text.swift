// Read a single PDF from stdin. Never open a user-supplied path or URL.
import Foundation
import PDFKit

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let pdf = PDFDocument(data: input) else { exit(1) }
guard !pdf.isLocked else { exit(3) }
var count = 0
for index in 0..<pdf.pageCount {
    autoreleasepool {
        guard let page = pdf.page(at: index) else { exit(1) }
        let text = page.string ?? ""
        count += text.utf16.count
        guard count <= 100_000 else { exit(2) }
        print(text)
    }
}
