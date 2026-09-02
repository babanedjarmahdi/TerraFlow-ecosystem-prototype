# TerraFlow Gallery — Design System

The gallery uses the TerraFlow family's **dark, minimal, premium** language
(Linear / Vercel / Raycast DNA) with RTL Arabic. It intentionally matches the
TerraFlow Engine so all TerraFlow products feel like one brand.

## Logo — "the flow mark"

A rounded-square tile containing an abstract flow arrow (a chevron head with a tail),
gradiented cyan→blue. It reads as **forward motion / a pipeline** and is shared (with a
"Gallery" lock-up) across TerraFlow products.

```
┌─────────┐
│  ┌────┐ │     <rect>  rounded tile, cyan→blue gradient stroke
│  │    │ │     <path>  vertical stem (data in)
│  │ ├─│ │     <path>  horizontal head (flow) into a chevron arrow
│  │  │  │
│  └────┘ │
└─────────┘
```

The SVG lives inline (a `<logo-mark>` element) so no binary assets are needed.

## Color palette

| Token | Value | Usage |
|---|---|---|
| `--bg` | `#0a0b0f` | App background |
| `--bg-soft` | `#0e1016` | Secondary background |
| `--bg-elevated` | `#12141c` | Modal / elevated surfaces |
| `--surface` | `rgba(255,255,255,0.028)` | Cards |
| `--surface-2` | `rgba(255,255,255,0.055)` | Raised cards |
| `--border` | `rgba(255,255,255,0.08)` | Hairlines |
| `--text` | `#f2f4f8` | Primary text |
| `--text-2` | `#a9b0bf` | Secondary text |
| `--text-3` | `#69707f` | Muted / disabled |
| `--accent` | `#22d3ee` | Cyan accent |
| `--accent-2` | `#3b82f6` | Blue accent |
| `--accent-grad` | `linear-gradient(135deg,#22d3ee,#3b82f6)` | Buttons, highlights, logo |
| `--success` | `#34d399` | Matched / ok |
| `--warning` | `#fbbf24` | Review / caution |
| `--error` | `#f87171` | Errors |

### Ambient background
Two soft radial glows — blue top-right, cyan bottom-left — over near-black, giving the
premium "lit" depth without clutter.

## Type & radii
- Font: Inter / system-ui primary; tabular overs (numbers) aligned.
- Radii: `--radius-lg 16px · --radius-md 12px · --radius-sm 8px`.
- Shadows: soft drop + optional cyan glow for the active state.

## Implementation
- CSS custom properties in `apps/web/public/style.css` (`:root`).
- The logo mark is a small inline SVG rendered in the header / login page.
- Keep everything declarative (CSS variables); no JS theme linkage needed for a
  single-theme internal tool.