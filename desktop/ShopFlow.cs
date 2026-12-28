using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class ShopFlowWindow : Form
{
    private readonly string root;
    private readonly WebView2 view = new WebView2();
    private readonly Label loading = new Label();
    private Process server;
    private readonly Timer restartTimer = new Timer { Interval = 400 };
    private NotifyIcon tray;
    private bool quitting;
    private string origin;
    private readonly string instance = Guid.NewGuid().ToString("N");

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", ".."));
        string key;
        using (var hash = System.Security.Cryptography.SHA256.Create())
            key = BitConverter.ToString(hash.ComputeHash(System.Text.Encoding.UTF8.GetBytes(root.ToLowerInvariant()))).Replace("-", "");
        bool created;
        using (var mutex = new System.Threading.Mutex(true, "Local\\ShopFlow-" + key, out created)) {
            if (!created) { MessageBox.Show("ShopFlow đang chạy. Mở lại từ biểu tượng dưới khay hệ thống.", "ShopFlow Ops"); return; }
            Application.Run(new ShopFlowWindow(root));
        }
    }

    private ShopFlowWindow(string installRoot)
    {
        root = installRoot;
        Text = "ShopFlow Ops";
        Size = new Size(1400, 900);
        MinimumSize = new Size(1000, 680);
        StartPosition = FormStartPosition.CenterScreen;
        Icon = SystemIcons.Application;
        loading.Text = "Đang mở ShopFlow…";
        loading.Dock = DockStyle.Fill;
        loading.TextAlign = ContentAlignment.MiddleCenter;
        loading.Font = new Font("Segoe UI", 14);
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        Controls.Add(loading);
        var menu = new ContextMenuStrip();
        menu.Items.Add("Mở ShopFlow", null, delegate { Show(); WindowState = FormWindowState.Normal; Activate(); });
        menu.Items.Add("Thoát ShopFlow", null, delegate { quitting = true; Close(); });
        tray = new NotifyIcon { Icon = Icon, Text = "ShopFlow Ops", ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += delegate { Show(); WindowState = FormWindowState.Normal; Activate(); };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (!quitting && e.CloseReason == CloseReason.UserClosing) {
                e.Cancel = true; Hide(); tray.ShowBalloonTip(2500, "ShopFlow Ops", "App tiếp tục chạy dưới khay hệ thống. Chọn Thoát ShopFlow để dừng.", ToolTipIcon.Info);
            }
        };
        FormClosed += delegate { restartTimer.Stop(); restartTimer.Dispose(); tray.Dispose(); StopServer(); };
        Shown += async delegate { await InitializeApp(); };
    }

    private async Task InitializeApp()
    {
        try {
            string app = Path.Combine(root, "app");
            Directory.CreateDirectory(Path.Combine(root, "logs"));
            int port = FindPort();
            origin = "http://127.0.0.1:" + port;
            var start = new ProcessStartInfo(Path.Combine(app, "runtime", "node.exe"), "--env-file=.env server.mjs");
            start.WorkingDirectory = app;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.EnvironmentVariables["HOST"] = "127.0.0.1";
            start.EnvironmentVariables["PORT"] = port.ToString();
            start.EnvironmentVariables["APP_MODE"] = "live";
            start.EnvironmentVariables["SHOPFLOW_DESKTOP_INSTANCE"] = instance;
            start.EnvironmentVariables["SHOPFLOW_DESKTOP_RESTART_SUPPORTED"] = "true";
            StartBackend(start);
            restartTimer.Tick += delegate {
                try { if (server.HasExited && server.ExitCode == 42) StartBackend(start); }
                catch (Exception restartError) { restartTimer.Stop(); Log(restartError.ToString()); loading.Text = "Đã lưu cấu hình. Hãy thoát và mở lại ShopFlow."; loading.Show(); loading.BringToFront(); }
            };
            restartTimer.Start();
            bool ready = false;
            for (int attempt = 0; attempt < 80; attempt++) {
                if (server.HasExited) throw new Exception("Server đã dừng. Xem logs\\desktop.log.");
                ready = await Task.Run(delegate {
                    try {
                        var request = (HttpWebRequest)WebRequest.Create(origin + "/api/health");
                        request.Timeout = 800;
                        using (var response = request.GetResponse())
                        using (var reader = new StreamReader(response.GetResponseStream()))
                            return reader.ReadToEnd().Contains(instance);
                    } catch { return false; }
                });
                if (ready) break;
                await Task.Delay(250);
            }
            if (!ready) throw new Exception("Không kết nối được server của app.");
            await EnsureRuntime();
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "webview-profile"));
            await view.EnsureCoreWebView2Async(env);
            view.CoreWebView2.Settings.AreDevToolsEnabled = true;
            view.CoreWebView2.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) {
                e.Handled = true; OpenExternal(e.Uri);
            };
            view.CoreWebView2.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) {
                Uri uri;
                if (Uri.TryCreate(e.Uri, UriKind.Absolute, out uri) && uri.GetLeftPart(UriPartial.Authority) != origin && uri.Scheme != "about") {
                    e.Cancel = true; OpenExternal(e.Uri);
                }
            };
            view.CoreWebView2.NavigationCompleted += delegate { loading.Hide(); };
            view.Source = new Uri(origin);
        } catch (Exception error) {
            Log(error.ToString());
            loading.Text = "Không mở được ShopFlow.\n" + error.Message + "\nChi tiết: " + Path.Combine(root, "logs", "desktop.log");
            loading.BringToFront();
        }
    }

    private async Task EnsureRuntime()
    {
        try { CoreWebView2Environment.GetAvailableBrowserVersionString(); return; }
        catch (WebView2RuntimeNotFoundException) { }
        loading.Text = "Đang cài Microsoft WebView2…";
        var start = new ProcessStartInfo(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MicrosoftEdgeWebview2Setup.exe"), "/silent /install");
        start.UseShellExecute = false; start.CreateNoWindow = true;
        var installer = Process.Start(start);
        bool finished = await Task.Run(delegate { return installer.WaitForExit(180000); });
        if (!finished) throw new Exception("WebView2 chưa cài xong. Kiểm tra mạng rồi mở lại app.");
        CoreWebView2Environment.GetAvailableBrowserVersionString();
    }

    private static int FindPort()
    {
        for (int port = 4174; port < 4194; port++) {
            try { var listener = new TcpListener(IPAddress.Loopback, port); listener.Start(); listener.Stop(); return port; }
            catch (SocketException) { }
        }
        throw new Exception("Các cổng 4174–4193 đều đang được dùng.");
    }

    private static void OpenExternal(string url)
    {
        Uri uri;
        if (Uri.TryCreate(url, UriKind.Absolute, out uri) && (uri.Scheme == "https" || uri.Scheme == "http"))
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }

    private readonly object logLock = new object();
    private void StartBackend(ProcessStartInfo start)
    {
        if(server != null) server.Dispose();
        server = new Process { StartInfo = start };
        server.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) Log(e.Data); };
        server.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) Log(e.Data); };
        server.Start(); server.BeginOutputReadLine(); server.BeginErrorReadLine();
    }
    private void Log(string text)
    {
        try { lock (logLock) File.AppendAllText(Path.Combine(root, "logs", "desktop.log"), DateTime.UtcNow.ToString("o") + " " + text + Environment.NewLine); } catch { }
    }
    private void StopServer() { try { if (server != null && !server.HasExited) server.Kill(); } catch { } }
}
