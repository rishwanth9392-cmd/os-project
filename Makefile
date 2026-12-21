ifneq ($(KERNELRELEASE),)
obj-m := procmon26.o
else
KDIR ?= /lib/modules/$(shell uname -r)/build

.PHONY: all module demo clean
all: module demo

module:
	$(MAKE) -C "$(KDIR)" M="$(CURDIR)" modules

demo: fork_demo

fork_demo: fork_demo.c
	$(CC) $(CPPFLAGS) $(CFLAGS) -std=c11 -Wall -Wextra -Wpedantic -o $@ $< $(LDFLAGS) $(LDLIBS)

clean:
	$(RM) fork_demo procmon26.ko procmon26.o procmon26.mod procmon26.mod.c \
	    procmon26.mod.o procmon26.mod.o.d procmon26.o.d Module.symvers modules.order \
	    .procmon26.*.cmd .procmon26.*.d .Module.symvers.cmd .modules.order.cmd
endif
