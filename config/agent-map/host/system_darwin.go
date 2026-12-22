package main

/*
#include <libproc.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <sys/proc_info.h>
#include <sys/resource.h>

static int usage_of(int pid, uint64_t *memory, uint64_t *nanos) {
	struct rusage_info_v2 r;
	if (proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)&r) != 0) return -1;
	mach_timebase_info_data_t base;
	mach_timebase_info(&base);
	*memory = r.ri_phys_footprint;
	*nanos = (r.ri_user_time + r.ri_system_time) * base.numer / base.denom;
	return 0;
}

// Processor time the whole computer has used, in hundredths of a second.
static uint64_t busy_ticks(void) {
	static mach_port_t host;
	if (!host) host = mach_host_self();
	host_cpu_load_info_data_t load;
	mach_msg_type_number_t count = HOST_CPU_LOAD_INFO_COUNT;
	if (host_statistics(host, HOST_CPU_LOAD_INFO, (host_info_t)&load, &count) != KERN_SUCCESS) return 0;
	return (uint64_t)load.cpu_ticks[CPU_STATE_USER] + load.cpu_ticks[CPU_STATE_SYSTEM] + load.cpu_ticks[CPU_STATE_NICE];
}

// The ordinary file a process prints to, if it is one.
static int output_file(int pid, char *path, int size) {
	struct vnode_fdinfowithpath v;
	if (proc_pidfdinfo(pid, 1, PROC_PIDFDVNODEPATHINFO, &v, sizeof v) != sizeof v) return 0;
	if (v.pvip.vip_vi.vi_type != 1) return 0; // VREG
	return (int)strlcpy(path, v.pvip.vip_path, size);
}

static void slow_disk(void) { setiopolicy_np(IOPOL_TYPE_DISK, IOPOL_SCOPE_PROCESS, IOPOL_UTILITY); }
*/
import "C"

import "unsafe"

// usage is a process's memory as Activity Monitor shows it, and the processor time it has used.
func usage(pid int) (memory, nanos uint64, ok bool) {
	var m, n C.uint64_t
	ok = C.usage_of(C.int(pid), &m, &n) == 0
	return uint64(m), uint64(n), ok
}

func busySeconds() float64 { return float64(C.busy_ticks()) / 100 }

func outputFile(pid int) string {
	var path [C.PROC_PIDPATHINFO_MAXSIZE]C.char
	if C.output_file(C.int(pid), &path[0], C.int(len(path))) <= 0 {
		return ""
	}
	return C.GoString(&path[0])
}

// program is the file a process runs.
func program(pid int) string {
	var path [C.PROC_PIDPATHINFO_MAXSIZE]C.char
	if C.proc_pidpath(C.int(pid), unsafe.Pointer(&path[0]), C.uint32_t(len(path))) <= 0 {
		return ""
	}
	return C.GoString(&path[0])
}

func slowDisk() { C.slow_disk() }
