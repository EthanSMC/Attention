// Local wrapper around the private SSH transport and
// the unmodified noVNC page. Credentials go directly to the official page.
// No page inspection, script injection, timer, clipboard or stored image.
import AppKit
import WebKit

final class Connector:NSObject,NSWindowDelegate,NSApplicationDelegate {
    let guest="@GUEST@"
    let port=Int("@PORT@")!
    let window=NSWindow(contentRect:NSRect(x:0,y:0,width:1160,height:818),styleMask:[.closable,.titled,.resizable,.miniaturizable],backing:.buffered,defer:false)
    let open=NSButton(title:"连接小红书官方页面",target:nil,action:nil)
    let finish=NSButton(title:"已登录，断开桌面",target:nil,action:nil)
    let info=NSTextField(labelWithString:"点右侧连接，核对浏览器内的 www.xiaohongshu.com，再用小红书 App 扫码。")
    let note=NSTextField(labelWithString:"Attention · 本批专用浏览器")
    let help=NSTextField(wrappingLabelWithString:"只有点击「连接小红书官方页面」才会打开远程桌面。\n在小红书官方网页完成登录后，点「已登录，断开桌面」。\n不要在聊天里发送验证码。")
    var viewer:WKWebView?
    var process:Process?
    var pipe:Pipe?
    var closed=false
    var userAction=false

    func applicationDidFinishLaunching(_ n:Notification) {
        guard guest.range(of:"^/home/[a-z_][a-z0-9_-]{0,30}/[.]local/state/attention/[a-f0-9]{16}$",options:.regularExpression) != nil,
              port>1024 && port<=65535 else{ NSApp.terminate(nil);return }
        window.title="Attention · 小红书登录与重连"
        window.isRestorable=false;window.delegate=self
        window.minSize=NSSize(width:890,height:580)
        let b=window.contentView!.bounds
        info.frame=NSRect(x:16,y:b.height-42,width:b.width-424,height:28)
        info.autoresizingMask=[.width,.minYMargin]
        open.target=self;open.action = #selector(start)
        finish.target=self;finish.action = #selector(end)
        open.frame=NSRect(x:b.width-386,y:b.height-47,width:194,height:38)
        finish.frame=NSRect(x:b.width-190,y:b.height-47,width:182,height:38)
        for button in [open,finish]{button.autoresizingMask=[.minXMargin,.minYMargin]}
        finish.isEnabled=false
        note.frame=NSRect(x:75,y:b.height-240,width:b.width-135,height:44)
        note.font=NSFont.systemFont(ofSize:29,weight:.semibold)
        note.autoresizingMask=[.width,.minYMargin]
        help.frame=NSRect(x:75,y:b.height-382,width:b.width-136,height:122)
        help.font=NSFont.systemFont(ofSize:17)
        help.lineBreakMode = .byWordWrapping
        help.autoresizingMask=[.width,.minYMargin]
        [info,open,finish,note,help].forEach{window.contentView!.addSubview($0)}
        window.center();window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true)
    }

    @objc func start(){
        guard process==nil && !closed else{return}
        userAction=false
        let config = NSHomeDirectory()+"/.config/attention/reader-host.json"
        var st = stat()
        guard lstat(config, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG,
              st.st_uid == getuid(), (st.st_mode & 0o077) == 0,
              let raw = try? Data(contentsOf: URL(fileURLWithPath:config)),
              let opts = try? JSONDecoder().decode([String:String].self, from:raw),
              let user = opts["user"], let host = opts["host"], let identity = opts["identity"],
              user != "root", user.range(of:"^[a-z_][a-z0-9_-]{0,30}$", options:.regularExpression) != nil,
              guest.hasPrefix("/home/"+user+"/.local/state/attention/"),
              host.range(of:"^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$", options:.regularExpression) != nil,
              identity.range(of:"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,120}$", options:.regularExpression) != nil
        else { info.stringValue="请检查本机读取服务的连接配置。";return }
        let proc=Process(),output=Pipe(),commands=Pipe()
        proc.executableURL=URL(fileURLWithPath:"/usr/bin/ssh")
        proc.arguments=["-T","-o","BatchMode=yes","-o","ConnectTimeout=8","-o","ConnectionAttempts=1",
           "-o","ExitOnForwardFailure=yes","-o","StrictHostKeyChecking=yes","-o","UpdateHostKeys=no",
           "-o","ServerAliveInterval=15","-o","ServerAliveCountMax=6","-o","ForwardAgent=no",
           "-o","ForwardX11=no","-o","IdentitiesOnly=yes","-i",NSHomeDirectory()+"/.ssh/"+identity,
           "-L","127.0.0.1:\(port):\(guest)/display/screen.sock",user+"@"+host,
           "cd "+guest+" && python3 -B authorize_once.py"]
        proc.standardInput=commands;proc.standardOutput=output;proc.standardError=FileHandle.nullDevice
        info.stringValue="正在准备官方登录页…"
        open.isEnabled=false;finish.isEnabled=false;process=proc;pipe=commands
        DispatchQueue.global(qos:.userInitiated).async {
            var status="not_ready"
            do{
                try proc.run()
                var rest=""
                while true {
                    let buf=output.fileHandleForReading.availableData
                    if buf.isEmpty{break}
                    rest+=String(decoding:buf,as:UTF8.self)
                    while let i=rest.firstIndex(of:"\n"){
                        let tag=String(rest[..<i]);rest.removeSubrange(...i)
                        if tag=="owner_window_ready" {DispatchQueue.main.async{self.display()}}
                        if ["signed_in","not_confirmed","not_ready","unavailable"].contains(tag){status=tag}
                    }
                }
                proc.waitUntilExit()
            }catch{}
            let final=status
            DispatchQueue.main.async { self.finishUI(final) }
        }
    }
    func display(){
        guard !closed && !userAction else{return}
        let w=window.contentView!,cfg=WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()
        let browser=WKWebView(frame:NSRect(x:0,y:0,width:w.bounds.width,height:w.bounds.height-58),configuration:cfg)
        viewer=browser;browser.autoresizingMask=[.height,.width]
        note.isHidden=true;help.isHidden=true
        w.addSubview(browser)
        window.makeFirstResponder(browser)
        finish.isEnabled=true
        info.stringValue="请只在远程浏览器的 www.xiaohongshu.com 中完成扫码和验证。"
        browser.load(URLRequest(url:URL(string:"http://127.0.0.1:\(port)/vnc_lite.html?scale=true")!,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:25))
    }
    @objc func end(){
        guard !userAction else{return}
        userAction=true
        finish.isEnabled=false;info.stringValue="正在核对登录并断开连接…"
        try? pipe?.fileHandleForWriting.write(contentsOf:Data([1]))
        try? pipe?.fileHandleForWriting.close()
    }
    func finishUI(_ status:String){
        guard !closed else{return}
        process=nil;pipe=nil
        viewer?.stopLoading();viewer?.removeFromSuperview();viewer=nil
        finish.isEnabled=false;note.isHidden=false;help.isHidden=false
        open.isEnabled=true
        if status=="signed_in" {
            info.stringValue="登录已确认，桌面已关闭。"
            note.stringValue="已连接专用账号"
            help.stringValue="可以关闭此窗口。请在聊天中告知登录完成，便于验证自动读取。"
        } else {
            info.stringValue="会话已关闭或未确认登录。需要时可以重新连接。"
        }
    }
    func windowWillClose(_ n:Notification){
        if process != nil{end()}
        closed=true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
}
let app=NSApplication.shared
let controller=Connector()
app.delegate=controller
app.setActivationPolicy(.regular)
app.run()
