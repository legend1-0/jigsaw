import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RoomController } from './controller.js';
import { Avatar } from '../components/Avatar.jsx';
import { Icon } from '../components/Icon.jsx';
import { extendRoom, naira, roomStatus } from '../lib/api.js';
import { getAvatar, getName, playerId, setAvatar as saveAvatar, setName } from '../lib/identity.js';
import { DEFAULT_AVATAR, HAIRS, SKINS } from '../components/Avatar.jsx';
import { ChatSheet } from './ChatSheet.jsx';
import { EndSheet } from './EndSheet.jsx';

const fmt = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

export function Room({ roomId, toast, navigate }) {
  const canvasRef = useRef(null);
  const [ctl, setCtl] = useState(null);
  const [needName, setNeedName] = useState(!getName());

  useEffect(() => {
    if (needName) return;
    const c = new RoomController({
      roomId,
      canvas: canvasRef.current,
      me: playerId(),
      name: getName(),
      avatar: getAvatar() || DEFAULT_AVATAR,
      onMoment: (text, who) => toast(text, who),
    });
    setCtl(c);
    window.__jigsaw = c; // handle for automated tests and debugging
    return () => c.destroy();
  }, [roomId, needName]);

  return (
    <div className="room">
      <canvas ref={canvasRef} className="board" />
      {needName ? <NamePrompt onDone={() => setNeedName(false)} /> : ctl && <RoomChrome ctl={ctl} roomId={roomId} toast={toast} navigate={navigate} />}
    </div>
  );
}

/** Friends who open an invite link: name + character in one quick card. */
function NamePrompt({ onDone }) {
  const [name, setNameState] = useState('');
  const [avatar, setAv] = useState(getAvatar() || DEFAULT_AVATAR);
  return (
    <div className="overlay">
      <form
        className="card sheet-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          setName(name);
          saveAvatar(avatar);
          onDone();
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Avatar avatar={avatar} size={64} ring color="#5B5BD6" label="Your character" />
          <div>
            <h2 style={{ fontSize: 24, fontWeight: 800 }}>You're invited</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 14 }}>Pick your look and join the table.</p>
          </div>
        </div>
        <input className="input" autoFocus value={name} maxLength={24} onChange={(e) => setNameState(e.target.value)} placeholder="Your name" aria-label="Your name" style={{ marginTop: 16 }} />
        <div className="swatches" role="radiogroup" aria-label="Skin tone" style={{ marginTop: 14 }}>
          {SKINS.map((sk) => (
            <button key={sk.value} type="button" role="radio" aria-checked={avatar.skin === sk.value} aria-label={sk.label} className={avatar.skin === sk.value ? 'swatch on' : 'swatch'} style={{ background: sk.value, width: 40, height: 40 }} onClick={() => setAv({ ...avatar, skin: sk.value })} />
          ))}
        </div>
        <div className="hair-row" role="radiogroup" aria-label="Hair" style={{ marginTop: 10 }}>
          {HAIRS.map((h) => (
            <button key={h.value} type="button" role="radio" aria-checked={avatar.hair === h.value} aria-label={h.label} className={avatar.hair === h.value ? 'hair on' : 'hair'} style={{ width: 52, height: 52 }} onClick={() => setAv({ ...avatar, hair: h.value })}>
              <Avatar avatar={{ ...avatar, hair: h.value }} size={38} color="#5B5BD6" label={h.label} />
            </button>
          ))}
        </div>
        <button className="btn btn-primary btn-block" disabled={!name.trim()} style={{ marginTop: 16 }}>
          Join the puzzle
        </button>
      </form>
    </div>
  );
}

