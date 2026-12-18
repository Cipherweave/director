#define _WIN32_WINNT 0x0a00
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <stdbool.h>

#define CAPTION_STATE (WM_APP + 0x4d1)
#define PRESSED 2
#define HOVER 1

static int hit(HWND window, POINT pt) {
    RECT box;
    if (!ScreenToClient(window, &pt) || !GetClientRect(window, &box) ||
        !PtInRect(&box, pt)) return HTNOWHERE;

    const int dpi = GetDpiForWindow(window);
    const int border = MulDiv(6, dpi, 96);
    const int right = box.right - pt.x;
    if (!IsZoomed(window)) {
        const bool left = pt.x < border;
        const bool east = right <= border;
        if (pt.y < border) return left ? HTTOPLEFT : east ? HTTOPRIGHT : HTTOP;
        if (box.bottom - pt.y <= border) return left ? HTBOTTOMLEFT : east ? HTBOTTOMRIGHT : HTBOTTOM;
        if (left || east) return left ? HTLEFT : HTRIGHT;
    }
    if (pt.y < MulDiv(48, dpi, 96) && right > MulDiv(46, dpi, 96) &&
        right <= MulDiv(92, dpi, 96)) return HTMAXBUTTON;
    return HTCLIENT;
}

static LRESULT CALLBACK caption(HWND window, UINT msg, WPARAM w, LPARAM l,
                                UINT_PTR id, DWORD_PTR state) {
    POINT pt = {GET_X_LPARAM(l), GET_Y_LPARAM(l)};
    DWORD_PTR next = state;
    switch (msg) {
    case WM_NCCALCSIZE:
        if (w && IsZoomed(window)) {
            NCCALCSIZE_PARAMS *area = (NCCALCSIZE_PARAMS *)l;
            RECT frame = area->rgrc[0];
            MONITORINFO monitor = {.cbSize = sizeof(monitor)};
            HMONITOR display = MonitorFromRect(&frame, MONITOR_DEFAULTTONEAREST);
            LRESULT result = DefSubclassProc(window, msg, w, l);
            // Exclude only the maximised frame outside this monitor's work area.
            RECT visible;
            if (GetMonitorInfoW(display, &monitor) &&
                IntersectRect(&visible, &frame, &monitor.rcWork))
                area->rgrc[0] = visible;
            return result;
        }
        break;
    case WM_NCHITTEST: {
        int part = hit(window, pt);
        if (part != HTCLIENT && part != HTNOWHERE) return part;
        break;
    }
    case WM_NCMOUSEMOVE:
        if (w == HTMAXBUTTON) {
            TRACKMOUSEEVENT track = {sizeof(track), TME_LEAVE | TME_NONCLIENT, window, 0};
            TrackMouseEvent(&track);
            next = HOVER;
        } else next = 0;
        break;
    case WM_NCLBUTTONDBLCLK:
    case WM_NCLBUTTONDOWN:
        if (w == HTMAXBUTTON) {
            SetCapture(window);
            next = PRESSED;
        }
        break;
    case WM_MOUSEMOVE:
        if (state == PRESSED) return 0;
        next = 0;
        break;
    case WM_LBUTTONUP:
        if (state == PRESSED) {
            ClientToScreen(window, &pt);
            ReleaseCapture();
            if (hit(window, pt) == HTMAXBUTTON)
                PostMessageW(window, WM_SYSCOMMAND, IsZoomed(window) ? SC_RESTORE : SC_MAXIMIZE, 0);
            return 0;
        }
        break;
    case WM_NCMOUSELEAVE:
        if (state != PRESSED) next = 0;
        break;
    case WM_CAPTURECHANGED:
    case WM_CANCELMODE:
        next = 0;
        break;
    case WM_NCDESTROY:
        RemoveWindowSubclass(window, caption, id);
        break;
    }
    if (next != state) {
        SetWindowSubclass(window, caption, id, next);
        PostMessageW(window, CAPTION_STATE, next, 0);
    }
    if (w == HTMAXBUTTON && (msg == WM_NCLBUTTONDOWN || msg == WM_NCLBUTTONDBLCLK)) return 0;
    return DefSubclassProc(window, msg, w, l);
}

// Resolve the stable Node-API from the running Electron executable, independent of its filename.
typedef void *value;
typedef value (*callback)(value, value);
typedef int (*create_fn)(value, const char *, size_t, callback, void *, value *);
typedef int (*get_args)(value, value, size_t *, value *, value *, void **);
typedef int (*get_buffer)(value, value, void **, size_t *);
typedef int (*get_bool)(value, bool, value *);
static get_args args;
static get_buffer buffer;
static get_bool boolean_value;

static value install(value env, value info) {
    size_t count = 1, length = 0;
    void *data = NULL;
    value arg, result;
    bool ok = false;
    if (!args(env, info, &count, &arg, NULL, NULL) && count == 1 &&
        !buffer(env, arg, &data, &length) && length == sizeof(HWND)) {
        HWND window = *(HWND *)data;
        if (GetWindowThreadProcessId(window, NULL) == GetCurrentThreadId())
            ok = SetWindowSubclass(window, caption, 1, 0);
    }
    return boolean_value(env, ok, &result) ? NULL : result;
}

__declspec(dllexport) value napi_register_module_v1(value env, value exports) {
    HMODULE app = GetModuleHandleW(NULL);
    create_fn create = (create_fn)(void *)GetProcAddress(app, "napi_create_function");
    args = (get_args)(void *)GetProcAddress(app, "napi_get_cb_info");
    buffer = (get_buffer)(void *)GetProcAddress(app, "napi_get_buffer_info");
    boolean_value = (get_bool)(void *)GetProcAddress(app, "napi_get_boolean");
    value fn;
    if (!create || !args || !buffer || !boolean_value ||
        create(env, "install", 7, install, NULL, &fn)) return exports;
    return fn;
}
