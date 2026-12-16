// 服务器控制台 —— 桌面壳
// 干三件事：把面板服务拉起来（隐藏窗口）、给它套一个原生窗口、关窗口时按用户意愿收尾。
// 编译：csc /target:winexe /platform:x64 /codepage:65001 ...

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ServerConsole
{
    internal static class Program
    {
        /// <summary>面板端口；可用环境变量 SERVERCONSOLE_PORT 覆盖，方便一台机器跑两份</summary>
        private static readonly int PanelPort = ReadPort();
        private const string MutexName = "Global\\ServerConsoleSingleInstance";

        /// <summary>面板 node 进程；只有本次是我们拉起来的时候才非空</summary>
        internal static Process NodeProc;
        internal static bool OwnsServer;

        private static int ReadPort()
        {
            try
            {
                string p = Environment.GetEnvironmentVariable("SERVERCONSOLE_PORT");
                int v;
                if (!string.IsNullOrEmpty(p) && int.TryParse(p, out v) && v > 0 && v < 65536) return v;
            }
            catch { }
            return 8791;
        }

        // ---- DPI：不做这一步，150% 缩放的笔记本上整个窗口会被系统拉伸成糊的 ----
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        private static readonly IntPtr DpiPerMonitorV2 = new IntPtr(-4);

        [DllImport("user32.dll")]
        private static extern uint GetDpiForSystem();

        /// <summary>系统缩放倍数（150% 就是 1.5）。DPI 感知开了以后窗口尺寸要自己乘，否则在 2K 屏上只有半屏大。</summary>
        internal static float DpiScale = 1f;

        private static void MakeDpiAware()
        {
            try { if (SetProcessDpiAwarenessContext(DpiPerMonitorV2)) { } } catch { }
            try { SetProcessDPIAware(); } catch { }
            try
            {
                uint dpi = GetDpiForSystem();
                if (dpi >= 96 && dpi <= 480) DpiScale = dpi / 96f;
            }
            catch { DpiScale = 1f; }
        }

        [STAThread]
        private static void Main()
        {
            MakeDpiAware(); // 必须在任何窗口创建之前
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            // 单实例：重复双击就把已有窗口顶到前面，不要再起一个面板
            bool created;
            var mutex = new Mutex(true, MutexName, out created);
            if (!created)
            {
                MessageBox.Show("服务器控制台已经开着了，看任务栏。", "服务器控制台",
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            string root = FindRoot();
            string url = "http://127.0.0.1:" + PanelPort + "/";

            // 第一次运行时在桌面和开始菜单各放一个图标，之后从图标双击就能进软件
            EnsureShortcuts();

            if (!PortOpen(PanelPort))
            {
                if (!StartPanel(root))
                {
                    MessageBox.Show(
                        "面板没能启动。\n\n请确认目录里有 runtime\\node.exe 和 server.js，\n或者双击 start.bat 看具体报错。",
                        "服务器控制台", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                OwnsServer = true;
                if (!WaitPort(PanelPort, 45000))
                {
                    MessageBox.Show("面板启动超时（45 秒）。\n\n可能是端口被占用，或者杀毒软件拦住了 node.exe。",
                        "服务器控制台", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
            }

            try
            {
                Application.Run(new MainForm(url, root));
            }
            catch (Exception ex)
            {
                // WebView2 起不来（比如缺运行时），至少让用户能用浏览器进去
                try { Process.Start(url); } catch { }
                MessageBox.Show("内置窗口组件不可用，已改用系统浏览器打开。\n\n" + ex.Message,
                    "服务器控制台", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }

            GC.KeepAlive(mutex);
        }

        /// <summary>壳放在 bin\launcher 下，向上找带 server.js 的那层当面板根目录</summary>
        private static string FindRoot()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            for (int i = 0; i < 4; i++)
            {
                try
                {
                    if (File.Exists(Path.Combine(dir, "server.js")))
                        return dir;
                }
                catch { }
                var parent = Directory.GetParent(dir);
                if (parent == null) break;
                dir = parent.FullName.TrimEnd('\\');
            }
            return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        }

        /// <summary>
        /// 桌面 + 开始菜单快捷方式，只建一次。用 WScript.Shell 的 COM 接口（系统自带），
        /// 这样不需要引用 Windows Script Host 的互操作程序集。
        /// </summary>
        private static void EnsureShortcuts()
        {
            try
            {
                string exe = System.Reflection.Assembly.GetExecutingAssembly().Location;
                if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) return;

                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string workDir = Path.GetDirectoryName(exe);

                MakeShortcut(Path.Combine(desktop, "服务器控制台.lnk"), exe, workDir);
                MakeShortcut(Path.Combine(Path.Combine(programs, "服务器控制台"), "服务器控制台.lnk"), exe, workDir);
            }
            catch { }
        }

        private static void MakeShortcut(string lnkPath, string target, string workDir)
        {
            try
            {
                if (File.Exists(lnkPath)) return;
                string dir = Path.GetDirectoryName(lnkPath);
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);

                object shell = null;
                object lnk = null;
                try
                {
                    Type t = Type.GetTypeFromProgID("WScript.Shell");
                    if (t == null) return;
                    shell = Activator.CreateInstance(t);
                    lnk = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                    if (lnk == null) return;

                    Type lt = lnk.GetType();
                    lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { target });
                    lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { workDir });
                    lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { target + ",0" });
                    lt.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { "泰拉瑞亚服务器控制台" });
                    lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, new object[] { });
                }
                finally
                {
                    if (lnk != null) System.Runtime.InteropServices.Marshal.ReleaseComObject(lnk);
                    if (shell != null) System.Runtime.InteropServices.Marshal.ReleaseComObject(shell);
                }
            }
            catch { }
        }

        /// <summary>用自带的 node 起面板，不弹出任何控制台窗口</summary>
        private static bool StartPanel(string root)
        {
            try
            {
                string node = Path.Combine(root, "runtime", "node.exe");
                string script = Path.Combine(root, "server.js");
                if (!File.Exists(node) || !File.Exists(script)) return false;

                var psi = new ProcessStartInfo(node, "\"" + script + "\" --port " + PanelPort);
                psi.WorkingDirectory = root;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                // 面板自己的日志还是留一份，出问题能查
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;

                var p = new Process();
                p.StartInfo = psi;
                string logDir = Path.Combine(root, "data");
                Directory.CreateDirectory(logDir);
                string logPath = Path.Combine(logDir, "panel.log");
                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null) AppendLog(logPath, e.Data);
                };
                p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null) AppendLog(logPath, e.Data);
                };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                NodeProc = p;
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static readonly object LogLock = new object();

        private static void AppendLog(string path, string line)
        {
            try
            {
                lock (LogLock)
                {
                    File.AppendAllText(path, DateTime.Now.ToString("HH:mm:ss") + " " + line + Environment.NewLine);
                }
            }
            catch { }
        }

        internal static bool PortOpen(int port)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    IAsyncResult ar = c.BeginConnect("127.0.0.1", port, null, null);
                    if (!ar.AsyncWaitHandle.WaitOne(400)) return false;
                    c.EndConnect(ar);
                    return true;
                }
            }
            catch { return false; }
        }

        private static bool WaitPort(int port, int timeoutMs)
        {
            int waited = 0;
            while (waited < timeoutMs)
            {
                if (PortOpen(port)) return true;
                Thread.Sleep(350);
                waited += 350;
            }
            return false;
        }

        /// <summary>连子进程带孙子进程一起收掉，别留孤儿服务器</summary>
        internal static void KillTree(int pid)
        {
            try
            {
                var psi = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                Process.Start(psi).WaitForExit(6000);
            }
            catch { }
        }
    }

    internal sealed class MainForm : Form
    {
        private readonly WebView2 _web = new WebView2();
        private readonly string _url;
        private readonly string _userDataDir;

        public MainForm(string url, string root)
        {
            _url = url;
            _userDataDir = Path.Combine(root, "data", "webview");

            Text = "服务器控制台";
            float k = Program.DpiScale > 0 ? Program.DpiScale : 1f;
            Width = (int)(1280 * k);
            Height = (int)(860 * k);
            MinimumSize = new Size((int)(960 * k), (int)(620 * k));
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(18, 20, 24);
            Font = new Font("Microsoft YaHei UI", 9f);

            _web.Dock = DockStyle.Fill;
            _web.DefaultBackgroundColor = Color.FromArgb(18, 20, 24);
            Controls.Add(_web);
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            try
            {
                Directory.CreateDirectory(_userDataDir);
                var env = await CoreWebView2Environment.CreateAsync(null, _userDataDir, null);
                await _web.EnsureCoreWebView2Async(env);

                var st = _web.CoreWebView2.Settings;
                st.AreDevToolsEnabled = false;
                st.AreDefaultContextMenusEnabled = false;
                st.IsStatusBarEnabled = false;
                st.AreBrowserAcceleratorKeysEnabled = false;

                // 外部链接交给系统浏览器，别在应用窗口里跳走
                _web.CoreWebView2.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs args)
                {
                    args.Handled = true;
                    try { Process.Start(args.Uri); } catch { }
                };

                _web.CoreWebView2.Navigate(_url);
            }
            catch (Exception ex)
            {
                try { Process.Start(_url); } catch { }
                MessageBox.Show("内置窗口组件不可用，已改用系统浏览器打开。\n\n" + ex.Message,
                    "服务器控制台", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                Close();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (Program.OwnsServer && Program.NodeProc != null && !Program.NodeProc.HasExited)
            {
                var r = MessageBox.Show(
                    "服务器和面板都还开着。\n\n" +
                    "点「是」：一起关掉（玩家会掉线）\n" +
                    "点「否」：只关这个窗口，服务器在后台继续跑，下次双击图标就能回来",
                    "服务器控制台", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question,
                    MessageBoxDefaultButton.Button2);

                if (r == DialogResult.Cancel) { e.Cancel = true; return; }
                if (r == DialogResult.Yes)
                {
                    try { Program.NodeProc.Kill(); } catch { }
                    Program.KillTree(Program.NodeProc.Id);
                    Thread.Sleep(400);
                }
            }
            base.OnFormClosing(e);
        }
    }
}


