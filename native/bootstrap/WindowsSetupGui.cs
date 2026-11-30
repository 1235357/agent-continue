using System;
using System.Drawing;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Diagnostics;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new SetupForm());
    }
}

internal sealed class SetupForm : Form
{
    private const string ReleaseTag = "__RELEASE_TAG__";
    private const string SetupArchive = "__SETUP_ARCHIVE__";
    private const string InstallScript = "__INSTALL_SCRIPT__";
    private const string ChecksumList = "__CHECKSUM_LIST__";
    private const string SetupSha256 = "__SETUP_SHA256__";
    private const string InstallerSha256 = "__INSTALLER_SHA256__";
    private const string SumsSha256 = "__SUMS_SHA256__";
    private static readonly string[] PayloadNames = { "agent-continue-setup.zip", "install.ps1", "SHA256SUMS.txt" };

    private readonly TextBox extensionId = new TextBox();
    private readonly CheckBox consent = new CheckBox();
    private readonly Button install = new Button();
    private readonly Label status = new Label();

    internal SetupForm()
    {
        Text = "Agent Continue Setup " + ReleaseTag;
        ClientSize = new Size(650, 390);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = true;
        StartPosition = FormStartPosition.CenterScreen;

        var heading = new Label
        {
            AutoSize = true,
            Location = new Point(18, 18),
            Text = "Install Agent Continue for the current Windows user"
        };
        heading.Font = new Font(heading.Font.FontFamily, heading.Font.Size + 3, FontStyle.Bold);

        var explanation = new Label
        {
            AutoSize = false,
            Location = new Point(18, 58),
            Size = new Size(610, 82),
            Text = "This setup does not request Windows elevation. After you click Install, the verified local installer may download runtime dependencies. ChatGPT and Dot authorization remain separate, and a successful setup is not a connected-device receipt."
        };

        var idLabel = new Label { AutoSize = true, Location = new Point(18, 154), Text = "Chrome extension ID" };
        extensionId.Location = new Point(18, 176);
        extensionId.Width = 330;
        extensionId.MaxLength = 32;

        var idHelp = new Label
        {
            AutoSize = false,
            Location = new Point(18, 206),
            Size = new Size(610, 44),
            Text = "Copy the 32-character ID from Agent Continue's Setup page. It is used only to bind this installation to that extension."
        };

        consent.AutoSize = true;
        consent.Location = new Point(18, 254);
        consent.Text = "I want to install the current-user runtime and request one connection prompt.";

        install.Location = new Point(18, 292);
        install.Size = new Size(220, 34);
        install.Text = "Install for current user";
        install.Click += Install_Click;

        var cancel = new Button { Location = new Point(252, 292), Size = new Size(100, 34), Text = "Cancel" };
        cancel.Click += (sender, args) => Close();

        status.AutoSize = false;
        status.Location = new Point(18, 342);
        status.Size = new Size(610, 34);

        Controls.Add(heading);
        Controls.Add(explanation);
        Controls.Add(idLabel);
        Controls.Add(extensionId);
        Controls.Add(idHelp);
        Controls.Add(consent);
        Controls.Add(install);
        Controls.Add(cancel);
        Controls.Add(status);
        AcceptButton = install;
    }

    private void Install_Click(object sender, EventArgs args)
    {
        var id = extensionId.Text.Trim();
        if (!consent.Checked)
        {
            status.Text = "Confirm the installation statement before continuing.";
            return;
        }
        if (!Regex.IsMatch(id, "^[a-p]{32}$"))
        {
            status.Text = "Enter the exact 32-character extension ID from the Setup page.";
            return;
        }

        install.Enabled = false;
        extensionId.Enabled = false;
        consent.Enabled = false;
        status.Text = "Preparing verified local setup files.";
        string directory = null;
        try
        {
            directory = Path.Combine(Path.GetTempPath(), "agent-continue-gui-" + Guid.NewGuid().ToString("N"));
            CreatePrivateDirectory(directory);
            WriteVerified(directory, PayloadNames[0], SetupArchive, SetupSha256);
            WriteVerified(directory, PayloadNames[1], InstallScript, InstallerSha256);
            WriteVerified(directory, PayloadNames[2], ChecksumList, SumsSha256);

            var engine = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),
                "WindowsPowerShell", "v1.0", "powershell.exe");
            var script = Path.Combine(directory, "install.ps1");
            var start = new ProcessStartInfo(engine);
            start.Arguments = "-NoLogo -NoProfile -File \"" + script + "\" -InstallLocal -BrowserManaged " +
                "-Consent accept-install -PromptForConnection -ExtensionId " + id + " -ExpectedSumsSha256 " + SumsSha256;
            start.WorkingDirectory = directory;
            start.UseShellExecute = false;
            status.Text = "Running the local installer. Keep the Windows confirmation and terminal visible.";
            using (var process = Process.Start(start))
            {
                process.WaitForExit();
                status.Text = "Installer exited with code " + process.ExitCode +
                    ". The device is not connected until you verify Devices and authorize ChatGPT / Dot separately.";
            }
        }
        catch (Exception error)
        {
            status.Text = "Setup could not start (" + error.GetType().Name + "). No installation or connection is claimed.";
        }
        finally
        {
            Cleanup(directory);
            install.Enabled = true;
            extensionId.Enabled = true;
            consent.Enabled = true;
        }
    }

    private static void CreatePrivateDirectory(string directory)
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);
        var user = WindowsIdentity.GetCurrent().User;
        security.SetOwner(user);
        security.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None,
            AccessControlType.Allow));
        Directory.CreateDirectory(directory, security);
        var actual = new DirectoryInfo(directory).GetAccessControl();
        if (!actual.AreAccessRulesProtected ||
            actual.GetOwner(typeof(SecurityIdentifier)).Value != user.Value)
        {
            throw new InvalidOperationException("private_directory");
        }
    }

    private static void WriteVerified(string directory, string name, string encoded, string expected)
    {
        var bytes = Convert.FromBase64String(encoded);
        var file = Path.Combine(directory, name);
        using (var stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush(true);
        }
        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.None))
        using (var hash = SHA256.Create())
        {
            var actual = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            if (actual != expected) throw new InvalidOperationException("payload_digest");
        }
    }

    private static void Cleanup(string directory)
    {
        if (string.IsNullOrEmpty(directory)) return;
        try
        {
            foreach (var name in PayloadNames) File.Delete(Path.Combine(directory, name));
            Directory.Delete(directory, false);
        }
        catch
        {
        }
    }
}
