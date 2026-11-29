import { useState } from 'react';
import { StepHeader } from '../components/StepHeader.jsx';
import { Icon } from '../components/Icon.jsx';
import { createTestRoom } from '../lib/api.js';
import { playerId } from '../lib/identity.js';

const PLAYER_COLORS = ['#0F9D94', '#5B5BD6', '#9C36B5'];

/** Step 1: the hero moment. Pick the photo that becomes the puzzle. */
export function StepPhoto({ onPick, error, navigate }) {
  const [joinOpen, setJoinOpen] = useState(false);
  const [link, setLink] = useState('');
  const [joinError, setJoinError] = useState('');

  const join = (e) => {
    e.preventDefault();
    const m = link.trim().match(/\/r\/([\w-]{6,40})/) || link.trim().match(/^([\w-]{6,40})$/);
    if (!m) return setJoinError('Paste the invite link your friend sent you.');
    navigate(`/r/${m[1]}`);
  };

  const testRoom = async () => {
    const j = await createTestRoom({ target: 100, playerId: playerId() });
    navigate(`/r/${j.roomId}`);
  };

  return (
    <>
      <StepHeader step={1} />
      <div style={{ marginTop: 26 }}>
        <h1 className="hero-title">
          Turn a moment
          <br />
          into a puzzle.
        </h1>
        <p className="lede">Pick a photo. Your people solve it with you, live, wherever they are.</p>
      </div>

      <div className="photo-stack" aria-hidden="true">
        <div className="photo-stack-back b1" />
        <div className="photo-stack-back b2" />
        <div className="photo-stack-front">
          <img src="/sample.webp" alt="" width="900" height="600" />
          <svg viewBox="0 0 300 200" preserveAspectRatio="none" className="cut-lines">
            <path d="M100 0 C96 30 112 36 100 66 M200 0 C204 30 188 36 200 66 M0 66 C30 70 36 54 66 66 C96 78 104 58 134 66 C164 74 170 56 200 66 C230 76 236 58 266 66 L300 66 M100 66 C96 100 112 104 100 134 M200 66 C204 100 188 104 200 134 M0 134 C30 138 36 122 66 134 C96 146 104 126 134 134 C164 142 170 124 200 134 C230 144 236 126 266 134 L300 134 M100 134 C96 168 112 172 100 200 M200 134 C204 168 188 172 200 200" />
          </svg>
        </div>
        <div className="players-pill">
          <span style={{ display: 'flex' }}>
            {PLAYER_COLORS.map((c, i) => (
              <span key={c} style={{ width: 24, height: 24, borderRadius: '50%', background: c, border: '2px solid #fff', marginLeft: i ? -8 : 0 }} />
            ))}
          </span>
          Up to 4 players · voice + chat
        </div>
      </div>

      {error && (
        <p className="error-text" role="alert">
          <Icon name="alert" size={18} /> {error}
        </p>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label className="btn btn-primary btn-block">
          <Icon name="image" size={22} />
          Choose a photo
          <input type="file" accept="image/*" hidden onChange={(e) => e.target.files[0] && onPick(e.target.files[0])} />
        </label>
        {!joinOpen ? (
          <button type="button" className="btn btn-block" onClick={() => setJoinOpen(true)}>
            Join a friend's room
          </button>
        ) : (
          <form onSubmit={join} style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              autoFocus
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="Paste the invite link"
              aria-label="Invite link"
              style={{ flex: 1 }}
            />
            <button type="submit" className="btn">
              Join
            </button>
          </form>
        )}
        {joinError && <p className="error-text">{joinError}</p>}
        <button type="button" className="btn btn-ghost" onClick={testRoom} style={{ minHeight: 36, fontSize: 14 }}>
          No photo? Try a free test room
        </button>
      </div>
    </>
  );
}
