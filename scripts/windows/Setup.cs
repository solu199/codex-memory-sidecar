using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using Forms = System.Windows.Forms;

// The window owns a private extraction folder. All persistent writes belong to
// the TypeScript setup flow. User input crosses this boundary as JSON on stdin.
internal sealed class Setup {
    readonly Window window;
    readonly string temp = Path.Combine(Path.GetTempPath(), "memory-setup-" + Guid.NewGuid().ToString("N"));
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    Dictionary<string,object> request, result;
    int step = 1;
    bool busy;

    static Stream Resource(string name) {
        return typeof(Setup).Assembly.GetManifestResourceStream(name);
    }
    T Find<T>(string name) where T : class { return (T)window.FindName(name); }
    Button ButtonOf(string name) { return Find<Button>(name); }
    TextBlock Label(string name) { return Find<TextBlock>(name); }
    string Field(string name) { return Find<TextBox>(name).Text.Trim().Trim('"'); }
    bool Selected(string name) { return Find<CheckBox>(name).IsChecked == true; }
    void Show(string name, bool visible) {
        Find<UIElement>(name).Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
    }

    public Setup() {
        using (var stream = Resource("view")) window = (Window)XamlReader.Load(stream);
        var pathsFromExplorer = Environment.GetCommandLineArgs();
        if (pathsFromExplorer.Length == 2 && Directory.Exists(pathsFromExplorer[1]))
            SelectFolder("Folder", pathsFromExplorer[1]);
        window.MaxHeight = Math.Max(480, SystemParameters.WorkArea.Height - 20);
        window.MaxWidth = Math.Max(570, SystemParameters.WorkArea.Width - 20);
        ButtonOf("Pick").Click += delegate { Browse("Folder", "記憶を使う Git プロジェクトを選択"); };
        ButtonOf("PickVault").Click += delegate { Browse("Vault", "専用の保管庫を選択（新規は空のフォルダ）"); };
        window.AllowDrop = true;
        window.PreviewDragOver += delegate(object sender, DragEventArgs e) {
            e.Effects = step == 1 && !busy && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
            e.Handled = true;
        };
        window.PreviewDrop += delegate(object sender, DragEventArgs e) {
            var paths = e.Data.GetData(DataFormats.FileDrop) as string[];
            if (!busy && step == 1 && paths != null && paths.Length == 1 && Directory.Exists(paths[0]))
                SelectFolder("Folder", paths[0]);
            e.Handled = true;
        };
        ButtonOf("Next").Click += async delegate { await Advance(); };
        ButtonOf("Back").Click += delegate { Page(1); };
        ButtonOf("Open").Click += delegate {
            try {
                string notes = (string)result["notes"];
                if (!Directory.Exists(notes)) throw new IOException();
                Process.Start(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe"), "\"" + notes + "\"");
            } catch { Fail("保存先を開けません。表示された場所を確認してください。"); }
        };
        ButtonOf("Copy").Click += delegate { Copy("vault"); };
        ButtonOf("Project").Click += delegate { Copy("folder"); };
        window.Closing += delegate(object sender, System.ComponentModel.CancelEventArgs e) {
            if (busy) e.Cancel = true;
        };
    }
    void Copy(string key) {
        try {
            Clipboard.SetText(((string)result[key]).Replace('/', '\\'));
            Label("Status").Text = "場所をコピーしました。";
        } catch { Fail("コピーできませんでした。保存先を選択してコピーしてください。"); }
    }
    void SelectFolder(string name, string value) {
        var field = Find<TextBox>(name);
        field.Text = value;
        field.CaretIndex = value.Length;
        field.ScrollToEnd();
        field.ScrollToHorizontalOffset(double.MaxValue);
    }
    void Browse(string name, string message) {
        using (var box = new Forms.FolderBrowserDialog()) {
            box.Description = message;
            box.ShowNewFolderButton = name == "Vault";
            if (Directory.Exists(Field(name))) box.SelectedPath = Field(name);
            if (box.ShowDialog() == Forms.DialogResult.OK) SelectFolder(name, box.SelectedPath);
        }
    }
    static string Lines(object array) { return string.Join("\n", ((IEnumerable)array).Cast<string>()); }
    void Page(int n) {
        step=n;
        Show("Selection", n==1);
        Show("Review", n==2);
        Show("Done", n==3);
        Show("Back", n==2);
        Show("Error",false);
        ButtonOf("Next").Content = n==1 ? "設定を確認する" : n==2 ? ((bool)result["changed"] ? "この内容で設定する" : "設定済みの内容を確認") : "閉じる";
        Label("Step").Text = n==1 ? "1 / 3　選択" : n==2 ? "2 / 3　確認" : "3 / 3　完了";
        Label("Heading").Text = n==1 ? "記憶を使うプロジェクトを選択" : n==2 ? "変更内容を確認" : "プロジェクトの登録を確認しました";
        Label("Intro").Text = n==1 ? "ノートはプロジェクトごとに分かれます。同じ案件を複数の AI で使えます。" :
          n==2 ? "登録する内容と保存先を確認してください。戻って選び直せます。" : "選んだ製品を再起動し、登録したフォルダで新しいチャットを始めてください。";
        Label("Status").Text = n==1 ? "確認画面では、まだ設定を変更しません。" : n==2 ? "製品側の信頼や自動承認は変更しません。" : "この画面は閉じて構いません。";
        Label("Hint").Text = n==1 ? "既存の製品登録は残したまま、選んだ製品をこの案件に追加します。" :
          n==2 ? "読み書きの権限は、同じ製品を許可しているほかの案件にも適用されます。" :
          "実際の想起は、Notes に書いた内容について新しいチャットで質問して確認できます。";
        Find<ScrollViewer>("Scroller").ScrollToTop();
    }
    void Review() {
        Label("Summary").Text = result["name"] + "　·　" + result["allowed"] + "\n" + Lines(result["products"]);
        var files = Lines(result["files"]);
        Find<TextBox>("Files").Text = (
            "プロジェクト\n" + result["folder"] + "\n\n保管庫" + ((bool)result["current"] ? "（既存）" : "（新規）") + "\n" + result["vault"] +
            "\n\nノート\n" + result["notes"] + "\n\n設定・履歴\n" + result["home"] +
            "\n\n本体" + ((bool)result["fresh"] ? "（新規）" : "（既存）") + "\n" + result["program"] +
            "\n\n製品と Obsidian の変更ファイル\n" + (files.Length==0 ? "変更なし" : files)).Replace('/', '\\');
        Find<TextBox>("Files").ScrollToHome();
        Page(2);
    }
    void Done() {
        var help = new List<string>();
        if (Selected("Codex")) help.Add("Codex　Hook 一覧で SessionStart・UserPromptSubmit・PreCompact の実行先を確認し、この 3 件だけを信頼してください。\n" + result["hook"].ToString().Replace('/', '\\'));
        if (Selected("Claude")) help.Add("Claude Code　プロジェクトで claude を起動し、memory-sidecar の MCP ツールを確認してください。");
        if (Selected("Ag")) help.Add("Antigravity　対象のプロジェクトだけを開いて agy を起動してください。");
        help.Add("Obsidian　「保管庫の場所をコピー」で取得したフォルダを保管庫として開き、下の Notes にメモを保存します。普段のエディタでも使えます。");
        Label("Guide").Text=string.Join("\n\n",help);
        Find<TextBox>("Notes").Text=(string)result["notes"];
        Page(3);
    }
    void Fail(string message) {
        Label("Error").Text=message;
        Show("Error",true);
        Find<ScrollViewer>("Scroller").UpdateLayout();
        Find<ScrollViewer>("Scroller").ScrollToEnd();
    }

