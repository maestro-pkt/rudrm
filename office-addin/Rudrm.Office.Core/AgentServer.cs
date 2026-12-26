// Which process is on the other end of the agent's pipe.
//
// [DllImport] below is .NET's "P/Invoke": it declares a function that lives in a Windows
// DLL so C# can call it. SetLastError = true keeps Windows' error code for the caller.
// The registry is Windows' settings database: HKLM (HKEY_LOCAL_MACHINE) is for the whole
// computer and only administrators can write it, HKCU (HKEY_CURRENT_USER) belongs to the
// signed-in person and any program they run can write it.
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Rudrm.Office
{
    /// <summary>
    /// Checks which process serves the agent's pipe, so the add-in never sends
    /// requests to a squatter that took the pipe name first.
    /// </summary>
    /// <remarks>
    /// Acceptance rule: the serving process must be the installed
    /// <c>rudrm-agent.exe</c> named by the MSI in
    /// <c>HKLM\SOFTWARE\RUDRM\Agent\InstallDir</c> (administrator-writable only).
    /// Debug builds alone also accept the source-tree agent named by
    /// <c>HKCU\Software\RUDRM\TestAgentPath</c> when test automation is on -
    /// never in Release, because any user can write HKCU.
    /// Called by: AgentClient.EnsureConnected().
    /// </remarks>
    internal static class AgentServer
    {
        /// <summary>
        /// The smallest access right that lets us ask a process for its program file.
        /// </summary>
        private const uint ProcessQueryLimitedInformation = 0x1000;

        /// <summary>Windows: gives the id of the process serving a connected pipe.</summary>
        /// <remarks>Called by: ServerImage().</remarks>
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out uint serverProcessId);

        /// <summary>
        /// Windows: opens a process by id. The SafeProcessHandle closes itself when disposed.
        /// </summary>
        /// <remarks>Called by: ServerImage().</remarks>
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern SafeProcessHandle OpenProcess(uint access, bool inheritHandle, uint processId);

        /// <summary>
        /// Windows: gives the full path of a process's program file. <c>size</c> is the buffer's
        /// size going in and the path's length coming out.
        /// </summary>
        /// <remarks>Called by: ServerImage().</remarks>
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool QueryFullProcessImageName(SafeProcessHandle process, uint flags, StringBuilder name, ref uint size);

        /// <summary>
        /// True when the pipe is served by the installed rudrm-agent.exe (the MSI
        /// records where that is in HKLM, which only an administrator can write).
        /// </summary>
        /// <param name="pipe">The connected client pipe whose server to check.</param>
        /// <returns>True only for the installed agent (see class remarks).</returns>
        /// <remarks>Called by: AgentClient.EnsureConnected(), before anything is sent.</remarks>
        public static bool IsRudrmAgent(NamedPipeClientStream pipe)
        {
            var image = ServerImage(pipe);
            if (image == null) return false;
            var installDir = Read(RegistryHive.LocalMachine, @"SOFTWARE\RUDRM\Agent", "InstallDir");
            if (installDir != null && Same(image, Path.Combine(installDir, "rudrm-agent.exe"))) return true;
#if DEBUG
            // Developer builds only: an uninstalled agent from the source tree.
            // Not in Release, since anyone the check is meant to stop can write HKCU.
            if (Read(RegistryHive.CurrentUser, @"Software\RUDRM", "EnableTestAutomation") == "1")
            {
                var testAgent = Read(RegistryHive.CurrentUser, @"Software\RUDRM", "TestAgentPath");
                if (testAgent != null && Same(image, testAgent)) return true;
            }
#endif
            return false;
        }

        /// <summary>The full path of the program serving the pipe.</summary>
        /// <param name="pipe">The connected pipe.</param>
        /// <returns>The path, or null when Windows won't say. Null counts as "not the
        /// agent".</returns>
        /// <remarks>Called by: IsRudrmAgent().</remarks>
        private static string ServerImage(NamedPipeClientStream pipe)
        {
            uint pid;
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid)) return null;
            using (var process = OpenProcess(ProcessQueryLimitedInformation, false, pid))
            {
                if (process.IsInvalid) return null;
                // 32768 characters is about the longest path Windows allows.
                var name = new StringBuilder(32768);
                var size = (uint)name.Capacity;
                return QueryFullProcessImageName(process, 0, name, ref size) ? name.ToString() : null;
            }
        }

        /// <summary>
        /// True when two paths name the same file. Windows ignores upper and lower case in paths.
        /// </summary>
        /// <param name="image">The path of the running program.</param>
        /// <param name="expected">The path it should have.</param>
        /// <returns>False too when either isn't a valid path.</returns>
        /// <remarks>Called by: IsRudrmAgent().</remarks>
        private static bool Same(string image, string expected)
        {
            try
            {
                return string.Equals(Path.GetFullPath(image), Path.GetFullPath(expected), StringComparison.OrdinalIgnoreCase);
            }
            catch (ArgumentException) { return false; }
            catch (NotSupportedException) { return false; }
        }

        /// <summary>Reads one registry value as text.</summary>
        /// <param name="hive">HKLM or HKCU.</param>
        /// <param name="path">The key's path below the hive.</param>
        /// <param name="name">The value's name.</param>
        /// <returns>The value, or null when the key or value doesn't exist.</returns>
        /// <remarks>Called by: IsRudrmAgent().</remarks>
        private static string Read(RegistryHive hive, string path, string name)
        {
            // The 64-bit view, whichever Office this runs in: the agent is 64-bit. (Windows
            // shows a 32-bit program a separate copy of parts of the registry.)
            using (var root = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64))
            using (var key = root.OpenSubKey(path))
            {
                var value = key == null ? null : key.GetValue(name);
                return value == null ? null : Convert.ToString(value);
            }
        }
    }
}
