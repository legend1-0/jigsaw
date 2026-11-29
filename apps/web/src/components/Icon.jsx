// Small stroke icons (inline SVG, no icon font download).
const PATHS = {
  back: <path d="M15 18l-6-6 6-6" />,
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <circle cx="9" cy="9" r="2" />
      <path d="M21 15l-5-5L5 21" />
    </>
  ),
  shuffle: (
    <>
      <path d="M16 3h5v5" />
      <path d="M4 20L21 3" />
      <path d="M21 16v5h-5" />
      <path d="M15 15l6 6" />
      <path d="M4 4l5 5" />
    </>
  ),
  dice: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" />
      <circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="11" width="16" height="10" rx="2.5" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  ),
  fit: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  chat: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  mic: (
    <>
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  micOff: (
    <>
      <path d="M3 3l18 18" />
      <path d="M9 5a3 3 0 0 1 6 0v6" />
      <path d="M19 11a7 7 0 0 1-11 5.7M12 18v3" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  clock: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 2M9 2h6" />
    </>
  ),
  share: (
    <>
      <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
      <path d="M16 6l-4-4-4 4M12 2v13" />
    </>
  ),
  x: <path d="M6 6l12 12M18 6L6 18" />,
  send: <path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16h.01" />
    </>
  ),
  phoneOff: <path d="M3 3l18 18M10.7 13.3a10 10 0 0 0 4 2.3l1.6-1.6a1.4 1.4 0 0 1 1.5-.3c1 .4 2 .6 3.2.7a1.4 1.4 0 0 1 1.3 1.4v3.2a1.4 1.4 0 0 1-1.5 1.4A19 19 0 0 1 4 6.5 1.4 1.4 0 0 1 5.4 5h3.2a1.4 1.4 0 0 1 1.4 1.3c.1 1.1.3 2.2.7 3.2a1.4 1.4 0 0 1-.3 1.5L9 12.4" />,
};

export function Icon({ name, size = 20, stroke = 2.2 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

export function Logo({ size = 26 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true">
      <path
        d="M3 6a3 3 0 0 1 3-3h4.5c.3 2.2 1.4 3.3 2.5 3.3S15.2 5.2 15.5 3H20a3 3 0 0 1 3 3v4.5c-2.2.3-3.3 1.4-3.3 2.5s1.1 2.2 3.3 2.5V20a3 3 0 0 1-3 3h-4.5c-.3-2.2-1.4-3.3-2.5-3.3s-2.2 1.1-2.5 3.3H6a3 3 0 0 1-3-3z"
        fill="var(--accent)"
      />
    </svg>
  );
}
