"""Windows process handles, per-process-tree jobs, and TCP owner observations."""

import ctypes as c
from contextlib import nullcontext
from ctypes import wintypes as w
import os
import socket
import struct
import subprocess
import threading


class BasicLimits(c.Structure):
    _fields_ = [
        ("process_time", c.c_longlong), ("job_time", c.c_longlong),
        ("flags", w.DWORD), ("working_set_min", c.c_size_t),
        ("working_set_max", c.c_size_t), ("active_limit", w.DWORD),
        ("affinity", c.c_size_t), ("priority", w.DWORD), ("scheduling", w.DWORD),
    ]


class ExtendedLimits(c.Structure):
    _fields_ = [
        ("basic", BasicLimits), ("io", c.c_ulonglong * 6),
        ("memory_limits", c.c_size_t * 4),
    ]


class JobAccounting(c.Structure):
    _fields_ = [
        ("times", c.c_longlong * 4), ("page_faults", w.DWORD),
        ("total", w.DWORD), ("active", w.DWORD), ("terminated", w.DWORD),
    ]


def require(result):
    if not result:
        raise c.WinError(c.get_last_error())
    return result


def kernel():
    dll = c.WinDLL("kernel32", use_last_error=True)
    for name, result, args in [
        ("CreateJobObjectW", w.HANDLE, [c.c_void_p, w.LPCWSTR]),
        ("SetInformationJobObject", w.BOOL, [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]),
        ("QueryInformationJobObject", w.BOOL, [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.c_void_p]),
        ("AssignProcessToJobObject", w.BOOL, [w.HANDLE, w.HANDLE]),
        ("TerminateJobObject", w.BOOL, [w.HANDLE, w.UINT]),
        ("ResumeThread", w.DWORD, [w.HANDLE]),
        ("CloseHandle", w.BOOL, [w.HANDLE]),
        ("GetDriveTypeW", w.UINT, [w.LPCWSTR]),
        ("OpenProcess", w.HANDLE, [w.DWORD, w.BOOL, w.DWORD]),
        ("QueryFullProcessImageNameW", w.BOOL, [w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD)]),
    ]:
        fn = getattr(dll, name)
        fn.restype, fn.argtypes = result, args
    return dll


def drive_is_fixed(anchor):
    return kernel().GetDriveTypeW(anchor) == 3  # DRIVE_FIXED


def image_name(pid):
    dll = kernel()
    handle = require(dll.OpenProcess(0x1000, False, pid))  # QUERY_LIMITED_INFORMATION
    try:
        value = c.create_unicode_buffer(32768)
        size = w.DWORD(len(value))
        require(dll.QueryFullProcessImageNameW(handle, 0, value, c.byref(size)))
        return value.value
    finally:
        dll.CloseHandle(handle)


def listeners():
    """Return (address, port, PID) for every IPv4 and IPv6 TCP listener."""
    table = c.WinDLL("iphlpapi").GetExtendedTcpTable
    table.argtypes = [c.c_void_p, c.POINTER(w.DWORD), w.BOOL, w.ULONG, c.c_int, w.ULONG]
    table.restype = w.DWORD
    rows = []
    for family, layout in [(socket.AF_INET, "<I4sIIII"), (socket.AF_INET6, "<16sII16sIIII")]:
        size = w.DWORD()
        if table(None, c.byref(size), False, family, 3, 0) != 122:
            raise OSError("Cannot size TCP listener table")
        for _ in range(5):
            buf = c.create_string_buffer(size.value)
            status = table(buf, c.byref(size), False, family, 3, 0)
            if status == 0:
                break
            if status != 122:
                raise OSError("Cannot read TCP listener table")
        else:
            raise OSError("TCP listener table did not stabilize")
        count = struct.unpack_from("<I", buf)[0]
        for index in range(count):
            row = struct.unpack_from(layout, buf, 4 + index * struct.calcsize(layout))
            address, port = (row[1], row[2]) if family == socket.AF_INET else (row[0], row[2])
            rows.append((socket.inet_ntop(family, address), socket.ntohs(port & 0xffff), row[-1]))
    return rows


