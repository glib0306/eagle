// Setup.exe of the Eagle IIMS IDE installation image (compiled by scripts/iso.js with the .NET Framework's csc):
// starts "Eagle IIMS IDE\EagleIDE.exe --install" from the image, which installs the IDE (lib/setup.js). Its
// arguments are passed on (e.g. Setup.exe --silent --target="D:\Eagle").
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("Eagle IIMS IDE Setup")]
[assembly: AssemblyProduct("Eagle IIMS IDE")]
[assembly: AssemblyCompany("Eagle IIMS")]
[assembly: AssemblyCopyright("Eagle IIMS 2.0")]
[assembly: AssemblyVersion("2.0.0.0")]
[assembly: AssemblyFileVersion("2.0.0.0")]

static class Setup
{
    static string Quote(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        return "\"" + a.Replace("\"", "\\\"") + "\"";
    }

    [STAThread]
    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string exe = Path.Combine(Path.Combine(dir, "Eagle IIMS IDE"), "EagleIDE.exe");
        if (!File.Exists(exe))
        {
            MessageBox.Show("The installation files are missing:\n" + exe, "Eagle IIMS IDE Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        StringBuilder line = new StringBuilder("--install");
        foreach (string a in args) line.Append(' ').Append(Quote(a));
        ProcessStartInfo psi = new ProcessStartInfo(exe, line.ToString());
        psi.WorkingDirectory = Path.GetDirectoryName(exe);
        psi.UseShellExecute = false;
        try
        {
            Process p = Process.Start(psi);
            bool silent = Array.IndexOf(args, "--silent") >= 0;
            if (silent) { p.WaitForExit(); return p.ExitCode; }
            return 0;
        }
        catch (Exception e)
        {
            MessageBox.Show("Setup could not start:\n" + e.Message, "Eagle IIMS IDE Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
