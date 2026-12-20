using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Reflection;
[assembly: AssemblyTitle("本机修复助手")]
[assembly: AssemblyVersion("1.3.1.0")]
class Window : Form {
    readonly Label heading=new Label(), state=new Label(), info=new Label(),tag=new Label();
    readonly Button button=new Button();
    readonly ProgressBar bar=new ProgressBar();
    readonly Panel band=new Panel();
    string result;
    bool busy;
    readonly Color green=Color.FromArgb(0,104,83);
    [STAThread] static int Main(string[] args) {
        bool batch=args.Length==2 && args[0]=="--build";
        if(batch){
            try {
                LocalBuild.Run(args[1],delegate(int i,string msg){});
                return 0;
            }catch(InvalidDataException){return 2;}
            catch(IOException){return 3;}
            catch(System.Security.Cryptography.CryptographicException){return 4;}
            catch(Exception){return 5;}
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new Window(args));return 0;
    }
    public Window(string[] args){
        Text="本机修复助手  ·  fix131";
        Font=new Font("Microsoft YaHei UI",10f);
        AutoScaleMode=AutoScaleMode.Dpi;AutoScaleDimensions=new SizeF(96,96);
        BackColor=Color.FromArgb(247,249,248);
        ForeColor=Color.FromArgb(24,40,38);
        ClientSize=new Size(570,350);
        FormBorderStyle=FormBorderStyle.FixedSingle; MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        band.BackColor=green;band.SetBounds(0,0,570,7);
        tag.SetBounds(28,26,516,24);tag.ForeColor=green;tag.Text="FIX131    /    本地单机";
        heading.SetBounds(26,57,520,46);heading.Font=new Font(Font.FontFamily,17,FontStyle.Bold);
        heading.Text="将原版 APK 拖到这个窗口";
        info.SetBounds(29,112,514,64);
        info.Text="只读原包，在电脑上生成单独的安装包。无需上传文件。"+Environment.NewLine+"支持指定的安卓原版，暂不支持 4.4 版。";
        bar.SetBounds(30,182,508,9);
        state.SetBounds(29,207,508,57);state.ForeColor=Color.FromArgb(62,76,80);
        state.Text="也可以将文件直接拖到修复助手图标上。";
        button.SetBounds(30,271,508,50);button.BackColor=green;button.ForeColor=Color.White;
        button.FlatStyle=FlatStyle.Flat;button.FlatAppearance.BorderSize=0;button.Text="选择原版 APK";
        button.Click+=delegate{
            if(result!=null){
                try {
                    string shell=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe");
                    Process.Start(new ProcessStartInfo(shell,"/select,\""+result+"\""){UseShellExecute=false});
                } catch(Exception){ MessageBox.Show(this,result,"安装包所在位置"); }
                return;
            }
            using(var dialog=new OpenFileDialog{Title="选择自备的原版 APK",Filter="安卓安装包|*.apk",CheckFileExists=true}){
                if(dialog.ShowDialog()==DialogResult.OK) Begin(new string[]{dialog.FileName});
            }
        };
        Controls.AddRange(new Control[]{band,tag,heading,info,bar,state,button});
        AllowDrop=true;
        DragEnter+=delegate(object sender,DragEventArgs e){if(!busy && e.Data.GetDataPresent(DataFormats.FileDrop))e.Effect=DragDropEffects.Copy;};
        DragDrop+=delegate(object sender,DragEventArgs e){Begin(e.Data.GetData(DataFormats.FileDrop) as string[]);};
        Shown+=delegate{if(args.Length>0)Begin(args);};
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(busy && e.CloseReason==CloseReason.UserClosing)e.Cancel=true;};
    }
    async void Begin(string[] files){
        if(busy)return;
        if(files==null || files.Length!=1){state.Text="请一次只选择一个 APK。";return;}
        result=null;button.Enabled=false;busy=true;button.Text="正在生成，请稍候…";
        heading.Text="正在生成本机安装包";info.Text="原文件保持不变。完成前请勿关闭窗口。";
        try {
            result=await Task.Run(()=>LocalBuild.Run(files[0],(n,s)=>Invoke((Action)delegate{bar.Value=n;state.Text=s;})));
            heading.Text="安装包已生成";
            info.Text="已验证文件内容与本机签名。请使用空白模拟器，勿覆盖原应用。"+Environment.NewLine+"进入游戏仍需配套电脑端服务。";
            state.Text=Path.GetFileName(result)+Environment.NewLine+"请勿上传安装包或分享本机密钥。";
            button.Text="打开输出目录并选中文件";
        } catch(Exception e) {
            bar.Value=0;heading.Text="未生成安装包";info.Text="原文件保持不变。请检查版本、磁盘空间和本地目录权限。";
            state.Text=e is InvalidDataException || e.Message.StartsWith("输出盘空间不足") ?e.Message:"请检查本机签名和写入权限。错误 "+e.GetType().Name+" ("+e.HResult.ToString("X")+")";
            button.Text="重新选择文件";
        } finally{busy=false;button.Enabled=true;}
    }
}
