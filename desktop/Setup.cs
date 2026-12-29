using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

internal static class Setup
{
    private static string root;
    private static string stage = "khởi tạo";
    [STAThread]
    private static int Main(string[] args)
    {
        root = Environment.GetEnvironmentVariable("SHOPFLOW_INSTALL_ROOT");
        if (String.IsNullOrWhiteSpace(root)) root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ShopFlowOps");
        bool extractOnly = Array.IndexOf(args, "--extract-only") >= 0;
        try {
            root = Path.GetFullPath(root);
            Directory.CreateDirectory(root);
            Directory.CreateDirectory(Path.Combine(root, "logs"));
            stage = "sao lưu dữ liệu phiên bản trước";
            BackupExistingWorkspace();
            stage = "giải nén app";
            using (var payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(payload, ZipArchiveMode.Read)) {
                string prefix = root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                foreach (var entry in zip.Entries) {
                    string relative = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                    string destination = Path.GetFullPath(Path.Combine(root, relative));
                    if (!destination.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Đường dẫn trong gói không hợp lệ.");
                    if (IsWorkspacePath(relative)) continue;
                    if (entry.Name.Length == 0) { Directory.CreateDirectory(destination); continue; }
                    Directory.CreateDirectory(Path.GetDirectoryName(destination));
                    // Unchanged runtime files may be locked by an already running instance.
                    if (File.Exists(destination) && FileMatches(entry, destination)) continue;
                    using (var input = entry.Open())
                    using (var output = new FileStream(destination, FileMode.Create, FileAccess.Write)) input.CopyTo(output);
                }
            }
            stage = "tạo cấu hình ban đầu";
            string env = Path.Combine(root, "app", ".env");
            if (!File.Exists(env)) File.Copy(Path.Combine(root, "app", ".env.example"), env);
            stage = "tạo shortcut";
            string exe = Path.Combine(root, "desktop", "0.2.15", "ShopFlow.exe");
            if (!extractOnly) {
                try { CreateShortcut(exe); }
                catch (Exception shortcutError) { WriteLog("Shortcut: " + shortcutError); }
                if (Array.IndexOf(args, "--install-only") < 0) {
                    stage = "mở cửa sổ Windows";
                    Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = Path.GetDirectoryName(exe), UseShellExecute = true });
                }
            }
            return 0;
        } catch (Exception error) {
            WriteLog(stage + ": " + error);
            if (!extractOnly) MessageBox.Show("Không hoàn tất bước: " + stage + ".\n" + error.Message + "\n\nChi tiết: " + Path.Combine(root, "logs", "setup.log"), "ShopFlow Ops", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
    private static bool IsWorkspacePath(string relative)
    {
        return relative.Equals("app\\.env", StringComparison.OrdinalIgnoreCase)
            || relative.Equals("app\\data", StringComparison.OrdinalIgnoreCase)
            || relative.StartsWith("app\\data\\", StringComparison.OrdinalIgnoreCase)
            || relative.Equals("app\\exports", StringComparison.OrdinalIgnoreCase)
            || relative.StartsWith("app\\exports\\", StringComparison.OrdinalIgnoreCase);
    }
    private static void BackupExistingWorkspace()
    {
        string app = Path.Combine(root, "app");
        string backup = Path.Combine(root, "backups", "before-update-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmssfff") + "-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        string[] files = {
            ".env", "data\\state.json", "data\\app-config.json", "data\\secrets.json",
            "data\\google-token.enc", "data\\google-token.json", "data\\order-sheet-write-journal.json"
        };
        foreach (string file in files) {
            string source = Path.Combine(app, file);
            if (!File.Exists(source)) continue;
            string target = Path.Combine(backup, file);
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            File.Copy(source, target, false);
        }
    }
    private static bool FileMatches(ZipArchiveEntry entry, string destination)
    {
        if (new FileInfo(destination).Length != entry.Length) return false;
        using (var hash = SHA256.Create())
        using (var input = entry.Open())
        using (var existing = File.OpenRead(destination))
            return Convert.ToBase64String(hash.ComputeHash(input)) == Convert.ToBase64String(hash.ComputeHash(existing));
    }
    private static void CreateShortcut(string exe)
    {
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        string testDirectory = Environment.GetEnvironmentVariable("SHOPFLOW_SHORTCUT_DIRECTORY");
        if (!String.IsNullOrWhiteSpace(testDirectory)) desktop = testDirectory;
        if (!Directory.Exists(desktop)) return;
        // dynamic invokes the COM IDispatch interface directly; no reflection over __ComObject.
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic shortcut = shell.CreateShortcut(Path.Combine(desktop, "ShopFlow Ops.lnk"));
        shortcut.TargetPath = exe;
        shortcut.WorkingDirectory = Path.GetDirectoryName(exe);
        shortcut.Description = "ShopFlow Ops Windows";
        shortcut.Save();
    }
    private static void WriteLog(string text) { try { Directory.CreateDirectory(Path.Combine(root, "logs")); File.AppendAllText(Path.Combine(root, "logs", "setup.log"), DateTime.UtcNow.ToString("o") + " " + text + Environment.NewLine); } catch { } }
}