    void Extract(string name) {
        using (var from = Resource(name))
        using (var to = File.Create(Path.Combine(temp,name))) from.CopyTo(to);
    }
    string Run(string file, string args, string input) {
        var info = new ProcessStartInfo(file,args) {
            WorkingDirectory=temp, UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true,
            StandardOutputEncoding=Encoding.UTF8
        };
        foreach (var key in new[]{"NODE_OPTIONS","NODE_PATH","NODE_COMPILE_CACHE","NODE_V8_COVERAGE","TAR_OPTIONS"})
            info.EnvironmentVariables.Remove(key);
        using (var child=Process.Start(info)) {
            var output=child.StandardOutput.ReadToEndAsync();
            var errors=child.StandardError.ReadToEndAsync();
            if (input!=null) {
                byte[] data=Encoding.UTF8.GetBytes(input);
                child.StandardInput.BaseStream.Write(data,0,data.Length);
            }
            child.StandardInput.Close();
            child.WaitForExit();
            Task.WaitAll(output,errors);
            if(child.ExitCode!=0 && string.IsNullOrWhiteSpace(output.Result)) throw new IOException();
            return output.Result;
        }
    }
    bool staged;
    Dictionary<string,object> Execute() {
        if (!staged) {
            Directory.CreateDirectory(temp);
            Extract("package.tgz");
            Extract("NODE-LICENSE");
            using(var packed=new GZipStream(Resource("node.gz"),CompressionMode.Decompress))
            using(var exe=File.Create(Path.Combine(temp,"node.exe"))) packed.CopyTo(exe);
            Run(Path.Combine(Environment.SystemDirectory,"tar.exe"),"-xzf package.tgz",null);
            using(var from=Resource("setup.mjs"))
            using(var to=File.Create(Path.Combine(temp,"package","setup.mjs"))) from.CopyTo(to);
            staged=true;
        }
        return json.Deserialize<Dictionary<string,object>>(Run(Path.Combine(temp,"node.exe"),"package/setup.mjs",json.Serialize(request)));
    }
    public async Task Advance() {
        if (busy) return;
        if (step==3) { window.Close(); return; }
        if (step==1) {
            var clients = new List<string>();
            if(Selected("Codex")) clients.Add("codex");
            if(Selected("Claude")) clients.Add("claude-code");
            if(Selected("Ag")) clients.Add("antigravity");
            if(clients.Count==0) { Fail("使う AI を 1 つ以上選んでください。"); return; }
            if(Field("Folder").Length==0) { Fail("Git プロジェクトのフォルダを選んでください。"); return; }
            request = new Dictionary<string,object> {
                {"clients",clients},{"folder",Field("Folder")},{"name",Field("Alias")},{"vault",Field("Vault")},
                {"write",Selected("Write")},{"obsidian",Selected("Obsidian")}
            };
        } else request["confirm"]=result["stamp"];
        busy=true;
        Show("Error",false);
        Find<StackPanel>("Selection").IsEnabled=ButtonOf("Next").IsEnabled=ButtonOf("Back").IsEnabled=false;
        Label("Status").Text=step==1 ? "設定とプロジェクトを確認しています…" : "本体と設定を準備しています…";
        Show("Progress",true);
        try {
            var answer=await Task.Run(()=>Execute());
            if((string)answer["status"]=="error") {
                Page(1);
                Fail((string)answer["message"]);
                return;
            }
            result=answer;
            if (step==1) Review(); else Done();
        } catch {
            Page(1);
            Fail("準備を完了できません。Windows の tar.exe、一時フォルダ、空き容量、Git の導入状況を確認してください。");
        } finally {
            busy=false;
            Show("Progress",false);
            Find<StackPanel>("Selection").IsEnabled=ButtonOf("Next").IsEnabled=ButtonOf("Back").IsEnabled=true;
        }
    }
    public Window View { get { return window; } }
    public void Clean() {
        try { if (Directory.Exists(temp)) Directory.Delete(temp,true); } catch (IOException) {} catch (UnauthorizedAccessException) {}
    }
    [STAThread] public static void Main() {
        Setup app=null;
        try { app=new Setup(); app.View.ShowDialog(); }
        catch { MessageBox.Show("セットアップ画面を開けません。Windows x64 と .NET Framework 4.8 を確認してください。","Memory Sidecar"); }
        finally { if(app!=null)app.Clean(); }
    }
}