function RoomChrome({ ctl, roomId, toast, navigate }) {
  const s = useSyncExternalStore(ctl.subscribe, ctl.getSnapshot);
  const [chatOpen, setChatOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [endHidden, setEndHidden] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => ctl.setChatOpen(chatOpen), [chatOpen]);
  useEffect(() => {
    if (s.voice.error) toast(s.voice.error);
  }, [s.voice.error]);

  // Back from paying for an extra hour: ask our server (which asks Bachs) until it lands.
  useEffect(() => {
    if (!new URLSearchParams(location.search).get('ext')) return;
    history.replaceState(null, '', location.pathname);
    toast('Confirming your extra hour…');
    let stop = false;
    (async () => {
      for (let i = 0; i < 60 && !stop; i++) {
        await roomStatus(roomId).catch(() => null); // triggers the server's check with Bachs
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    return () => (stop = true);
  }, []);

  const me = ctl.me;
  const inVoice = new Map(s.voicePeers.map((v) => [v.id, v]));
  const t = s.timer;
  const left = t?.startedAt ? t.expiresAt - (now + s.clockOffset) : null;
  const low = left !== null && left < 10 * 60_000;
  const canExtend = !s.end && low && left > 0 && t.totalMinutes + 60 <= t.maxMinutes;
  const seats = Math.max(0, 4 - s.players.length);

  const invite = async () => {
    const url = `${location.origin}/r/${roomId}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Solve a puzzle with me', text: 'Join my jigsaw. We solve it together, live.', url });
      else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        toast('Invite link copied');
      } else prompt('Copy this link', url);
    } catch {}
  };

  const joinVoice = async () => {
    try {
      await ctl.joinVoice();
      toast('In the same room as a friend? Use earphones to avoid echo.');
    } catch (err) {
      toast(err?.name === 'NotAllowedError' ? 'Microphone blocked. Allow it in your browser settings.' : err.message || 'Could not start voice');
    }
  };

  const extend = async () => {
    try {
      const r = await extendRoom(roomId);
      if (r.checkoutUrl) location.href = r.checkoutUrl;
    } catch (err) {
      toast(err.message);
    }
  };

  return (
    <>
      <header className="room-top">
        <div className="presence">
          {s.players.map((p) => {
            const v = inVoice.get(p.id);
            return (
              <span key={p.id} className={p.connected === false ? 'seat away' : 'seat'} title={p.name}>
                <Avatar avatar={p.avatar} color={p.color} size={38} ring talking={!!v && !v.muted} muted={!!v && v.muted} label={`${p.name}${p.id === me ? ' (you)' : ''}${v ? (v.muted ? ', muted' : ', on voice') : ''}`} />
              </span>
            );
          })}
          {seats > 0 && (
            <button type="button" className="seat-invite" onClick={invite} aria-label="Invite a friend">
              <Icon name="plus" size={18} stroke={2.4} />
            </button>
          )}
        </div>
        <div className={low ? 'clock low' : 'clock'} aria-live="off">
          <Icon name="clock" size={15} stroke={2.4} />
          {t?.expired ? "Time's up" : left !== null ? fmt(left) : 'Waiting'}
        </div>
      </header>

      {!s.connected && s.phase !== 'fatal' && s.phase !== 'connecting' && <div className="banner">Reconnecting…</div>}
      {t && !t.startedAt && !t.expired && s.phase === 'ready' && (
        <div className="hint-pill">
          The clock starts when a friend joins.{' '}
          <button type="button" className="link-btn" onClick={invite}>
            Invite
          </button>
        </div>
      )}

      {canExtend && (
        <div className="extend-bar">
          <span>{Math.ceil(left / 60_000)} min left. Add an hour?</span>
          <button type="button" className="btn btn-primary" style={{ minHeight: 44, fontSize: 16 }} onClick={extend}>
            +1 hour · {naira(100)}
          </button>
        </div>
      )}

      <nav className="dock" aria-label="Room controls">
        <button type="button" className="btn btn-icon dock-btn" onClick={() => ctl.fit()} aria-label="Fit the whole table">
          <Icon name="fit" />
        </button>
        <button type="button" className="btn btn-icon dock-btn" onClick={() => setChatOpen((o) => !o)} aria-label={`Chat${s.unread ? `, ${s.unread} unread` : ''}`} aria-expanded={chatOpen}>
          <Icon name="chat" />
          {s.unread > 0 && <span className="badge">{s.unread}</span>}
        </button>
        {s.voice.inCall ? (
          <>
            <button type="button" className={s.voice.muted ? 'btn voice-btn muted' : 'btn btn-primary voice-btn'} onClick={() => ctl.toggleMute()} aria-pressed={!s.voice.muted}>
              <Icon name={s.voice.muted ? 'micOff' : 'mic'} size={18} />
              {s.voice.muted ? 'Muted' : 'On voice'}
            </button>
            <button type="button" className="btn btn-icon dock-btn" onClick={() => ctl.leaveVoice()} aria-label="Leave voice">
              <Icon name="phoneOff" size={18} />
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary voice-btn" onClick={joinVoice}>
            <Icon name="mic" size={18} /> Join voice
          </button>
        )}
        <div className="progress-count">
          <b>
            {s.progress.joined}
            <span>/{s.progress.total}</span>
          </b>
          <small>joined</small>
        </div>
      </nav>

      {chatOpen && <ChatSheet ctl={ctl} chat={s.chat} players={s.players} me={me} onClose={() => setChatOpen(false)} />}

      {(s.phase === 'connecting' || s.phase === 'loading') && (
        <div className="overlay soft">
          <div className="loader" />
          <p className="muted">{s.phase === 'connecting' ? 'Joining the room…' : 'Cutting the pieces…'}</p>
        </div>
      )}
      {s.phase === 'fatal' && (
        <div className="overlay">
          <div className="card sheet-card">
            <h2 style={{ fontSize: 24, fontWeight: 800 }}>Can't open this room</h2>
            <p className="muted">{s.fatal}</p>
            <button type="button" className="btn btn-primary btn-block" onClick={() => navigate('/')}>
              Make your own puzzle
            </button>
          </div>
        </div>
      )}
      {s.end && !endHidden && <EndSheet ctl={ctl} s={s} onClose={() => setEndHidden(true)} navigate={navigate} toast={toast} />}
    </>
  );
}
