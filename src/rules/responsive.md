---
paths:
  - "**/*.{tsx,jsx,vue,svelte,astro,html}"
  - "**/*.{css,scss,sass,less}"
  - "**/tailwind.config.*"
  - "**/{app,pages,components,src/app,src/pages,src/components}/**"
---

# Responsive UI: required for every frontend change

Every page and component must work from **320 px** wide to large desktops. A UI change is not
done until it has been checked at the widths below. This applies to new UI and to any UI you
touch; when you see an existing responsive bug outside the task, list it in the notes.

## Widths to support and check

| Name           | Width × height | Why                                         |
|----------------|----------------|---------------------------------------------|
| Small phone    | 320 × 640      | Smallest supported; no horizontal scroll    |
| Phone          | 375 × 812      | Most common mobile size                     |
| Tablet         | 768 × 1024     | Layout often switches here                  |
| Small laptop   | 1024 × 768     | Sidebars and multi-column layouts appear    |
| Desktop        | 1440 × 900     | Content must not stretch edge to edge       |

Use the project's own breakpoints (Tailwind `sm/md/lg/xl/2xl` or the theme's); do not invent
new ones. Write styles **mobile-first**: base styles for small screens, then `md:` / `@media
(min-width: …)` for larger ones.

## Rules

**Layout**
- No horizontal scroll at any width from 320 px up (`scrollWidth <= clientWidth`).
- No fixed pixel widths on containers; use `w-full`, `max-w-*`, `%`, `min()`, `clamp()`,
  flex/grid with `minmax(0, 1fr)`. Give flex/grid children `min-w-0` so long content can shrink.
- Content has a readable max width on large screens (e.g. `max-w-screen-xl mx-auto`), with
  side padding on small ones.
- Use container queries (`@container`) for components that sit in places of different
  widths (cards in a sidebar vs. main column).

**Content**
- Long text wraps (`break-words`, `overflow-wrap: anywhere` for URLs/IDs); truncation
  (`truncate`, `line-clamp-*`) only where the full text is available another way (title,
  tooltip, detail page).
- Images and video scale: `next/image` with a correct `sizes`, or `max-w-full h-auto`; reserve
  space with `aspect-ratio` to avoid layout shift.
- Tables: on small screens wrap in `overflow-x-auto` **inside** the page, or switch to a
  card/list layout. The page itself never scrolls sideways.
- Never hide information or actions on mobile that users need; move them (menu, sheet,
  accordion) instead.

**Navigation and overlays**
- Navigation collapses on small screens into a menu button with `aria-expanded`,
  `aria-controls`, a visible focus style and Escape to close.
- Modals, drawers and popovers fit the screen: `max-h-[100dvh]` (not `100vh`, which ignores
  the mobile browser bar) with inner scroll; full-screen sheets on phones are fine.
- Respect safe areas on notched phones for fixed headers/footers
  (`env(safe-area-inset-bottom)`).

**Touch and input**
- Touch targets at least **44 × 44 px** (padding counts), with space between them.
- Anything that works on hover (menus, tooltips, actions on row hover) also works by tap and
  keyboard focus.
- Form inputs use `font-size` ≥ 16 px on mobile (smaller makes iOS Safari zoom in), the right
  `type` / `inputMode` / `autoComplete`, and one column on phones.

**Text and zoom**
- Font sizes in `rem`; the page still works at 200 % browser zoom and with a larger default
  font size.
- Check portrait and landscape on phones when the layout depends on height (full-height
  sections, sticky elements).

## How to verify

1. **Overflow check** in Playwright for every page the change touches (add it to the e2e suite
   when the project has one):

   ```ts
   for (const [width, height] of [[320, 640], [375, 812], [768, 1024], [1024, 768], [1440, 900]]) {
     await page.setViewportSize({ width, height });
     await page.goto(url);
     const overflow = await page.evaluate(
       () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
     );
     expect(overflow, `horizontal scroll at ${width}px`).toBeLessThanOrEqual(0);
   }
   ```

2. **Look at it**: take screenshots at 375, 768 and 1440 and open them
   (`npx playwright screenshot --viewport-size=375,812 --full-page <url> /tmp/<page>-375.png`).
   Check for overlap, cut-off text, cramped or oversized elements, and that the navigation and
   any modal work.
3. **Report** per page and width: `passed` or the problem with a screenshot path. A width you
   could not check is `Not run`, never assumed fine.
