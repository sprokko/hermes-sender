using System.Diagnostics;
using System.Drawing;
using System.Text.Json;
using Microsoft.Win32;

namespace HermesSender;

internal static class Program
{
    private static readonly Uri LocalUrl = new("http://127.0.0.1:4780/");
    private static readonly HttpClient Http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(5) };

    [STAThread]
    private static void Main()
    {
        using var mutex = new Mutex(true, "Local\\hermes-sender-tray", out var firstInstance);
        if (!firstInstance)
        {
            // The first tray instance opens the browser after the service is ready.
            if (IsReadyAsync().GetAwaiter().GetResult()) OpenBrowser();
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new TrayContext());
    }

    private static void OpenBrowser()
    {
        var candidates = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google", "Chrome", "Application", "chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Google", "Chrome", "Application", "chrome.exe"),
        };
        var chrome = candidates.FirstOrDefault(File.Exists);
        Process.Start(new ProcessStartInfo(chrome ?? LocalUrl.ToString(), chrome is null ? "" : LocalUrl.ToString())
        {
            UseShellExecute = true,
        });
    }

    private static async Task<bool> IsReadyAsync()
    {
        try
        {
            using var response = await Http.GetAsync(new Uri(LocalUrl, "api/health"));
            if (!response.IsSuccessStatusCode) return false;
            using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync());
            return body.RootElement.TryGetProperty("ok", out var ok) && ok.GetBoolean()
                && body.RootElement.TryGetProperty("product", out var product)
                && product.GetString() == "hermes-sender";
        }
        catch (HttpRequestException) { return false; }
        catch (TaskCanceledException) { return false; }
        catch (JsonException) { return false; }
        catch (InvalidOperationException) { return false; }
    }

    private sealed class TrayContext : ApplicationContext
    {
        private readonly NotifyIcon icon;
        private readonly ToolStripMenuItem statusItem = new("Stato del servizio: avvio");
        private readonly ToolStripMenuItem pauseItem = new("Metti in pausa gli invii");
        private readonly ToolStripMenuItem autostartItem = new("Avvia con Windows");
        private readonly System.Windows.Forms.Timer statusTimer = new() { Interval = 10_000 };
        private Process? launcher;
        private readonly SemaphoreSlim lifecycle = new(1, 1);
        private bool closing;

        public TrayContext()
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("Apri hermes sender", null, (_, _) => OpenBrowser());
            statusItem.Enabled = false;
            menu.Items.Add(statusItem);
            pauseItem.Click += async (_, _) => await PauseAllAsync();
            menu.Items.Add(pauseItem);
            menu.Items.Add("Controlla aggiornamenti", null, async (_, _) => await PostAsync("api/version/check"));
            autostartItem.Checked = IsAutostartEnabled();
            autostartItem.Click += (_, _) => ToggleAutostart();
            menu.Items.Add(autostartItem);
            menu.Items.Add("Riavvia hermes sender", null, async (_, _) => await RestartAsync());
            menu.Items.Add("Esci", null, async (_, _) => await ExitAsync());

            var iconPath = Path.Combine(AppContext.BaseDirectory, "assets", "hermes-sender.ico");
            icon = new NotifyIcon
            {
                Icon = File.Exists(iconPath) ? new Icon(iconPath) : SystemIcons.Application,
                Text = "hermes sender",
                ContextMenuStrip = menu,
                Visible = true,
            };
            icon.DoubleClick += (_, _) => OpenBrowser();
            statusTimer.Tick += async (_, _) => await RefreshStatusAsync();
            statusTimer.Start();
            _ = StartAsync();
        }

        private async Task StartAsync()
        {
            await lifecycle.WaitAsync();
            try { await StartCoreAsync(); }
            catch (Exception e) { ShowError("Avvio non riuscito: " + e.Message); }
            finally { lifecycle.Release(); }
        }

        private async Task StartCoreAsync()
        {
            if (!await IsReadyAsync() && launcher?.HasExited != false)
            {
                var executable = Path.Combine(AppContext.BaseDirectory, "runtime", "node.exe");
                var script = Path.Combine(AppContext.BaseDirectory, "launcher.mjs");
                if (!File.Exists(executable) || !File.Exists(script))
                {
                    ShowError("Installazione incompleta: manca il servizio locale.");
                    return;
                }

                var start = new ProcessStartInfo(executable)
                {
                    ArgumentList = { script },
                    WorkingDirectory = AppContext.BaseDirectory,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                };
                // Installed startup must not inherit development/mock flags or a different API port.
                start.Environment["PORT"] = "4780";
                start.Environment["HERMES_SENDER_HOME"] = AppContext.BaseDirectory;
                foreach (var name in new[] { "MOCK", "HERMES_SENDER_DEV", "NODE_OPTIONS", "NODE_PATH" }) start.Environment.Remove(name);
                var logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "hermes-sender", "logs");
                Directory.CreateDirectory(logDir);
                var logFile = Path.Combine(logDir, $"launcher-{DateTime.Now:yyyyMMdd-HHmmss}-{Guid.NewGuid():N}.log");
                start.RedirectStandardOutput = true; start.RedirectStandardError = true;
                launcher = new Process { StartInfo = start };
                var logLock = new object();
                void Log(string? line) { if (line is not null) { lock (logLock) File.AppendAllText(logFile, line + Environment.NewLine); } }
                launcher.OutputDataReceived += (_, e) => Log(e.Data);
                launcher.ErrorDataReceived += (_, e) => Log(e.Data);
                launcher.Start(); launcher.BeginOutputReadLine(); launcher.BeginErrorReadLine();
            }

            for (var attempt = 0; attempt < 90 && !closing; attempt++)
            {
                if (await IsReadyAsync())
                {
                    statusItem.Text = "Stato del servizio: attivo";
                    OpenBrowser();
                    return;
                }
                if (launcher?.HasExited == true) break;
                await Task.Delay(1_000);
            }
            if (!closing) ShowError("Il servizio locale non si è avviato.");
        }

        private async Task RefreshStatusAsync()
        {
            statusItem.Text = await IsReadyAsync() ? "Stato del servizio: attivo" : "Stato del servizio: non disponibile";
            try
            {
                using var response = await Http.GetAsync(new Uri(LocalUrl, "api/health"));
                if (!response.IsSuccessStatusCode) return;
                using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync());
                if (body.RootElement.TryGetProperty("version", out var version))
                {
                    var label = $"hermes sender {version.GetString()}";
                    icon.Text = label.Length > 63 ? "hermes sender" : label;
                }
            }
            catch (HttpRequestException) { }
            catch (TaskCanceledException) { }
            catch (JsonException) { }
        }

        private static async Task<bool> PostAsync(string route)
        {
            try
            {
                using var response = await Http.PostAsync(new Uri(LocalUrl, route), null);
                return response.IsSuccessStatusCode;
            }
            catch (HttpRequestException) { return false; }
            catch (TaskCanceledException) { return false; }
        }

        private async Task PauseAllAsync()
        {
            try
            {
                using var response = await Http.GetAsync(new Uri(LocalUrl, "api/spaces"));
                response.EnsureSuccessStatusCode();
                using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync());
                foreach (var space in body.RootElement.GetProperty("spaces").EnumerateArray())
                {
                    if (!space.GetProperty("configured").GetBoolean() || space.GetProperty("paused").GetBoolean()) continue;
                    var key = Uri.EscapeDataString(space.GetProperty("key").GetString()!);
                    if (!await PostAsync($"api/spaces/{key}/pause")) throw new InvalidOperationException("Pausa non riuscita.");
                }
                icon.ShowBalloonTip(3_000, "hermes sender", "Invii messi in pausa.", ToolTipIcon.Info);
            }
            catch (Exception ex) { ShowError(ex.Message); }
        }

        private static bool IsAutostartEnabled()
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            return key?.GetValue("hermes sender") is string;
        }

        private void ToggleAutostart()
        {
            using var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
            if (autostartItem.Checked) key?.DeleteValue("hermes sender", false);
            else key?.SetValue("hermes sender", $"\"{Application.ExecutablePath}\"");
            autostartItem.Checked = !autostartItem.Checked;
        }

        private async Task<bool> StopAsync()
        {
            if (!await IsReadyAsync()) return launcher?.HasExited != false;
            if (!await PostAsync("api/version/quit")) return false;
            for (var attempt = 0; attempt < 130; attempt++)
            {
                // The old launcher must finish too: a new one must not race its update/cleanup work.
                if (!await IsReadyAsync() && launcher?.HasExited != false) return true;
                await Task.Delay(1_000);
            }
            return false;
        }

        private async Task RestartAsync()
        {
            await lifecycle.WaitAsync();
            try
            {
                if (!await StopAsync()) { ShowError("Arresto sicuro non riuscito; servizio lasciato attivo."); return; }
                launcher?.Dispose(); launcher = null;
                await StartCoreAsync();
            }
            catch (Exception e) { ShowError("Riavvio non riuscito: " + e.Message); }
            finally { lifecycle.Release(); }
        }

        private async Task ExitAsync()
        {
            await lifecycle.WaitAsync();
            try
            {
            closing = true;
            if (!await StopAsync())
            {
                closing = false;
                ShowError("Arresto sicuro non riuscito; servizio lasciato attivo.");
                return;
            }
            statusTimer.Stop();
            icon.Visible = false;
            icon.Dispose();
            launcher?.Dispose();
            ExitThread();
            }
            finally { lifecycle.Release(); }
        }

        private void ShowError(string message) => icon.ShowBalloonTip(8_000, "hermes sender", message, ToolTipIcon.Error);
    }
}
