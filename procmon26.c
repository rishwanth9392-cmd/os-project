// SPDX-License-Identifier: GPL-2.0
#define pr_fmt(fmt) "procmon26: " fmt

#include <linux/module.h>
#include <linux/sched/signal.h>
#include <linux/string.h>
#include <linux/tracepoint.h>
#include <trace/events/sched.h>

static struct tracepoint *fork_tp;
static struct tracepoint *exit_tp;

/* A task can set its own comm. Keep control characters out of the log. */
static void read_comm(struct task_struct *task, char *name)
{
    char comm[TASK_COMM_LEN];
    int i;

    get_task_comm(comm, task);
    for (i = 0; comm[i]; i++) {
        unsigned char c = comm[i];

        name[i] = (c < ' ' || c == 127 || c == '"') ? '?' : c;
    }
    name[i] = '\0';
}

static void on_fork(void *data, struct task_struct *parent,
            struct task_struct *child)
{
    char parent_name[TASK_COMM_LEN], child_name[TASK_COMM_LEN];

    if (!thread_group_leader(child))
        return;

    read_comm(parent->group_leader, parent_name);
    read_comm(child, child_name);
    pr_info("CREATE child_pid=%d parent_pid=%d parent_comm=\"%s\" child_comm=\"%s\"\n",
        task_tgid_nr(child), task_tgid_nr(parent), parent_name, child_name);
}

static void on_exit_task(void *data, struct task_struct *task)
{
    char name[TASK_COMM_LEN];

    /* The leader may exit while other threads are still running. */
    if (!thread_group_leader(task))
        return;

    read_comm(task, name);
    pr_info("EXIT pid=%d comm=\"%s\"\n", task_tgid_nr(task), name);
}

static void on_exit_group(void *data, struct task_struct *task, bool group_dead)
{
    on_exit_task(data, task);
}

/* Match the generated type checker without referencing an unexported
 * tracepoint object. Unknown prototypes intentionally fail at compile time.
 */
#define EXIT_PROBE _Generic(&check_trace_callback_type_sched_process_exit, \
    void (*)(typeof(&on_exit_task)): on_exit_task, \
    void (*)(typeof(&on_exit_group)): on_exit_group)

static void __init find_probe(struct tracepoint *tp, void *data)
{
    if (!strcmp(tp->name, "sched_process_fork"))
        fork_tp = tp;
    else if (!strcmp(tp->name, "sched_process_exit"))
        exit_tp = tp;
}

static int __init procmon26_init(void)
{
    int ret;

    check_trace_callback_type_sched_process_fork(on_fork);
    check_trace_callback_type_sched_process_exit(EXIT_PROBE);
    for_each_kernel_tracepoint(find_probe, NULL);
    if (!fork_tp || !exit_tp) {
        pr_err("required scheduler tracepoint missing\n");
        return -ENOENT;
    }

    ret = tracepoint_probe_register(fork_tp, on_fork, NULL);
    if (ret) {
        pr_err("fork registration failed (%d)\n", ret);
        return ret;
    }
    ret = tracepoint_probe_register(exit_tp, EXIT_PROBE, NULL);
    if (ret) {
        tracepoint_probe_unregister(fork_tp, on_fork, NULL);
        tracepoint_synchronize_unregister();
        pr_err("exit registration failed (%d)\n", ret);
        return ret;
    }
    pr_info("loaded\n");
    return 0;
}

static void __exit procmon26_exit(void)
{
    tracepoint_probe_unregister(exit_tp, EXIT_PROBE, NULL);
    tracepoint_probe_unregister(fork_tp, on_fork, NULL);
    tracepoint_synchronize_unregister();
    pr_info("unloaded\n");
}

module_init(procmon26_init);
module_exit(procmon26_exit);
MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("Project 26 process creation and leader exit monitor");
