// SYNTHETIC test target for the DPI QA collector. It is NOT ARCONTE and shows
// nothing of it. It opens one small window that never takes the focus and
// has no taskbar button, writes its process id and window handle to a file,
// and closes by itself after the given number of seconds.
//
// Arguments: <handle file> <seconds> <unaware|per-monitor>
// "per-monitor" changes the DPI awareness of THIS process only, before its
// window exists, so that the collector can be tried against both kinds.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace ArconteDpiQaFixture
{
    internal class FixtureForm : Form
    {
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams p = base.CreateParams;
                p.ExStyle |= 0x08000000 | 0x00000080; // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
                return p;
            }
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length != 3) return 2;
            int seconds;
            if (!int.TryParse(args[1], out seconds) || seconds < 1 || seconds > 120) return 2;
            if (args[2] == "per-monitor") { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) return 4; }
            else if (args[2] != "unaware") return 2;

            var form = new FixtureForm();
            form.Text = "DPI-QA SYNTHETIC FIXTURE (not ARCONTE)";
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(48, 48);
            form.Size = new Size(380, 160);
            form.ShowInTaskbar = false;
            form.MinimizeBox = false; form.MaximizeBox = false;
            var label = new Label();
            label.Text = "Synthetic window for collector tests. Closes by itself.";
            label.Dock = DockStyle.Fill;
            form.Controls.Add(label);

            string handleFile = args[0];
            form.Shown += delegate
            {
                using (var stream = new FileStream(handleFile, FileMode.CreateNew, FileAccess.Write))
                using (var writer = new StreamWriter(stream))
                {
                    writer.Write(Process.GetCurrentProcess().Id + " " + form.Handle.ToInt64());
                }
            };
            var timer = new Timer();
            timer.Interval = seconds * 1000;
            timer.Tick += delegate { timer.Stop(); form.Close(); };
            timer.Start();
            Application.Run(form);
            return 0;
        }
    }
}
