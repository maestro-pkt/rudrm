// PowerPoint's object model has no way to insert a picture from memory: Shapes.AddPicture
// wants a file. This is the one place a clip's picture touches the disk (design decision 1,
// site/history/rich-clip-design.md). The file holds the watermarked PNG, lives in a folder only
// the signed-in user can open, and is overwritten and deleted as soon as PowerPoint has taken
// it - and anything left by a crash is swept at the next start.
using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Rudrm.Office
{
    /// <summary>
    /// The one place a clip's picture touches the disk: PowerPoint's object
    /// model can only insert a picture from a file (<c>Shapes.AddPicture</c>).
    /// </summary>
    /// <remarks>
    /// Threat model T-29 (user-accepted, disclosed in the MSI page): the
    /// watermarked PNG sits for an instant in an owner-only folder under
    /// <c>%LOCALAPPDATA%\RUDRM\tmp</c>, is overwritten with zeros and deleted as
    /// soon as PowerPoint has taken it, and any crash leftover is swept at the
    /// next add-in start. Word never needs this (FlatOpc embeds from memory).
    /// </remarks>
    public static class PictureTempFile
    {
        /// <summary>The per-user folder picture temp files live in.</summary>
        public static string Folder
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RUDRM", "tmp"); }
        }

        /// <summary>Write the PNG to a private file, run <paramref name="use"/> on its path,
        /// then overwrite and delete the file, whatever happens.</summary>
        /// <param name="png">The watermarked picture bytes.</param>
        /// <param name="use">Runs with the temp file's path (typically one AddPicture call).</param>
        /// <returns>Whatever <paramref name="use"/> returns.</returns>
        public static T Use<T>(byte[] png, Func<string, T> use)
        {
            var dir = EnsureFolder();
            var path = Path.Combine(dir, Guid.NewGuid().ToString("N") + ".png");
            try
            {
                File.WriteAllBytes(path, png);
                return use(path);
            }
            finally { Erase(path); }
        }

        /// <summary>Remove leftovers of an earlier crash. Called when the add-in starts.</summary>
        public static void Sweep()
        {
            try
            {
                if (!Directory.Exists(Folder)) return;
                foreach (var f in Directory.GetFiles(Folder)) Erase(f);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private static void Erase(string path)
        {
            try
            {
                if (!File.Exists(path)) return;
                var length = new FileInfo(path).Length;
                using (var fs = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.None))
                {
                    fs.Write(new byte[length], 0, (int)length);
                    fs.Flush(true);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            try { File.Delete(path); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        /// <summary>The folder, with an ACL that gives only the current user access (no inheritance).</summary>
        private static string EnsureFolder()
        {
            var dir = Folder;
            var me = WindowsIdentity.GetCurrent().User;
            var sec = new DirectorySecurity();
            sec.SetAccessRuleProtection(true, false);
            sec.AddAccessRule(new FileSystemAccessRule(me, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
            new DirectoryInfo(dir).SetAccessControl(sec);
            return dir;
        }
    }
}
