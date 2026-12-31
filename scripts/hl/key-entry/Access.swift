import AppKit
import Darwin

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let menu = NSMenu()
let a = NSMenuItem()
menu.addItem(a)
let am = NSMenu()
am.addItem(withTitle: "退出", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
a.submenu = am
let e = NSMenuItem()
menu.addItem(e)
let edit = NSMenu(title:"编辑")
edit.addItem(withTitle:"粘贴", action:#selector(NSText.paste(_:)), keyEquivalent:"v")
edit.addItem(withTitle:"全选", action:#selector(NSText.selectAll(_:)), keyEquivalent:"a")
e.submenu = edit
app.mainMenu = menu

@MainActor final class Entry: NSObject, NSWindowDelegate {
    let field = NSSecureTextField(frame: NSRect(x:28,y:143,width:452,height:34))
    let error = NSTextField(labelWithString:"")
    let window = NSWindow(contentRect:NSRect(x:0,y:0,width:508,height:298),styleMask:[.titled,.closable],backing:.buffered,defer:false)
    let file = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/attention/deepseek.env")
    func show() {
        window.title = "Attention  ·  本机密钥输入"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = window.contentView!
        func label(_ title:String, _ y:CGFloat,_ size:CGFloat,_ h:CGFloat,_ bold:Bool = false) {
            let text = NSTextField(wrappingLabelWithString:title)
            text.frame = NSRect(x:28,y:y,width:452,height:h)
            text.font = .systemFont(ofSize:size,weight:bold ? .semibold : .regular)
            text.textColor = bold ? .labelColor : .secondaryLabelColor
            content.addSubview(text)
        }
        label("DeepSeek V4.1 Flash",245,22,29,true)
        label("请粘贴给 Attention HL 使用的 API 密钥。密钥以圆点显示。",201,14,33)
        field.placeholderString = "sk-…"
        field.font = .systemFont(ofSize:15)
        field.isBezeled = true
        field.isEditable = true
        field.isSelectable = true
        field.cell?.usesSingleLineMode = true
        content.addSubview(field)
        label("仅保存在 ~/.config/attention/deepseek.env，只有当前用户可读写。此窗口不会向网络发送任何内容。",81,13,47)
        error.frame = NSRect(x:28,y:60,width:452,height:21)
        error.textColor = .systemRed
        content.addSubview(error)
        let cancel = NSButton(title:"取消", target:self, action:#selector(cancelEntry))
        cancel.frame = NSRect(x:275,y:15,width:86,height:36)
        cancel.keyEquivalent = "\u{1b}"
        content.addSubview(cancel)
        let save = NSButton(title:"保存", target:self, action:#selector(saveEntry))
        save.frame = NSRect(x:364,y:15,width:116,height:36)
        save.keyEquivalent = "\r"
        content.addSubview(save)
        field.target=self
        field.action = #selector(saveEntry)
        window.defaultButtonCell = save.cell as? NSButtonCell
        window.center()
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(field)
        app.activate(ignoringOtherApps:true)
    }
    func windowWillClose(_ notification: Notification) { cancelEntry() }
    @objc func cancelEntry() { field.stringValue=""; app.terminate(nil) }
    @objc func saveEntry() {
        var key = field.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        if key.hasPrefix("DEEPSEEK_API_KEY=") { key.removeFirst("DEEPSEEK_API_KEY=".count) }
        guard key.range(of:#"^sk-[a-zA-Z0-9_-]{16,250}$"#,options:.regularExpression) != nil else {
            error.stringValue = "请粘贴完整的 DeepSeek API 密钥，通常以 sk- 开头。";return
        }
        let dir = file.deletingLastPathComponent()
        var info = stat()
        guard lstat(dir.path,&info)==0 && (info.st_mode & S_IFMT)==S_IFDIR && info.st_uid == getuid() && (info.st_mode & 0o077)==0 else {
            error.stringValue="保存目录权限不符，已停止。";return
        }
        umask(0o077)
        let temp = dir.appendingPathComponent("." + UUID().uuidString)
        let fd = open(temp.path, O_EXCL | O_CREAT | O_WRONLY | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { error.stringValue="无法创建本机文件。"; return }
        defer { unlink(temp.path) }
        let bytes = Data(("DEEPSEEK_API_KEY=" + key + "\n").utf8)
        let written = bytes.withUnsafeBytes { Darwin.write(fd,$0.baseAddress,bytes.count) }
        let flushed = fsync(fd)
        close(fd)
        guard written == bytes.count && flushed == 0 && link(temp.path,file.path)==0 else {
            error.stringValue="文件已存在或无法写入，未覆盖。";return
        }
        unlink(temp.path)
        field.stringValue = ""
        key = ""
        print("saved")
        app.terminate(nil)
    }
}
let entry = Entry()
entry.show()
app.run()
