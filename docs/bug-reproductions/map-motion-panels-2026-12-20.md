# Map motion and panel verification, December 20

Source: `59a1aadf` on `p24-integration`. Verification checkout: `p24-b1220`.
No application changes were required for the completed checks listed below.

## Reduced motion

A fresh standalone map fixture was bundled from the verification checkout. The
frame harness reads the actual browser `prefers-reduced-motion` setting and fails
if it disagrees with the requested mode. `CALM` is enabled only for the literal
value `1`, so `0` cannot silently select reduced motion. Each theme run acquires
and releases the shared heavy lock separately.

- Dark, Normal, widths 600 / 760 / 1100: 1,123 frames, zero faults.
- Light, Normal, widths 600 / 760 / 1100: 1,123 frames, zero faults.

The existing 25 scenarios cover arrival, departure, retirement, replacement,
interruption, reparenting, nested helpers, managers and process rows. The checks
measure actual rendered line coverage, joins and overlaps on every frame and
compare the final layout with a fresh render. Reduced motion deliberately permits
position changes after the departing content fades; its normal-motion speed and
line-length thresholds do not apply.

## Panel sizes

Terminal 70% / 200% fit: all eight cases passed across dark/light themes and
1936/2560 pixel viewports. All eight screenshots were personally inspected.

Computer 70% / 200%: all twelve cases passed across dark/light themes and
1440/1936/2560 pixel viewports, with measured theme and viewport recorded per
case. No horizontal overflow, covered size controls or off-screen headers were
found. All twelve screenshots were personally inspected.

The terminal fixture uses a unique response marker for each requested size and
waits for the response before reading its rows and columns. Pointer coordinates
are placed over the terminal because text shortcuts apply under the pointer.

## Evidence and limits

Logs and screenshot fixtures are retained under `$HOME/.cache/b1220/`:

- `logs/motion-dark-reduced.log` and `logs/motion-light-reduced.log`
- `logs/terminal-{dark,light}-{1936,2560}.log`
- `logs/computer-matrix.log`
- `panels/shots24-panels/terminal-{70,200}-{dark,light}-{1936,2560}.png`
- `panels/shots24-panels/bounds-sys-{70,200}-{dark,light}-{1440,1936,2560}.png`

The first terminal attempt measured 70% successfully but failed saving its
screenshot: the shared window wrapper changes the exported `D` variable. The
copied harness now derives its output path from `V`. The original error remains
in `logs/terminal-dark-1936-attempt1.log`; the corrected run passed both sizes.

The checks use only synthetic data, hidden renderers and isolated Xvfb displays.
They do not run real model turns, access the installed app profile, install an
update, or prove native Windows/macOS behavior.
