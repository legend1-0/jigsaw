import { useRef, useState } from 'react';
import { Avatar } from '../components/Avatar.jsx';
import { StepHeader } from '../components/StepHeader.jsx';
import { Icon } from '../components/Icon.jsx';
import { createRoom, naira, uploadPhoto } from '../lib/api.js';
import { playerId } from '../lib/identity.js';
import { playTime, TIER_INFO } from './photo.js';

/** Step 4: the ready moment, then pay (or a free room when payments are off). */
export function StepReady({ photo, tier, seed, name, avatar, config, onBack, navigate }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const uploaded = useRef(null);
  const price = config?.prices?.[tier];
  const paid = !!config?.payments;

  async function go() {
    setError('');
    try {
      if (!uploaded.current) {
        setBusy('Uploading photo…');
        uploaded.current = await uploadPhoto(photo.blob);
      }
      setBusy(paid ? 'Opening payment…' : 'Creating room…');
      const r = await createRoom({ uploadId: uploaded.current.uploadId, tier, seed, playerId: playerId(), returnOrigin: location.origin });
      if (r.free) return navigate(`/r/${r.roomId}`);
      try {
        localStorage.setItem('jigsaw.pending', r.roomId);
      } catch {}
      location.href = r.checkoutUrl; // Bachs hosted checkout
    } catch (err) {
      setError(err.message || 'Something went wrong. Try again.');
      setBusy('');
    }
  }

  return (
    <>
      <StepHeader step={4} onBack={busy ? undefined : onBack} />
      <h1 className="screen-title">
        Your puzzle
        <br />
        is ready.
      </h1>

      <div className="card ready-card">
        <div className="ready-photo">
          <img src={photo.url} alt="Your photo" />
          <span className="badge-dark">
            {tier} pieces · {TIER_INFO[tier].label}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 6px 4px' }}>
          <Avatar avatar={avatar} size={42} ring color="#0F9D94" label={`${name}'s character`} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700 }}>Hosted by {name}</div>
            <div className="muted" style={{ fontSize: 13 }}>
              {playTime(tier)} of play, starting when a friend joins
            </div>
          </div>
        </div>
      </div>

      <div className="facts">
        <div>
          <b>4</b>
          <span>players max</span>
        </div>
        <div>
          <b>Voice</b>
          <span>and chat</span>
        </div>
        <div>
          <b>+1h</b>
          <span>for {naira(100)}</span>
        </div>
      </div>

      {error && (
        <p className="error-text" role="alert" style={{ marginTop: 12 }}>
          <Icon name="alert" size={18} /> {error}
        </p>
      )}

      <div className="grow" />
      <button type="button" className="btn btn-primary btn-block" onClick={go} disabled={!!busy || !config} style={{ marginTop: 16 }}>
        {busy || (
          <>
            {paid && <Icon name="lock" />}
            {paid ? `Pay ${naira(price)} and open room` : 'Create room (free test)'}
          </>
        )}
      </button>
      <p className="muted" style={{ textAlign: 'center', fontSize: 13, margin: '10px 0 0' }}>
        {paid ? 'Secure checkout by Bachs · card or bank transfer' : 'Payments are off on this server: rooms are free'}
      </p>
    </>
  );
}
