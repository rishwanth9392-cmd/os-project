# Project 26 | Process creation monitoring
Open ProjectReview.html in a browser for the walkthrough. The C sources and build rules are reconstructed from Appendix A of the OS report.

## Speaker 1 • Build and explain
Show procmon26_init in procmon26.c. Linux exposes scheduler events called tracepoints. The module finds two by name and registers callbacks. If the second registration fails, it removes the first and waits for callbacks to finish.

Show on_fork. It skips ordinary threads and logs the creating process and child IDs using task_tgid_nr. These are process IDs in the initial PID namespace. The creating process can differ from the legal parent for some clone flags. The module observes events without controlling scheduling.

## Speaker 2 • Demonstrate and verify
On macOS or Linux with make and a C compiler, run these commands in the extracted directory.

    make demo
    ./fork_demo

Point out the two different PIDs. The child replaces its program with /bin/sleep for one second. The parent waits and prints the exit status. Zero means success. This part alone tests only the user program.

## Full demonstration on Linux
Use a dedicated Linux VM you administer with matching kernel headers, compiler, make, kmod and permission to load modules. Use a directory without spaces. Monitoring is system-wide and can produce many log messages. Keep the session short. If loading is disallowed, use the report evidence.

Terminal 1 runs the live filter. Leave it running through unload, then press Ctrl+C.

    sudo dmesg --follow-new | grep --line-buffered -F 'procmon26:'

Terminal 2 builds the module and test program.

    uname -r
    make
    modinfo -F vermagic ./procmon26.ko

Confirm the first word matches the kernel release. If the build or load fails, stop and review the error. After a successful load, always unload even if the test fails.

    sudo insmod ./procmon26.ko
    /bin/ls
    ./fork_demo | tee demo.log
    sudo rmmod procmon26
    lsmod | grep -w '^procmon26' || echo 'procmon26 absent'

Match the new child PID in both events in Terminal 1. Ignore unrelated processes. The name can change from fork_demo to sleep because exec preserves the PID. EXIT records leader exit, which may precede the last thread exiting. Compare with page 7 of the report. The earlier child PID 21372 belongs to that run only.

Show procmon26_exit. It unregisters both probes and waits for in-flight callbacks before module code is removed. After unloading, run make clean to remove build products.
