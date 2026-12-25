// Two seccomp filters for the engine's process, written as BPF here so that no library is needed (x86-64 only).
//
// `outer` is loaded by bubblewrap before the program starts, so it must still allow execve and opening files. `inner` is
// loaded by the worker itself, for all its threads, before the first byte of agent code: it leaves computing, memory, locks,
// threads and the two descriptors to the host. Both list what is allowed; anything else fails with EPERM.

const NR = {
  read: 0, write: 1, open: 2, close: 3, stat: 4, fstat: 5, lstat: 6, poll: 7, lseek: 8, mmap: 9, mprotect: 10, munmap: 11, brk: 12,
  rt_sigaction: 13, rt_sigprocmask: 14, rt_sigreturn: 15, ioctl: 16, pread64: 17, readv: 19, writev: 20, access: 21, sched_yield: 24,
  mremap: 25, madvise: 28, dup: 32, dup2: 33, nanosleep: 35, getpid: 39, clone: 56, execve: 59, exit: 60, wait4: 61, uname: 63, fcntl: 72,
  getcwd: 79, readlink: 89, gettimeofday: 96, getrlimit: 97, getrusage: 98, sysinfo: 99, getuid: 102, getgid: 104, geteuid: 107, getegid: 108,
  sigaltstack: 131, prctl: 157, arch_prctl: 158, gettid: 186, time: 201, futex: 202, sched_setaffinity: 203, sched_getaffinity: 204, getdents64: 217,
  set_tid_address: 218, restart_syscall: 219, clock_gettime: 228, clock_getres: 229, clock_nanosleep: 230, exit_group: 231, epoll_wait: 232,
  epoll_ctl: 233, tgkill: 234, openat: 257, newfstatat: 262, readlinkat: 267, ppoll: 271, set_robust_list: 273, epoll_pwait: 281,
  eventfd2: 290, epoll_create1: 291, dup3: 292, prlimit64: 302, getrandom: 318, seccomp: 317, membarrier: 324, statx: 332, rseq: 334, close_range: 436,
  clone3: 435, faccessat2: 439,
} as const;
type Call = keyof typeof NR;

const PR_SET_NAME = 15, PR_SET_VMA = 0x53564d41, CLONE_THREAD = 0x10000, NEW_NAMESPACES = 0x7e020080 | 0;
const ALLOW = 0x7fff0000, KILL = 0x80000000, ERRNO = 0x00050000;
export const EPERM = 1, ENOSYS = 38;

// What a running engine needs: memory (the JIT's too), locks, threads, time, random bytes, and its open descriptors.
const RUNNING: Call[] = ["read", "write", "readv", "writev", "close", "fstat", "lseek", "poll", "ppoll", "mmap", "mprotect", "munmap", "mremap",
  "madvise", "brk", "rt_sigaction", "rt_sigprocmask", "rt_sigreturn", "sigaltstack", "sched_yield", "sched_getaffinity", "nanosleep",
  "clock_nanosleep", "clock_gettime", "clock_getres", "gettimeofday", "time", "getpid", "gettid", "exit", "exit_group", "futex", "set_robust_list",
  "rseq", "membarrier", "getrandom", "getrusage", "sysinfo", "restart_syscall", "epoll_wait", "epoll_pwait", "epoll_ctl"];
const STARTING: Call[] = ["open", "openat", "stat", "lstat", "newfstatat", "statx", "access", "faccessat2", "readlink", "readlinkat", "getcwd",
  "getdents64", "pread64", "execve", "arch_prctl", "set_tid_address", "prctl", "prlimit64", "getrlimit", "uname", "fcntl", "ioctl", "dup", "dup2", "dup3",
  "close_range", "epoll_create1", "eventfd2", "getuid", "getgid", "geteuid", "getegid", "sched_setaffinity", "seccomp", "wait4"]; // wait4: bubblewrap's own process 1 has this filter too

type Ins = [code: number, jt: number, jf: number, k: number];
const LD = 0x20, JEQ = 0x15, JSET = 0x45, RET = 0x06;
const arg = (i: number) => 16 + 8 * i; // low half; the high half follows

/** The filter as the kernel's array of struct sock_filter. `pid` limits tgkill to the process itself. */
function assemble(allowed: Call[], pid: number | null): Uint8Array {
  const p: Ins[] = [
    [LD, 0, 0, 4], [JEQ, 1, 0, 0xc000003e], [RET, 0, 0, KILL], // x86-64 only
    [LD, 0, 0, 0],
    [JEQ, 0, 1, NR.clone3], [RET, 0, 0, ERRNO | ENOSYS], // its flags lie in memory, out of a filter's sight: glibc then uses clone
    // clone: only a thread, in no new namespace
    [JEQ, 0, 5, NR.clone], [LD, 0, 0, arg(0)], [JSET, 0, 2, CLONE_THREAD], [JSET, 1, 0, NEW_NAMESPACES >>> 0], [RET, 0, 0, ALLOW], [RET, 0, 0, ERRNO | EPERM],
  ];
  if (pid !== null) {
    // tgkill: the collector and the profiler signal the process's own threads
    p.push([JEQ, 0, 4, NR.tgkill], [LD, 0, 0, arg(0)], [JEQ, 0, 1, pid], [RET, 0, 0, ALLOW], [RET, 0, 0, ERRNO | EPERM]);
    // prctl: names of threads and of memory
    p.push([JEQ, 0, 5, NR.prctl], [LD, 0, 0, arg(0)], [JEQ, 1, 0, PR_SET_NAME], [JEQ, 0, 1, PR_SET_VMA], [RET, 0, 0, ALLOW], [RET, 0, 0, ERRNO | EPERM]);
  } else {
    p.push([JEQ, 0, 1, NR.tgkill], [RET, 0, 0, ALLOW]);
  }
  for (const c of allowed) p.push([JEQ, 0, 1, NR[c]], [RET, 0, 0, ALLOW]);
  p.push([RET, 0, 0, ERRNO | EPERM]); // x32 calls have another number, so they end here too
  const b = new DataView(new ArrayBuffer(8 * p.length));
  p.forEach(([code, jt, jf, k], i) => {
    b.setUint16(8 * i, code, true);
    b.setUint8(8 * i + 2, jt);
    b.setUint8(8 * i + 3, jf);
    b.setUint32(8 * i + 4, k >>> 0, true);
  });
  return new Uint8Array(b.buffer);
}

export const outer = (): Uint8Array => assemble([...RUNNING, ...STARTING], null);
export const inner = (pid: number): Uint8Array => assemble(RUNNING, pid);
