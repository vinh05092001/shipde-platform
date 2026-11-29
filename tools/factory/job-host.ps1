# Run one command inside a Windows Job Object and prove the whole tree stopped.
#
# The job has KILL_ON_JOB_CLOSE, so if this host dies every process in the job
# dies with it. On timeout the job is terminated. The receipt records the exit
# code, whether the timeout fired, how many processes are still active in the
# job (must be 0) and the peak memory of the whole job.
#
# Called by tools/factory/proc.mjs with -Spec <file.json>:
#   { fileName, arguments, cwd, timeoutMs, receiptPath }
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
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr j, uint c);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int k, ref ExtendedLimit i, int n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int k, ref ExtendedLimit i, int n, IntPtr r);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int k, ref Accounting i, int n, IntPtr r);

    const int BasicAccountingInformation = 1;
    const int ExtendedLimitInformation = 9;
    const uint KillOnJobClose = 0x2000;

    static uint Active(IntPtr job) {
        var acc = new Accounting();
        if (!QueryInformationJobObject(job, BasicAccountingInformation, ref acc, Marshal.SizeOf(acc), IntPtr.Zero))
            throw new Exception("query accounting failed: " + Marshal.GetLastWin32Error());
        return acc.ActiveProcesses;
    }

    public static string Run(string fileName, string arguments, string cwd, int timeoutMs) {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Exception("CreateJobObject failed: " + Marshal.GetLastWin32Error());
        var limit = new ExtendedLimit();
        limit.Basic.LimitFlags = KillOnJobClose;
        if (!SetInformationJobObject(job, ExtendedLimitInformation, ref limit, Marshal.SizeOf(limit)))
            throw new Exception("SetInformationJobObject failed: " + Marshal.GetLastWin32Error());

        var psi = new ProcessStartInfo(fileName, arguments);
        psi.UseShellExecute = false;
        psi.WorkingDirectory = cwd;
        var proc = Process.Start(psi);
        // The child is assigned right after it starts. A grandchild started in
        // the few microseconds before assignment would escape; the receipt's
        // active count only covers processes inside the job.
        if (!AssignProcessToJobObject(job, proc.Handle)) {
            proc.Kill();
            throw new Exception("AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error());
        }
        bool timedOut = !proc.WaitForExit(timeoutMs);
        if (timedOut) TerminateJobObject(job, 124);
        proc.WaitForExit(10000);
        // Children may outlive the root; the job is done only when none remain.
        if (!timedOut) TerminateJobObject(job, 0);
        uint active = 0;
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while ((active = Active(job)) > 0 && DateTime.UtcNow < deadline) System.Threading.Thread.Sleep(50);
        var ext = new ExtendedLimit();
        QueryInformationJobObject(job, ExtendedLimitInformation, ref ext, Marshal.SizeOf(ext), IntPtr.Zero);
        int exitCode = proc.HasExited ? proc.ExitCode : -1;
        return "{\"exitCode\":" + exitCode + ",\"timedOut\":" + (timedOut ? "true" : "false") +
            ",\"activeAfter\":" + active + ",\"peakJobMemoryMb\":" + ((ulong)ext.PeakJobMemoryUsed / 1048576) +
            ",\"pid\":" + proc.Id + "}";
        // The job handle closes when this host exits, which kills anything left.
    }
}
"@

$s = Get-Content -LiteralPath $Spec -Raw | ConvertFrom-Json
try {
    $receipt = [FactoryJob]::Run($s.fileName, $s.arguments, $s.cwd, [int]$s.timeoutMs)
} catch {
    $receipt = '{"exitCode":null,"timedOut":false,"activeAfter":null,"error":' + (ConvertTo-Json ([string]$_.Exception.Message)) + '}'
}
[IO.File]::WriteAllText($s.receiptPath, $receipt)
