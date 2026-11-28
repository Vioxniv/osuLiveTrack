# osuLiveTrack Visual Design System

This specification defines the visual language, semantic CSS tokens, double-bezel crystal glass surfaces, typography, chart legibility rules, and accessibility fallbacks used across the **osuLiveTrack** Setup Dashboard (`/`) and Streamlabs Browser Source overlays (`/overlay/*`).

---

## 1. Visual Philosophy

Stream overlays sit directly on top of busy rhythm-game visuals. They must read in a half-second glance at 720p/1080p stream compression without looking like a developer debug table:
- **Dark-first contrast polarity:** Deep near-black glass cores (`rgba(10, 10, 14, 0.85)`) with crisp hairline borders (`#27272A`) and white primary metrics (`#FFFFFF`).
- **Double-bezel crystal glass framing:** A translucent `20px` outer rim (`6px` padding) enclosing a `14px` dark inner core gives overlays depth against any game background.
- **No wasted vertical space:** Compact, modular layouts (`360px` baseline width) tailored for sidebars beneath a webcam or stacked independently.
- **Tabular numeric alignment:** Every rank, PP, accuracy, BPM, and delta uses `font-variant-numeric: tabular-nums` so numbers never jitter when updating live.

---

## 2. Semantic Design Tokens (`--olt-*`)

All stylesheets consume CSS custom properties under the `--olt-*` namespace:

### 2.1 Color Palette

| Token | Value | Role |
| --- | --- | --- |
| `--olt-bg-primary` | `#0A0A0E` | Primary dark surface / inner core base |
| `--olt-bg-secondary` | `#12121A` | Secondary solid card / fallback glass surface |
| `--olt-bg-tertiary` | `#1C1C24` | Elevated chips, mod badges, hover fills |
| `--olt-border-hairline` | `#27272A` | 1px structural dividers & card borders |
| `--olt-graph-axis` | `#80808A` | Chart baselines, subtle axis guides |
| `--olt-text-primary` | `#FFFFFF` | Primary headings, `#rank`, map title |
| `--olt-text-secondary` | `#A1A1AA` | Metadata, labels, timestamps |
| `--olt-accent-primary` | `#8B5CF6` | Primary accent (active Today bar, focus ring, primary CTA) |
| `--olt-accent-hover` | `#6D28D9` | Accent hover step |
| `--olt-accent-active` | `#5B21B6` | Accent pressed step |
| `--olt-accent-glow` | `rgba(124, 58, 237, 0.30)` | Ambient glow behind Today bar / focus aura |
| `--olt-status-success` | `#10B981` | Positive rank/PP delta, `PLAYING` status |
| `--olt-status-warning` | `#F59E0B` | `BROWSING` / `DEMO` / stale sync notice |
| `--olt-status-error` | `#F43F5E` | Rank drop, failed play badge, error state |
| `--olt-status-info` | `#06B6D4` | `RESULTS` status, `S`/`SS` highlight, telemetry |

#### Contrast Guardrails
- `--olt-accent-primary` (`#8B5CF6`) achieves **4.67:1** on `#0A0A0E` (passes WCAG AA for text), but drops below 4.5:1 on `#12121A` (4.40:1) and `#1C1C24` (4.00:1).
- **Rule:** Use `#8B5CF6` as text **only** on `#0A0A0E` primary surfaces. On `#12121A` and `#1C1C24` surfaces, use `#8B5CF6` strictly for **non-text graphic elements** (bars, active rings, borders, indicator dots — meeting the ≥ 3:1 graphics floor) and keep small text in `#FFFFFF` or `#A1A1AA`.

---

### 2.2 Double-Bezel Crystal Glass Effects

Used on the outer container of `/overlay/*` cards:

| Token | Value |
| --- | --- |
| `--olt-glass-surface` | `rgba(255, 255, 255, 0.035)` |
| `--olt-glass-surface-hover` | `rgba(255, 255, 255, 0.07)` |
| `--olt-glass-rim` | `rgba(255, 255, 255, 0.26)` |
| `--olt-glass-highlight` | `inset 0 1px 0 rgba(255, 255, 255, 0.32), inset 0 0 0 1px rgba(255, 255, 255, 0.03)` |
| `--olt-glass-sheen` | `linear-gradient(160deg, rgba(255, 255, 255, 0.12), rgba(255, 255, 255, 0) 35%)` |
| `--olt-glass-shadow` | `0 12px 30px rgba(0, 0, 0, 0.30)` |
| `--olt-glass-backdrop` | `blur(14px) brightness(0.5) saturate(150%)` |
| `--olt-glass-core` | `rgba(10, 10, 14, 0.85)` |

#### Concentric Geometry
- **Outer Shell:** `border-radius: 20px` (`--olt-radius-glass`), `padding: 6px` (`--olt-space-bezel`)
- **Inner Core:** `border-radius: 14px` (`--olt-radius-standard`) — mathematically concentric (`20px - 6px = 14px`)
- **Dashboard Controls & Inputs:** `border-radius: 10px` (`--olt-radius-control`), minimum `44px` (`2.75rem`) touch/click target height
- **Status Pills & Badges:** `border-radius: 9999px` (`--olt-radius-full`)

