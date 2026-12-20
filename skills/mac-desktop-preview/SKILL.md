---
name: mac-desktop-preview
description: Build a Tide-style macOS desktop preview for a landing page or share card, with a photographic wallpaper, Finder menu, right-aligned status items and a real app panel. Use when showcasing a Mac app, especially a menu bar utility.
---

Use the supplied React and CSS Modules template in `assets/MacDesktop.jsx` and `assets/MacDesktop.module.css`. Copy both files together into the target project. For other stacks, port the markup and CSS variables. The template includes a CC0 Apple mark and has no runtime dependencies beyond React 19.

## Compose the scene

- Start from the product's actual UI. Prefer an offscreen render using the app's own view and sample state. For SwiftUI, host it in a borderless NSWindow outside the visible screen, call layoutSubtreeIfNeeded and display, then cacheDisplay into a bitmap. Check that the exported pixels are at least twice the intended CSS size. Exclude personal data, notifications and desktop clutter.
- Supply an authorized wallpaper with quiet contrast near the menu bar. Keep it separate from the panel. Only the wallpaper uses cover cropping.
- Preserve Tide's 16:10 frame, soft shadow and rounded outer corners. A tall popover may extend the frame on narrow screens. Use a compact Finder menu on mobile. Anchor a menu bar app immediately before the right-side status icons. Only center a panel when the product actually attaches to a camera notch. On narrow screens, clamp the panel to the viewport while keeping the arrow under the icon.
- In a client component, keep open state in the parent. Pass a monochrome icon and a child with a real height or aspect ratio. Set the popover background to the app's surface color so the arrow blends in.

```jsx
const [open, setOpen] = useState(true);
return <MacDesktop name="Example" wallpaper="/ocean.webp"
  icon={<AppMark />} open={open} toggle={() => setOpen(value => !value)}>
  <img src="/panel.webp" width="800" height="1330" alt="Example usage limits"
    style={{display:"block",width:"100%",height:"auto",borderRadius:12}} />
</MacDesktop>;
```

## Match Tide’s menu bar

Tide’s hero is a flattened 2400 × 1500 image. The component recreates its top 72 pixels using proportional positions. Keep the Finder cluster at the left and the status strip at x=1660. The playback, Bluetooth, battery, Wi-Fi, Spotlight, Control Center and Siri centers are at x=1708, 1765, 1834, 1901, 1964, 2028 and 2092. Date and time begin at x=2140. Scale these together. Avoid distributing the icons across leftover space.

When the two clusters would collide with the panel, hide whole groups. Verify both sides of each breakpoint. Compare the menu against the reference at equal width, including the icon silhouettes, text weight and spacing.

## Preserve interactions

Use one ordered list for the outer switcher and in-panel controls. Match the native order, including the default selection. For multiple states, render identical panel bounds and swap visibility in place. Convert control rectangles from the original export to percentages of the panel, never the wallpaper. Provide focusable buttons with accessible names and pressed states. Keep sample data clearly identified. Preserve the selected time range across tabs.

Check desktop and phone widths. Confirm the app icon center and popover arrow tip agree within one CSS pixel, the bottom of the panel stays inside the frame, and no text overlaps. Test the real controls, Escape, close and reopen. For a social card, render a separate 1200 × 630 composition with the panel sized to fit. Inspect the final image before publishing.