class CapturedPipe:
    """Drain all child output and retain a bounded prefix in memory only."""

    def __init__(self):
        self.reader, self.writer = os.pipe()
        self.prefix = bytearray()
        self.count = 0
        self.thread = threading.Thread(target=self.drain, daemon=True)
        self.thread.start()

    def drain(self):
        with os.fdopen(self.reader, "rb", buffering=0) as stream:
            while chunk := stream.read(8192):
                self.count += len(chunk)
                self.prefix.extend(chunk[:max(0, 256 * 1024 - len(self.prefix))])

    def close_writer(self):
        os.close(self.writer)


class Child:
    def __init__(self, exe, args, cwd, env, stdin=None):
        import _winapi
        import msvcrt

        self.dll = kernel()
        self.job = require(self.dll.CreateJobObjectW(None, None))
        self.process = None
        self.stdout, self.stderr = CapturedPipe(), CapturedPipe()
        assigned = False
        thread = None
        try:
            limits = ExtendedLimits()
            limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            require(self.dll.SetInformationJobObject(self.job, 9, c.byref(limits), c.sizeof(limits)))
            with (open(os.devnull, "rb") if stdin is None else nullcontext(stdin)) as input_stream:
                descriptors = [input_stream.fileno(), self.stdout.writer, self.stderr.writer]
                handles = [msvcrt.get_osfhandle(fd) for fd in descriptors]
                for handle in handles:
                    os.set_handle_inheritable(handle, True)
                info = subprocess.STARTUPINFO(
                    dwFlags=subprocess.STARTF_USESTDHANDLES,
                    hStdInput=handles[0], hStdOutput=handles[1], hStdError=handles[2],
                    lpAttributeList={"handle_list": handles},
                )
                self.process, thread, self.pid, _ = _winapi.CreateProcess(
                    str(exe), subprocess.list2cmdline([str(exe), *map(str, args)]),
                    None, None, True, subprocess.CREATE_NO_WINDOW | 0x00000004,  # CREATE_SUSPENDED
                    env, str(cwd), info,
                )
            require(self.dll.AssignProcessToJobObject(self.job, self.process))
            assigned = True
            if self.dll.ResumeThread(thread) == 0xffffffff:
                raise c.WinError(c.get_last_error())
        except BaseException:
            if self.process is not None:
                try:
                    if not assigned:
                        _winapi.TerminateProcess(self.process, 1)
                    else:
                        self.dll.TerminateJobObject(self.job, 1)
                finally:
                    self.dll.CloseHandle(self.process)
            self.dll.CloseHandle(self.job)
            raise
        finally:
            if thread is not None:
                self.dll.CloseHandle(thread)
            self.stdout.close_writer()
            self.stderr.close_writer()

    def poll(self):
        import _winapi

        if _winapi.WaitForSingleObject(self.process, 0) == 0:
            return _winapi.GetExitCodeProcess(self.process)
        return None

    def wait(self, seconds):
        import _winapi

        if _winapi.WaitForSingleObject(self.process, int(seconds * 1000)) != 0:
            raise TimeoutError("Child did not finish")
        for pipe in (self.stdout, self.stderr):
            pipe.thread.join(1)
        return self.poll()

    def stop(self):
        import time

        try:
            info = JobAccounting()
            require(self.dll.QueryInformationJobObject(self.job, 1, c.byref(info), c.sizeof(info), None))
            if info.active:
                require(self.dll.TerminateJobObject(self.job, 1))
            deadline = time.monotonic() + 8
            while info.active:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Job still has active processes")
                time.sleep(0.05)
                require(self.dll.QueryInformationJobObject(self.job, 1, c.byref(info), c.sizeof(info), None))
            return self.wait(1)
        finally:
            self.dll.CloseHandle(self.process)
            self.dll.CloseHandle(self.job)
