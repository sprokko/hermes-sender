using System.Diagnostics;
using System.Net.Http;
using System.Text.Json;

namespace HermesSenderReview;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        using var mutex = new Mutex(true, @"Local\hermes-sender-review-1.4.2", out var first);
        if (!first) { MessageBox.Show("La prova isolata è già aperta. Usa la sua finestra.", "hermes sender — prova"); return; }
        ApplicationConfiguration.Initialize();
        Application.Run(new ReviewWindow());
    }
}

internal sealed class ReviewWindow : Form
{
    private const string Url = "http://127.0.0.1:4782/";
    private readonly Label status = new() { AutoSize = true, Text = "Avvio dell’ambiente simulato…" };
    private readonly Button open = new() { Text = "Apri interfaccia di prova", AutoSize = true, Enabled = false };
    private readonly TextBox log = new() { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Both, Dock = DockStyle.Fill };
    private readonly string session = Guid.NewGuid().ToString("N");
    private readonly string logPath;
    private readonly object logLock = new();
    private Process? server;

    public ReviewWindow()
    {
        Text = "hermes sender 1.4.2 — PROVA ISOLATA";
        Width = 900; Height = 560; StartPosition = FormStartPosition.CenterScreen;
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "hermes-sender-review-1.4.2", "logs");
        Directory.CreateDirectory(folder);
        logPath = Path.Combine(folder, $"review-{DateTime.Now:yyyyMMdd-HHmmss}-{session}.log");
        var top = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, Padding = new Padding(12) };
        top.Controls.Add(new Label { AutoSize = true, Text = "Solo dati simulati · nessuna email reale · archivio stabile separato" });
        top.Controls.Add(status); top.Controls.Add(open);
        var logs = new Button { Text = "Apri cartella dei log", AutoSize = true };
        logs.Click += (_, _) => Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true });
        top.Controls.Add(logs);
        Controls.Add(log); Controls.Add(top);
        open.Click += (_, _) => OpenBrowser();
        Shown += async (_, _) => await StartAsync();
        FormClosing += (_, _) => StopOwnServer();
    }

    private void Append(string? line)
    {
        if (line is null) return;
        lock (logLock) File.AppendAllText(logPath, line + Environment.NewLine);
        if (IsHandleCreated && !IsDisposed)
            try { BeginInvoke(() => { if (!log.IsDisposed) log.AppendText(line + Environment.NewLine); }); } catch (InvalidOperationException) { }
    }

    private async Task StartAsync()
    {
        try
        {
            var root = AppContext.BaseDirectory;
            var info = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"))
            {
                WorkingDirectory = Path.Combine(root, "app"), UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true,
            };
            info.ArgumentList.Add(Path.Combine(root, "app", "demo-server.mjs"));
            info.Environment.Remove("NODE_OPTIONS");
            info.Environment.Remove("NODE_PATH");
            info.Environment["HERMES_REVIEW_SESSION_ID"] = session;
            server = new Process { StartInfo = info, EnableRaisingEvents = true };
            server.OutputDataReceived += (_, e) => Append(e.Data);
            server.ErrorDataReceived += (_, e) => Append(e.Data);
            server.Start(); server.BeginOutputReadLine(); server.BeginErrorReadLine();
            using var http = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(1) };
            for (var attempt = 0; attempt < 150 && !IsDisposed; attempt++)
            {
                if (server.HasExited) throw new Exception("Il processo di prova si è arrestato. Leggi il log qui sotto.");
                try
                {
                    using var response = await http.GetAsync(Url + "__preview/build");
                    using var data = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                    if (response.IsSuccessStatusCode && data.RootElement.GetProperty("sessionId").GetString() == session)
                    {
                        status.Text = "Prova pronta su 127.0.0.1:4782 · commit 8507c0a";
                        open.Enabled = true; OpenBrowser(); return;
                    }
                }
                catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException or KeyNotFoundException) { }
                await Task.Delay(300);
            }
            if (!IsDisposed) throw new Exception("Avvio non completato: controlla il log e la porta 4782. Nessun processo esistente è stato arrestato.");
        }
        catch (Exception e) { Append(e.ToString()); if (!IsDisposed) status.Text = "Avvio non riuscito. Consulta il log; la versione stabile non è stata modificata."; }
    }

    private static void OpenBrowser() => Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });

    private void StopOwnServer()
    {
        if (server is null) return;
        try
        {
            if (!server.HasExited)
            {
                server.StandardInput.WriteLine("shutdown"); server.StandardInput.Flush();
                if (!server.WaitForExit(10_000)) server.Kill(entireProcessTree: true);
            }
        }
        catch (InvalidOperationException) { }
        finally { server.Dispose(); }
    }
}
