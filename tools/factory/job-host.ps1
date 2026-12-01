# Run one command inside a Windows Job Object and prove the whole tree stopped.
#
# The child is created suspended, assigned to the job, and only then resumed,
# so no code of the child runs outside the job. The job has
# KILL_ON_JOB_CLOSE: if this host dies, every process in the job dies with it.
# The host also watches the runner process (parentPid): if the runner dies,
# the job is terminated. A timeout or stop request also terminates the job. After a normal exit
# leftover descendants are terminated.
#
# Two files are written:
#   startedPath  as soon as the child runs: host pid, host start time, child pid
#   receiptPath  at the end: exit code, timeout, active processes left (must be 0),
#                peak job memory, and whether the runner died
#
# Called by tools/factory/proc.mjs with -Spec <file.json>:
#   { fileName, arguments, cwd, timeoutMs, parentPid, startedPath, receiptPath, stopPath }
# The child inherits this host's stdin, stdout and stderr.
param([Parameter(Mandatory = $true)][string]$Spec)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class FactoryJob {
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimit {
        public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
        public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimit {
        public BasicLimit Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting {
        public long TotalUserTime; public long TotalKernelTime; public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime; public uint TotalPageFaultCount; public uint TotalProcesses;
        public uint ActiveProcesses; public uint TotalTerminatedProcesses;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars;
        public int dwYCountChars; public int dwFillAttribute; public int dwFlags; public short wShowWindow;
        public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput;
        public IntPtr hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }

    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr j, uint c);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int k, ref ExtendedLimit i, int n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int k, ref ExtendedLimit i, int n, IntPtr r);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int k, ref Accounting i, int n, IntPtr r);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string app, System.Text.StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr env, string cwd, ref StartupInfo si, out ProcessInformation pi);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr t);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr p, uint c);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr p, out uint c);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);

    const int BasicAccountingInformation = 1;
    const int ExtendedLimitInformation = 9;
    const uint KillOnJobClose = 0x2000;
    const uint CreateSuspended = 0x4;
    const uint CreateUnicodeEnvironment = 0x400;
    const int StartfUseStdHandles = 0x100;
    const uint HandleFlagInherit = 1;

    static uint Active(IntPtr job) {
        var acc = new Accounting();
        if (!QueryInformationJobObject(job, BasicAccountingInformation, ref acc, Marshal.SizeOf(acc), IntPtr.Zero))
            throw new Exception("query accounting failed: " + Marshal.GetLastWin32Error());
        return acc.ActiveProcesses;
    }

    static bool Alive(int pid) {
        try { return !Process.GetProcessById(pid).HasExited; } catch { return false; }
    }

    static IntPtr Inheritable(int which) {
        IntPtr h = GetStdHandle(which);
        if (h != IntPtr.Zero && h != new IntPtr(-1)) SetHandleInformation(h, HandleFlagInherit, HandleFlagInherit);
        return h;
    }

    public static string Run(string fileName, string arguments, string cwd, int timeoutMs, int parentPid, string startedPath, string stopPath) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Exception("CreateJobObject failed: " + Marshal.GetLastWin32Error());
        var limit = new ExtendedLimit();
        limit.Basic.LimitFlags = KillOnJobClose;
        if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limit, Marshal.SizeOf(limit)))
            throw new Exception("SetInformationJobObject failed: " + Marshal.GetLastWin32Error());

        var si = new StartupInfo();
        si.cb = Marshal.SizeOf(si);
        si.dwFlags = StartfUseStdHandles;
        si.hStdInput = Inheritable(-10);
        si.hStdOutput = Inheritable(-11);
        si.hStdError = Inheritable(-12);
        ProcessInformation pi;
        var cmd = new System.Text.StringBuilder("\"" + fileName + "\" " + arguments);
        if (!CreateProcess(null, cmd, IntPtr.Zero, IntPtr.Zero, true, CreateSuspended, IntPtr.Zero, cwd, ref si, out pi))
            throw new Exception("CreateProcess failed: " + Marshal.GetLastWin32Error());
        if (!AssignProcessToJobObject(job, pi.hProcess)) {
            int err = Marshal.GetLastWin32Error();
            TerminateProcess(pi.hProcess, 1);
            throw new Exception("AssignProcessToJobObject failed: " + err);
        }
        var self = Process.GetCurrentProcess();
        System.IO.File.WriteAllText(startedPath,
            "{\"hostPid\":" + self.Id + ",\"hostStart\":\"" + self.StartTime.ToUniversalTime().ToString("o") +
            "\",\"childPid\":" + pi.dwProcessId + "}");
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);

        bool timedOut = false, parentDied = false, stopRequested = false;
        var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (WaitForSingleObject(pi.hProcess, 200) != 0) {
            if (!String.IsNullOrEmpty(stopPath) && System.IO.File.Exists(stopPath)) { stopRequested = true; break; }
            if (DateTime.UtcNow >= deadline) { timedOut = true; break; }
            if (parentPid > 0 && !Alive(parentPid)) { parentDied = true; break; }
        }
        bool cancelled = timedOut || parentDied || stopRequested;
        if (cancelled) TerminateJobObject(job, 124);
        WaitForSingleObject(pi.hProcess, 10000);
        uint code;
        bool exited = GetExitCodeProcess(pi.hProcess, out code) && code != 259;
        // Children may outlive the root; the job is done only when none remain.
        TerminateJobObject(job, cancelled ? 124u : 0u);
        uint active = 0;
        var stopBy = DateTime.UtcNow.AddSeconds(10);
        while ((active = Active(job)) > 0 && DateTime.UtcNow < stopBy) System.Threading.Thread.Sleep(50);
        var ext = new ExtendedLimit();
        QueryInformationJobObject(job, ExtendedLimitInformation, ref ext, Marshal.SizeOf(ext), IntPtr.Zero);
        CloseHandle(pi.hProcess);
        return "{\"exitCode\":" + (exited ? ((int)code).ToString() : "null") +
            ",\"timedOut\":" + (timedOut ? "true" : "false") +
            ",\"parentDied\":" + (parentDied ? "true" : "false") +
            ",\"activeAfter\":" + active +
            ",\"peakJobMemoryMb\":" + ((ulong)ext.PeakJobMemoryUsed / 1048576) +
            ",\"pid\":" + pi.dwProcessId + "}";
        // The job handle closes when this host exits, which kills anything left.
    }
}
"@

$s = Get-Content -LiteralPath $Spec -Raw | ConvertFrom-Json
try {
    $receipt = [FactoryJob]::Run($s.fileName, $s.arguments, $s.cwd, [int]$s.timeoutMs, [int]$s.parentPid, $s.startedPath, [string]$s.stopPath)
} catch {
    $receipt = '{"exitCode":null,"timedOut":false,"activeAfter":null,"error":' + (ConvertTo-Json ([string]$_.Exception.Message)) + '}'
}
[IO.File]::WriteAllText($s.receiptPath, $receipt)
