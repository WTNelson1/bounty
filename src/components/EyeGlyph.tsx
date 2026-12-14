/**
 * Shared-with-Claude state, as a hairline eye: open when the idea is in the
 * connector's projection, struck through when it is held back.
 *
 * An inline SVG rather than a codepoint for the same reason as `LinkGlyph` —
 * 👁 renders as emoji and can't inherit `currentColor`, so it would stay grey
 * while the rest of the row lights up.
 */
export default function EyeGlyph({ hidden = false, size = 15 }: { hidden?: boolean; size?: number }) {
  return (
    <svg
      className="eye-glyph"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
        <path d="M1.8 12s3.7-5.6 10.2-5.6S22.2 12 22.2 12s-3.7 5.6-10.2 5.6S1.8 12 1.8 12Z" />
        <circle cx="12" cy="12" r="2.4" />
        {hidden && <path d="M4 20 20 4" />}
      </g>
    </svg>
  )
}
