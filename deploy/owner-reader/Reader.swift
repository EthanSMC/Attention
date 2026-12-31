import AppKit
import Foundation

// No account information, URLs, article text, or passwords in the UI or defaults.
@MainActor
final class Reader: NSObject, NSApplicationDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let menu = NSMenu()
    private let status = NSMenuItem(title: "正在连接", action: nil, keyEquivalent: "")
    private let count = NSMenuItem(title: "本次已整理 0 篇", action: nil, keyEquivalent: "")
    private let toggle = NSMenuItem(title: "暂停接收", action: #selector(toggleReader), keyEquivalent: "")
    private var task: Process?
    private var output: Pipe?
    private var control: Pipe?
    private var receipts = 0
    private var pending = ""
    private var paused = false
    private var generation = 0

    func applicationDidFinishLaunching(_ notification: Notification) {
        menu.autoenablesItems = false
        let header = NSMenuItem(title: "Attention · 公众号", action: nil, keyEquivalent: "")
        for line in [header, status, count] { line.isEnabled = false; menu.addItem(line) }
        menu.addItem(.separator())
        let scope = NSMenuItem(title: "只处理你的收藏，仅读取可见正文", action: nil, keyEquivalent: "")
        scope.isEnabled = false; menu.addItem(scope)
        let detail = NSMenuItem(title: "只回传短要点、标签、标题和字数", action: nil, keyEquivalent: "")
        detail.isEnabled = false; menu.addItem(detail)
        menu.addItem(.separator())
        let go = NSMenuItem(title: "打开我的收藏", action: #selector(openAttention), keyEquivalent: "")
        go.target = self; menu.addItem(go)
        toggle.target = self; menu.addItem(toggle)
        let quit = NSMenuItem(title: "退出公众号助手", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        quit.target = NSApp; menu.addItem(quit)
        item.menu = menu
        item.button?.setAccessibilityLabel("Attention 公众号助手")
        begin()
    }

    private func show(_ text: String, _ name: String = "doc.text.magnifyingglass") {
        status.title = text
        item.button?.toolTip = "Attention · 公众号\n" + text
        let icon = NSImage(systemSymbolName: name, accessibilityDescription: text)
        icon?.isTemplate = true
        item.button?.image = icon
        item.button?.title = icon == nil ? "阅" : ""
    }

    private func begin() {
        generation += 1
        let ticket = generation
        paused = false; pending = ""; toggle.title = "暂停接收"
        show("正在连接 Attention", "arrow.triangle.2.circlepath")
        guard let file = Bundle.main.url(forResource: "read", withExtension: "cjs"),
              FileManager.default.isExecutableFile(atPath: "/opt/homebrew/bin/node") else {
            fail(); return
        }
        let process = Process(), pipe = Pipe(), parent = Pipe()
        process.executableURL = URL(fileURLWithPath: "/opt/homebrew/bin/node")
        process.arguments = [file.path, "--foreground"]
        process.environment = ["HOME": FileManager.default.homeDirectoryForCurrentUser.path,
                               "PATH": "/opt/homebrew/bin:/usr/bin:/bin",
                               "LANG": "zh_CN.UTF-8", "ATTENTION_LOCAL_PARENT": "yes"]
        process.currentDirectoryURL = file.deletingLastPathComponent()
        process.standardOutput = pipe; process.standardInput = parent; process.standardError = FileHandle.nullDevice
        output = pipe; control = parent; task = process
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, data.count <= 512, let text = String(data: data, encoding: .utf8) else {
                handle.readabilityHandler = nil; return
            }
            Task { @MainActor in self?.consume(text, ticket) }
        }
        process.terminationHandler = { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == ticket, !self.paused else { return }
                self.fail()
            }
        }
        do { try process.run() } catch { fail() }
    }

    private func consume(_ text: String, _ ticket: Int) {
        if ticket != generation || paused { return }
        pending.append(text)
        if pending.count > 1024 { fail(); return }
        while let i = pending.firstIndex(of: "\n") {
            let word = String(pending[..<i])
            pending.removeSubrange(...i)
            switch word {
            case "connected": show("已连接，等待新收藏")
            case "reading": show("正在核对公众号原文", "doc.text.viewfinder")
            case "accepted":
                receipts += 1; count.title = "本次已整理 \(receipts) 篇"
                show("要点已保存，等待新收藏", "checkmark.circle")
            case "not_ready": show("上篇未取得正文，仍在接收", "exclamationmark.circle")
            case "paused": show("来源需要验证，已暂停读取", "hand.raised")
            case "disconnected": show("连接中断，等待重新连接", "wifi.slash")
            case "failed": fail(); return
            default: break
            }
        }
    }

    private func fail() {
        stop(); toggle.title = "重新连接"
        show("助手未启动，请检查本机运行环境", "exclamationmark.triangle")
    }
    private func stop() {
        paused = true; generation += 1
        try? control?.fileHandleForWriting.close()
        if let task, task.isRunning { task.terminate() }
        output?.fileHandleForReading.readabilityHandler = nil
        task = nil; output = nil; control = nil
    }
    @objc private func toggleReader() {
        if paused { begin() }
        else { stop(); toggle.title = "继续接收"; show("已暂停，未读收藏会保留", "pause.circle") }
    }
    @objc private func openAttention() {
        if let url = URL(string: "https://attention.noveltystudio.cn/account") { NSWorkspace.shared.open(url) }
    }
    func applicationWillTerminate(_ notification: Notification) { stop() }
}

@main
enum Entry {
    @MainActor static func main() {
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        let delegate = Reader()
        application.delegate = delegate
        withExtendedLifetime(delegate) { application.run() }
    }
}
