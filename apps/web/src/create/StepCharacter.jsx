import { Avatar, HAIRS, SKINS } from '../components/Avatar.jsx';
import { StepHeader } from '../components/StepHeader.jsx';
import { Icon } from '../components/Icon.jsx';
import { setAvatar as saveAvatar, setName as saveName } from '../lib/identity.js';

/** Step 3: your character at the table (our own Bitmoji-style maker). */
export function StepCharacter({ name, setName, avatar, setAvatar, onBack, onNext }) {
  const pick = (patch) => setAvatar({ ...avatar, ...patch });
  const surprise = () =>
    setAvatar({
      skin: SKINS[Math.floor(Math.random() * SKINS.length)].value,
      hair: HAIRS[Math.floor(Math.random() * HAIRS.length)].value,
    });
  const next = () => {
    saveName(name);
    saveAvatar(avatar);
    onNext();
  };

  return (
    <>
      <StepHeader step={3} onBack={onBack} />
      <h1 className="screen-title">
        This is you
        <br />
        at the table.
      </h1>

      <div className="card character-stage">
        <Avatar avatar={avatar} size={136} ring color="#0F9D94" label={`${name || 'Your'} character`} />
        <button type="button" className="btn btn-icon surprise" onClick={surprise} aria-label="Surprise me">
          <Icon name="dice" />
        </button>
      </div>

      <label className="field">
        <span className="label">Your name</span>
        <input className="input" value={name} maxLength={24} autoComplete="nickname" placeholder="What should friends call you?" onChange={(e) => setName(e.target.value)} />
      </label>

      <div className="label" style={{ marginTop: 16 }}>Skin</div>
      <div className="swatches" role="radiogroup" aria-label="Skin tone">
        {SKINS.map((s) => (
          <button
            key={s.value}
            type="button"
            role="radio"
            aria-checked={avatar.skin === s.value}
            aria-label={s.label}
            className={avatar.skin === s.value ? 'swatch on' : 'swatch'}
            style={{ background: s.value }}
            onClick={() => pick({ skin: s.value })}
          />
        ))}
      </div>

      <div className="label" style={{ marginTop: 16 }}>Hair</div>
      <div className="hair-row" role="radiogroup" aria-label="Hair">
        {HAIRS.map((h) => (
          <button
            key={h.value}
            type="button"
            role="radio"
            aria-checked={avatar.hair === h.value}
            aria-label={h.label}
            className={avatar.hair === h.value ? 'hair on' : 'hair'}
            onClick={() => pick({ hair: h.value })}
          >
            <Avatar avatar={{ ...avatar, hair: h.value }} size={44} color="#0F9D94" label={h.label} />
          </button>
        ))}
      </div>

      <div className="grow" />
      <button type="button" className="btn btn-primary btn-block" onClick={next} disabled={!name.trim()} style={{ marginTop: 16 }}>
        {name.trim() ? 'Looks like me' : 'Add your name'}
      </button>
    </>
  );
}
