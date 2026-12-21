#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void)
{
    pid_t child = fork();
    int status;

    if (child < 0) {
        perror("fork");
        return 1;
    }
    if (child == 0) {
        execl("/bin/sleep", "sleep", "1", (char *)NULL);
        perror("exec /bin/sleep");
        _exit(127);
    }

    printf("PARENT_PID=%ld\nCHILD_PID=%ld\n", (long)getpid(), (long)child);
    fflush(stdout);
    while (waitpid(child, &status, 0) == -1) {
        if (errno == EINTR)
            continue;
        perror("waitpid");
        return 1;
    }
    if (WIFSIGNALED(status)) {
        fprintf(stderr, "Child terminated by signal %d\n", WTERMSIG(status));
        return 1;
    }
    if (!WIFEXITED(status))
        return 1;
    printf("Child exit status = %d\n", WEXITSTATUS(status));
    return WEXITSTATUS(status);
}
