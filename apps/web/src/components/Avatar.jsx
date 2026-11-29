// Our own Bitmoji-style character (DESIGN.md). Pure SVG, a few hundred bytes
// per face, so it costs nothing on slow data and draws instantly.

export const SKINS = [
  { value: '#F1C27D', label: 'Light' },
  { value: '#C68642', label: 'Medium light' },
  { value: '#8D5524', label: 'Medium' },
  { value: '#6B3E26', label: 'Medium dark' },
  { value: '#3D2314', label: 'Dark' },
];
export const HAIRS = [
  { value: 'afro', label: 'Afro' },
  { value: 'lowcut', label: 'Low cut' },
  { value: 'locs', label: 'Locs' },
  { value: 'braids', label: 'Braids' },
  { value: 'wrap', label: 'Headwrap' },
];
export const DEFAULT_AVATAR = { skin: '#8D5524', hair: 'afro' };

const HAIR_PATHS = {
  afro: {
    back: 'M10 30 C8 12 22 4 32 6 C42 4 56 12 54 30 C54 38 50 42 48 44 L16 44 C14 42 10 38 10 30Z',
    front: 'M19 28 C20 20 26 17 32 17 C38 17 44 20 45 28 C40 24 36 23 32 23 C28 23 23 24 19 28Z',
  },
  lowcut: { front: 'M18.4 30 C18 19 24 15.5 32 15.5 C40 15.5 46 19 45.6 30 C43 25 38 23 32 23 C26 23 21 25 18.4 30Z' },
  locs: {
    back: 'M14 26 C14 14 22 10 32 10 C42 10 50 14 50 26 L52 52 C50 54 47 54 46 52 L45 40 L19 40 L18 52 C17 54 14 54 12 52 Z',
    front: 'M18 29 C19 19 25 15 32 15 C39 15 45 19 46 29 C42 23 37 21 32 21 C27 21 22 23 18 29Z',
  },
  braids: {
    back: 'M15 28 C15 15 23 11 32 11 C41 11 49 15 49 28 L50 58 L45 58 L44 40 L20 40 L19 58 L14 58 Z',
    front: 'M18 29 C19 19 25 15 32 15 C39 15 45 19 46 29 C42 23 37 21 32 21 C27 21 22 23 18 29Z',
  },
  wrap: {
    front: 'M14 26 C12 14 22 6 32 8 C40 4 54 8 52 22 C50 26 46 25 46 27 C42 22 37 21 32 21 C27 21 22 22 18 27 C17 26 15 27 14 26Z',
    knot: 'M44 10 C50 6 57 10 53 15 C49 18 44 15 44 10Z',
  },
};

// Soft background tint per player colour.
const TINT = { '#0F9D94': '#DDF1EF', '#5B5BD6': '#E5E5FA', '#9C36B5': '#F3E3F7', '#D39B00': '#FAF0D2' };

/**
 * @param {{avatar?: {skin:string, hair:string}, color?: string, size?: number, ring?: boolean,
 *          talking?: boolean, muted?: boolean, label?: string}} props
 */
export function Avatar({ avatar = DEFAULT_AVATAR, color = '#0F9D94', size = 44, ring = false, talking = false, muted = false, label }) {
  const hair = HAIR_PATHS[avatar.hair] || HAIR_PATHS.afro;
  const ringW = Math.max(2, Math.round(size / 18));
  const shadow = ring
    ? `0 0 0 ${ringW}px #fff, 0 0 0 ${ringW * 2}px ${color}${talking ? `, 0 0 0 ${ringW * 4}px ${color}40` : ''}`
    : '0 2px 6px rgba(20,22,28,0.12)';
  return (
    <span
      className={talking ? 'avatar talking' : 'avatar'}
      style={{ width: size, height: size, borderRadius: '50%', boxShadow: shadow, display: 'inline-block', position: 'relative', flex: 'none' }}
      role="img"
      aria-label={label || 'Player'}
    >
      <svg width={size} height={size} viewBox="0 0 64 64" style={{ display: 'block', borderRadius: '50%' }} aria-hidden="true">
        <circle cx="32" cy="32" r="32" fill={TINT[color] || '#EEF0F3'} />
        {hair.back && <path d={hair.back} fill="#15100C" />}
        <path d="M10 64 C11 54 19 50 32 50 C45 50 53 54 54 64Z" fill={color} />
        <rect x="27" y="43" width="10" height="9" rx="3" fill={avatar.skin} />
        <rect x="27" y="43" width="10" height="5" fill="#000" fillOpacity="0.12" />
        <circle cx="18.6" cy="34" r="3" fill={avatar.skin} />
        <circle cx="45.4" cy="34" r="3" fill={avatar.skin} />
        <ellipse cx="32" cy="33" rx="13.5" ry="15" fill={avatar.skin} />
        <path d={hair.front} fill={avatar.hair === 'wrap' ? color : '#15100C'} />
        {hair.knot && <path d={hair.knot} fill={color} />}
        <path d="M23.5 28.6 Q26.5 27 29 28.3 M35 28.3 Q37.5 27 40.5 28.6" stroke="#18110C" strokeWidth="1.4" fill="none" strokeLinecap="round" />
        <ellipse cx="26.6" cy="33" rx="1.8" ry="2.4" fill="#18110C" />
        <ellipse cx="37.4" cy="33" rx="1.8" ry="2.4" fill="#18110C" />
        <circle cx="27.2" cy="32.2" r="0.6" fill="#fff" />
        <circle cx="38" cy="32.2" r="0.6" fill="#fff" />
        <path d="M32 34.2 Q30.9 37 32.6 37.4" stroke="#000" strokeOpacity="0.25" strokeWidth="1" fill="none" strokeLinecap="round" />
        <circle cx="23.6" cy="38.2" r="2.2" fill="#E07A5F" fillOpacity="0.2" />
        <circle cx="40.4" cy="38.2" r="2.2" fill="#E07A5F" fillOpacity="0.2" />
        <path d="M27.6 39.6 Q32 43.6 36.4 39.6" stroke="#4A2414" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      </svg>
      {muted && (
        <span className="avatar-badge" aria-label="muted">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" aria-hidden="true"><path d="M3 3l18 18" /><path d="M9 5a3 3 0 0 1 6 0v6" /><path d="M19 11a7 7 0 0 1-11 5.7" /></svg>
        </span>
      )}
    </span>
  );
}
