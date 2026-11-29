# osuLiveTrack Visual Design System

This specification documents the visual system implemented across the **osuLiveTrack** Setup Dashboard (`/`) and Streamlabs/OBS Browser Source overlays (`/overlay/tracker` and preset routes).

---

## 1. Visual Philosophy & `vidoxlabs` Default Theme

- **Transparent canvas:** `html, body { background: transparent; overflow: hidden; user-select: none; }` ensures clean compositing inside Streamlabs Desktop and OBS Studio with **Custom CSS** left empty.
- **Scene frame clearance:** `#olt-root` renders at exact `W × H` (`462 × 540` default `slot`, `462 × 256` `slot-compact`) with `12px` inner padding so rounded scene frame layers never clip panel corners.
- **Dark-navy / near-black surfaces:** `#0A0A12` primary, `#0F1020` secondary, `#17182B` tertiary, hairline `rgba(255, 255, 255, 0.12)` borders, and violet-to-cyan gradient accents (`#8B5CF6 → #06B6D4`).
- **Self-hosted typography:** `Inter` for UI labels/titles and `JetBrains Mono` (`font-variant-numeric: tabular-nums`) for all numeric metrics, served locally from `web/fonts/` (SIL Open Font License 1.1 in `web/fonts/OFL-Inter.txt` and `web/fonts/OFL-JetBrainsMono.txt`) with `font-display: swap` and zero external font CDN calls.
- **Status & Demo pill copy:** Full-width layouts (`slot`, `wide`) show `Demo data — run setup to go live` when running unconfigured; compact layouts (`slot-compact`, `compact`, `minimal`) use compact `DEMO` so cards never overflow.

---

## 2. Semantic CSS Tokens (`web/tokens.css`)

| Token | Default (`vidoxlabs`) | Role |
| --- | --- | --- |
| `--olt-bg-primary` | `#0a0a12` | Primary panel surface |
| `--olt-bg-secondary` | `#0f1020` | Secondary solid fallback |
| `--olt-bg-tertiary` | `#17182b` | Mod chips, metric cells, pills |
| `--olt-border-hairline` | `rgba(255, 255, 255, 0.12)` | Crisp 1px panel border |
| `--olt-text-primary` | `#ffffff` | Headings, `#rank`, beatmap titles |
| `--olt-text-secondary` | `#a1a1aa` | Metadata, axis labels, kickers |
| `--olt-accent` | `#8b5cf6` | Active Today bar, primary accent |
| `--olt-accent-2` | `#06b6d4` | Gradient pair & info highlights |
| `--olt-success` | `#10b981` | Rank/PP gains, `PLAYING` status |
| `--olt-warning` | `#f59e0b` | `BROWSING`, `DEMO`, `STALE` chip |
| `--olt-error` | `#f43f5e` | Rank drop, fail grade, `RECONNECTING…` chip |
| `--olt-info` | `#06b6d4` | `RESULTS`, `S` grade highlight |
| `--olt-radius` | `16px` | Configurable (`0..32px`) via `radius=` |
| `--olt-opacity` | `0.88` | Configurable (`0..1`) via `opacity=` |

### Theme Presets
- `vidoxlabs` (default): `#0A0A12`–`#0F1020`, `#8B5CF6 → #06B6D4` gradient, crystal glass blur (`glass=1`).
- `dark-glass`: Neutral `#0A0A0E` / `#12121A` dark glass variant.
- `osu-pink`: `#FF66AA → #8B5CF6` accent pair on dark `#0D0910` glass.
- `minimal-transparent`: Low-alpha panels with subtle text drop-shadows for bare overlays.

---

## 3. Container-Query Responsive Layouts (`web/overlay.css`)

Layouts use `container-type: size` on `#olt-root` and `@container` queries rather than viewport units (`vw`/`vh`). Width bounds are `240..1920`, height bounds are `48..1080`:

- **`layout=slot` (`462×540`, Primary No-Handcam):** Vertical stack of Now Playing, Live/What-If PP, Session & Last Play, and Rolling Rank Bar Graph.
- **`layout=slot-compact` (`462×256`, Primary Handcam):** Two-column grid (Now Playing full-width top; Rank Graph + Session side-by-side bottom) tailored for with-cam scenes.
- **`layout=wide` (`640×200`, Legacy/Optional):** Two-column horizontal bar (Now Playing + Session left, Rank Graph spanning right).
- **`layout=compact` (`360×120`, Legacy/Optional):** Single Now Playing card.
- **`layout=minimal` (`360×56`, Legacy/Optional):** One-line ticker (`#rank` with sign-colored delta, map title, span).

---

## 4. Animations, Keepalive Heartbeats & Accessibility

- **GPU-friendly transitions:** Number tweening via `requestAnimationFrame` (capped by `fps=10..60`), brief green/red delta flashes, combo milestone pulses, and smooth rank bar height transitions (`cubic-bezier(0.16, 1, 0.3, 1)`).
- **Resilient SSE connection & watchdog:** Both live and demo SSE streams emit named `event: ping` heartbeats every 15s (configurable via `keepaliveMs` / `OLT_KEEPALIVE_MS`). The client resets its 35s watchdog (`watchdogMs` override supported) on every `state` or `ping` event so idle overlays stay bright, dimming (`0.72` opacity) with `RECONNECTING…` / `STALE` only when the server actually stops.
- **Accessibility fallbacks:** `@media (prefers-reduced-motion: reduce)` disables all animations/transitions; `@media (prefers-reduced-transparency: reduce)` and `@media (prefers-contrast: more)` switch panels to solid `--olt-bg-secondary` with zero backdrop blur.
