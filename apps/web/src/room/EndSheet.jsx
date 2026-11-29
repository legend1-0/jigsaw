import { useEffect, useState } from 'react';
import { Avatar } from '../components/Avatar.jsx';
import { Icon, Logo } from '../components/Icon.jsx';
import { downloadBlob, pictureBlob, shareCardBlob, shareOrDownload } from './finish.js';
import { proceduralImage } from './controller.js';

/** "You did it" (completed) or "Time's up" (expired): picture, people, share. */
export function EndSheet({ ctl, s, onClose, navigate, toast }) {
  const [img, setImg] = useState(null);
  const [blob, setBlob] = useState(null);
  const done = s.end === 'completed';
  const minutes = s.timer?.startedAt ? Math.max(1, Math.round((ctl.serverNow() - s.timer.startedAt) / 60000)) : null;
  const ranked = [...s.players].sort((a, b) => (s.contrib[b.id] || 0) - (s.contrib[a.id] || 0));

  useEffect(() => {
    let url;
    pictureBlob(s.config, s.crop, proceduralImage).then((b) => {
      setBlob(b);
      url = URL.createObjectURL(b);
      setImg(url);
    });
    return () => url && URL.revokeObjectURL(url);
  }, []);

  const share = async () => {
    const card = await shareCardBlob({ config: s.config, crop: s.crop, pieces: s.count, minutes: minutes || 1, names: s.players.map((p) => p.name), fallback: proceduralImage });
    const r = await shareOrDownload(card, 'we-finished.png', 'We finished our jigsaw together!');
    if (r === 'downloaded') toast('Card saved. Post it to your Status!');
  };

  return (
    <div className="overlay end">
      <div className="end-wrap">
        <div className="eyebrow">
          <Logo size={18} /> {done ? 'Puzzle complete' : 'Room ended'}
        </div>
        <h1 className="hero-title" style={{ fontSize: 44 }}>{done ? 'You did it.' : "Time's up."}</h1>
        <p className="lede" style={{ marginTop: 8 }}>
          {done ? `${s.count} pieces${minutes ? ` in ${minutes} minute${minutes === 1 ? '' : 's'}` : ''}, together.` : 'Here is your picture to keep.'}
        </p>
        <div className={done ? 'card end-photo sweep' : 'card end-photo'}>{img ? <img src={img} alt="The finished picture" /> : <div className="end-photo-ph" />}</div>

        {done && (
          <div className="contrib">
            {ranked.map((p) => (
              <div key={p.id} className="contrib-row">
                <Avatar avatar={p.avatar} color={p.color} size={34} ring label={p.name} />
                <span className="contrib-name">{p.id === ctl.me ? `${p.name} (you)` : p.name}</span>
                <span className="muted" style={{ fontSize: 14 }}>
                  <b>{s.contrib[p.id] || 0}</b> pieces
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="end-actions">
          {done && (
            <button type="button" className="btn btn-primary btn-block" onClick={share}>
              <Icon name="share" /> Share to Status
            </button>
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" className="btn" style={{ flex: 1 }} disabled={!blob} onClick={() => downloadBlob(blob, 'jigsaw.jpg')}>
              Save picture
            </button>
            <button type="button" className="btn" style={{ flex: 1 }} onClick={() => navigate('/')}>
              New puzzle
            </button>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Keep looking
          </button>
        </div>
      </div>
    </div>
  );
}
