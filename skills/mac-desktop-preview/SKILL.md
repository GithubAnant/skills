---
name: mac-desktop-preview
description: Build a Tide-style macOS desktop preview for a landing page or share card, with a photographic wallpaper, Finder menu, right-aligned status items and a real app panel. Use when showcasing a Mac app, especially a menu bar utility.
---

Use the supplied React and CSS Modules template in `assets/MacDesktop.jsx` and `assets/MacDesktop.module.css`. Copy both files together into the target project. For other stacks, port the markup and CSS variables. The template includes a CC0 Apple mark and has no runtime dependencies beyond React 19.

## Compose the scene

- Start from the product's actual UI. Prefer an offscreen render using the app's own view and sample state. For SwiftUI, host it in a borderless NSWindow outside the visible screen, call layoutSubtreeIfNeeded and display, then cacheDisplay into a bitmap. Check that the exported pixels are at least twice the intended CSS size. Exclude personal data, notifications and desktop clutter.
- Supply an authorized wallpaper with quiet contrast near the menu bar. Keep it separate from the panel. Only the wallpaper uses cover cropping.
- Preserve Tide's 16:10 frame, soft shadow and rounded outer corners. A tall popover may extend the frame on narrow screens. Use a compact Finder menu on mobile. For a notch app, replace the right-hand anchor with a centered top attachment and remove the arrow.
- In a client component, keep open state in the parent. Pass a monochrome icon and a child with a real height or aspect ratio. Set the popover background to the app's surface color so the arrow blends in.

```jsx
const [open, setOpen] = useState(true);
return <MacDesktop name="Example" wallpaper="/ocean.webp"
  icon={<AppMark />} open={open} toggle={() => setOpen(value => !value)}>
  <img src="/panel.webp" width="800" height="1330" alt="Example usage limits"
    style={{display:"block",width:"100%",height:"auto",borderRadius:12}} />
</MacDesktop>;
```

## Preserve interactions

For multiple states, render identical panel bounds and swap visibility in place. Convert control rectangles from the original export to percentages of the panel, never the wallpaper. Provide focusable buttons with accessible names and pressed states. Keep sample data clearly identified. Preserve the selected time range across tabs.

Check desktop and phone widths. Confirm the status icon and arrow centers agree within one CSS pixel, the bottom of the panel stays inside the frame, and no text overlaps. Test the real controls, Escape, close and reopen. For a social card, render a separate 1200 × 630 composition with the panel sized to fit. Inspect the final image before publishing.
