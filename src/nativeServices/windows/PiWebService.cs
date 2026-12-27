using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

sealed class PiWebService : ServiceBase
{
    sealed class Plan
    {
        public string Node { get; set; }
        public string WorkingDirectory { get; set; }
        public string LogDirectory { get; set; }
        public Dictionary<string, string> Environment { get; set; }
        public Dictionary<string, string[]> Args { get; set; }
    }

    readonly string planPath, serviceId;
    readonly Process child = new Process();
    readonly CountdownEvent streamsClosed = new CountdownEvent(2);
    readonly ManualResetEventSlim finished = new ManualResetEventSlim();
    readonly object lifetime = new object();
    TextWriter log;
    bool stopping;
    volatile bool stopRequested;

    static int Main(string[] args)
    {
        if (args.Length != 3 || (args[2] != "sessiond" && args[2] != "web" && args[2] != "uiDev"))
            return 87; // ERROR_INVALID_PARAMETER
        using (var identity = WindowsIdentity.GetCurrent())
        {
            if (identity.IsSystem || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                return 5; // ERROR_ACCESS_DENIED: never load the plan with an administrator token.
        }
        Run(new PiWebService(args[0], args[1], args[2]));
        return 0;
    }

    PiWebService(string name, string path, string id)
    {
        ServiceName = name;
        AutoLog = false;
        CanShutdown = true;
        planPath = path;
        serviceId = id;
    }

    // Windows argv parsing treats backslashes specially only before a quote, including the closing one.
    static string QuoteArgument(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            result.Append('\\', c == '"' ? 2 * slashes + 1 : slashes).Append(c);
            slashes = 0;
        }
        return result.Append('\\', 2 * slashes).Append('"').ToString();
    }

    protected override void OnStart(string[] args)
    {
        var plan = new JavaScriptSerializer().Deserialize<Plan>(File.ReadAllText(planPath, Encoding.UTF8));
        Directory.CreateDirectory(plan.LogDirectory);
        var file = new FileStream(Path.Combine(plan.LogDirectory, serviceId + ".log"),
            FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
        log = TextWriter.Synchronized(new StreamWriter(file, new UTF8Encoding(false)) { AutoFlush = true });
        try
        {
            child.StartInfo = new ProcessStartInfo
            {
                FileName = plan.Node,
                WorkingDirectory = plan.WorkingDirectory,
                Arguments = string.Join(" ", Array.ConvertAll(plan.Args[serviceId], QuoteArgument)),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            foreach (var entry in plan.Environment)
                child.StartInfo.EnvironmentVariables[entry.Key] = entry.Value;

            ServiceJob.Attach();
            child.OutputDataReceived += WriteLog;
            child.ErrorDataReceived += WriteLog;
            child.Exited += ChildExited;
            child.Start();
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            child.EnableRaisingEvents = true;
        }
        catch (Exception error)
        {
            log.WriteLine(error);
            throw;
        }
    }

    void WriteLog(object sender, DataReceivedEventArgs line)
    {
        if (line.Data == null) streamsClosed.Signal();
        else log.WriteLine(line.Data);
    }

    void ChildExited(object sender, EventArgs args)
    {
        // Descendants may still hold the pipes, so never wait indefinitely for EOF.
        streamsClosed.Wait(1000);
        finished.Set();
        lock (lifetime)
        {
            if (stopping || stopRequested) return;
            stopping = true;
            // SCM recovers an unexpected process exit, not a successful SERVICE_STOPPED report.
            if (child.ExitCode != 0) Environment.Exit(child.ExitCode);
        }
        Stop();
    }

    protected override void OnStop() { StopChild(false); }
    protected override void OnShutdown() { StopChild(false); }
    protected override void OnCustomCommand(int command)
    {
        if (command == 128) StopChild(true);
    }

    void StopChild(bool restart)
    {
        if (!restart) stopRequested = true;
        lock (lifetime)
        {
            if (stopping) return;
            stopping = true;
            try
            {
                child.StandardInput.WriteLine();
            }
            catch (IOException) { /* Node may have already closed stdin. */ }
            // Host exit closes the job even if Node ignores the request or leaves descendants.
            finished.Wait(5000);
            if (restart && !stopRequested) Environment.Exit(1);
        }
    }
}

static class ServiceJob
{
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters
    {
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    public static void Attach()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        var limits = new ExtendedLimits();
        limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))) ||
            !AssignProcessToJobObject(job, GetCurrentProcess()))
        {
            int error = Marshal.GetLastWin32Error();
            CloseHandle(job);
            throw new Win32Exception(error);
        }
        // Only this host holds the non-inheritable handle. Keep it open until process exit, not GC.
    }
}
