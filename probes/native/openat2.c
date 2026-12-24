/* openat2(folder, name, flags): a small Node-API module, to compare with node:fs through /proc/self/fd and with bun:ffi.
 * Refuses links and every way out of the folder in one system call. Returns the descriptor or -errno. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/openat2.h>
#include <node_api.h>
#include <sys/syscall.h>
#include <unistd.h>

static napi_value open_beneath(napi_env env, napi_callback_info info)
{
    size_t argc = 3, n;
    napi_value a[3], r;
    int32_t dir, flags;
    char name[4097];
    if (napi_get_cb_info(env, info, &argc, a, NULL, NULL) || argc != 3 || napi_get_value_int32(env, a[0], &dir) ||
        napi_get_value_string_utf8(env, a[1], name, sizeof name, &n) || napi_get_value_int32(env, a[2], &flags)) {
        napi_throw_type_error(env, NULL, "openat2(folder, name, flags)");
        return NULL;
    }
    struct open_how how = {.flags = (unsigned)flags | O_CLOEXEC, .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS};
    long fd = n == sizeof name - 1 ? -1 : syscall(SYS_openat2, dir, name, &how, sizeof how);
    napi_create_int32(env, fd < 0 ? -(n == sizeof name - 1 ? ENAMETOOLONG : errno) : (int)fd, &r);
    return r;
}

NAPI_MODULE_INIT()
{
    napi_value f;
    napi_create_function(env, "openat2", NAPI_AUTO_LENGTH, open_beneath, NULL, &f);
    napi_set_named_property(env, exports, "openat2", f);
    return exports;
}
