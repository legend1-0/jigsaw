// Create a puzzle as an experience, not a form (DESIGN.md): four full-screen
// steps that flow into each other: photo → challenge → character → ready.

import { useEffect, useState } from 'react';
import { allowedTiers } from '../../../../packages/engine/src/index.js';
import { getConfig } from '../lib/api.js';
import { getAvatar, getName } from '../lib/identity.js';
import { DEFAULT_AVATAR } from '../components/Avatar.jsx';
import { randomSeed, shrinkPhoto } from './photo.js';
import { StepPhoto } from './StepPhoto.jsx';
import { StepChallenge } from './StepChallenge.jsx';
import { StepCharacter } from './StepCharacter.jsx';
import { StepReady } from './StepReady.jsx';

const TIERS = [50, 100, 150, 200, 300, 500];

export function CreateFlow({ navigate, toast }) {
  const [config, setConfig] = useState(null);
  const [configError, setConfigError] = useState(false);
  const [step, setStep] = useState(1);
  const [dir, setDir] = useState('enter');
  const [photo, setPhoto] = useState(null);
  const [tiers, setTiers] = useState([]);
  const [tier, setTier] = useState(100);
  const [seed, setSeed] = useState(randomSeed);
  const [name, setNameState] = useState(getName());
  const [avatar, setAvatarState] = useState(getAvatar() || DEFAULT_AVATAR);
  const [photoError, setPhotoError] = useState('');

  useEffect(() => {
    getConfig().then(setConfig).catch(() => setConfigError(true));
    if (new URLSearchParams(location.search).get('cancelled')) toast('Payment cancelled. Nothing was charged.');
  }, []);

  const go = (n) => {
    setDir(n > step ? 'enter' : 'back');
    setStep(n);
    window.scrollTo(0, 0);
  };

  async function pickPhoto(file) {
    setPhotoError('');
    let p;
    try {
      p = await shrinkPhoto(file);
    } catch {
      return setPhotoError('Could not open that photo. Try another one.');
    }
    const allowed = allowedTiers(p.w, p.h, TIERS);
    if (!allowed.length) return setPhotoError('That photo is too small for a puzzle. Pick a bigger one.');
    if (photo) URL.revokeObjectURL(photo.url);
    setPhoto(p);
    setTiers(allowed);
    setTier(allowed.includes(tier) ? tier : allowed.includes(100) ? 100 : allowed[allowed.length - 1]);
    setSeed(randomSeed());
    if (allowed.length < TIERS.length) toast(`This photo can make up to ${allowed.at(-1)} pieces`);
    go(2);
  }

  const cls = dir === 'enter' ? 'step-enter' : 'step-back';
  return (
    <div className="screen" key={step}>
      <div className={cls} style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
        {step === 1 && <StepPhoto onPick={pickPhoto} error={photoError || (configError ? 'Cannot reach the server. Check your connection and reload.' : '')} navigate={navigate} />}
        {step === 2 && photo && (
          <StepChallenge
            photo={photo}
            tiers={tiers}
            tier={tier}
            setTier={setTier}
            seed={seed}
            reshape={() => setSeed(randomSeed())}
            prices={config?.prices || {}}
            onBack={() => go(1)}
            onNext={() => go(3)}
          />
        )}
        {step === 3 && (
          <StepCharacter
            name={name}
            setName={setNameState}
            avatar={avatar}
            setAvatar={setAvatarState}
            onBack={() => go(2)}
            onNext={() => go(4)}
          />
        )}
        {step === 4 && photo && (
          <StepReady
            photo={photo}
            tier={tier}
            seed={seed}
            name={name}
            avatar={avatar}
            config={config}
            onBack={() => go(3)}
            navigate={navigate}
          />
        )}
      </div>
    </div>
  );
}