> **Browser Note:** Include literal `-webkit-backdrop-filter` and `backdrop-filter` declarations where needed rather than relying solely on `var(...)` inside `-webkit-backdrop-filter`, because WebKit/Chromium CEF variants can ignore custom properties inside prefixed backdrop filters.

---

### 2.3 Typography & Scale

| Token | Value |
| --- | --- |
| `--olt-font-sans` | `"Geist", ui-sans-serif, system-ui, -apple-system, sans-serif` |
| `--olt-font-mono` | `"Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace` |
| `--olt-size-xs` | `0.75rem` (12px) — micro-labels, axis ticks |
| `--olt-size-sm` | `0.875rem` (14px) — metadata, stats, session row |
| `--olt-size-md` | `1rem` (16px) — beatmap title, body |
| `--olt-size-xl` | `1.25rem` (20px) — section headings |
| `--olt-size-2xl` | `1.5rem` (24px) — standalone rank header |
| `--olt-size-3xl` | `1.875rem` (30px) — `/overlay/full` global rank hero |

- Numeric readouts (`#rank`, `pp`, `accuracy`, `combo`, `★`, `BPM`, `delta`) always apply `font-variant-numeric: tabular-nums`.

---

### 2.4 Spacing & Motion

| Token | Value | Usage |
| --- | --- | --- |
| `--olt-gap-dense` | `0.25rem` (4px) | Bar spacing, tight stat clusters |
| `--olt-gap-compact` | `0.5rem` (8px) | Inline icon + label pairs |
| `--olt-gap-comfortable` | `0.75rem` (12px) | Card internal row rhythm |
| `--olt-gap-spacious` | `1rem` (16px) | Section padding |
| `--olt-duration-fast` | `150ms` | Hover/focus feedback |
| `--olt-duration-normal` | `200ms` | Status pill & text updates |
| `--olt-duration-slow` | `300ms` | Rank bar height transitions |
| `--olt-duration-entrance` | `500ms` | Initial overlay fade-in |
| `--olt-easing-standard` | `cubic-bezier(0.16, 1, 0.3, 1)` | General UI transitions |
| `--olt-easing-spring` | `cubic-bezier(0.32, 0.72, 0, 1)` | Bar height growth & card state shifts |

---

## 3. Theme Presets

Selectable live from the Setup Dashboard or via `?theme=<preset>`:

1. **`dark-glass` (Default):** Uses the full `--olt-*` double-bezel crystal glass shell, `#8B5CF6` active rank bar, and `#10B981`/`#F43F5E` semantic deltas.
2. **`osu-pink`:** Keeps the same dark `#0A0A0E` crystal glass core and semantic status tokens, swapping `--olt-accent-primary` to `#FF66AA` (glow `rgba(255, 102, 170, 0.28)`) for classic osu! branding.
3. **`minimal-transparent`:** Removes the outer glass shell/backdrop blur and borders for streamers placing text/bars directly over a custom Streamlabs frame; adds subtle `0 2px 8px rgba(0, 0, 0, 0.75)` text contrast drop-shadows so labels stay readable on bright maps.

---

## 4. Rank Bar Graph Legibility Rules

- **Inverted height scale:** Lower rank number = taller bar (`28%` floor for worst rank in window, `100%` for best rank, `60%` when flat).
- **Value labels:**
  - **7-day view:** Show compact rank labels (e.g., `43.4k`, `42.2k` or exact `#980` below 10k) above every bar, and day-of-week (`Sun`..`Today`) below every bar.
  - **14-day view:** Auto-thin bar value labels to first, best, and `Today`; show every 2nd/3rd date tick to avoid collision.
  - **30-day view:** Show value labels only on peak/start/`Today`; show ~5 evenly spaced date ticks (`-30d`, `-21d`, `-14d`, `-7d`, `Today`).
- **Today bar emphasis:** Full-opacity `--olt-accent-primary` fill with subtle top highlight rim (`rgba(255, 255, 255, 0.35)`) and ambient glow; historical bars render at `0.45–0.60` opacity.

---

## 5. Accessibility & Reduced-Motion Fallbacks

Every overlay and dashboard stylesheet must include:
- **`@media (prefers-reduced-motion: reduce)`:** Disables bar height animations, card entrance fades, and live-dot pulses (`transition: none; animation: none;`).
- **`@media (prefers-reduced-transparency: reduce)` & `@media (prefers-contrast: more)` & `@supports not (backdrop-filter: blur(1px))`:** Replaces translucent backdrop-filtered shells with solid `--olt-bg-secondary` (`#12121A`) and crisp `1px` borders so overlays never degrade into unreadable gray mush.
- **Idle Collapse Option:** When `collapseWhenIdle: true` and `lazerRunning === false` (or `screenState === 'IDLE'`), the Now Playing card smoothly hides while Rank Graph and Session remain visible.
