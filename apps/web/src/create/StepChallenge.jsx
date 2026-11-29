import { useEffect, useMemo, useRef } from 'react';
import { generatePuzzle } from '../../../../packages/engine/src/index.js';
import { StepHeader } from '../components/StepHeader.jsx';
import { Icon } from '../components/Icon.jsx';
import { naira } from '../lib/api.js';
import { drawPreview, playTime, TIER_INFO } from './photo.js';

/** Step 2: difficulty cards (game-style), with the real cut pattern on the photo. */
export function StepChallenge({ photo, tiers, tier, setTier, seed, reshape, prices, onBack, onNext }) {
  const canvasRef = useRef(null);
  const puzzle = useMemo(() => generatePuzzle({ seed, imageW: photo.w, imageH: photo.h, target: tier }), [seed, photo, tier]);

  useEffect(() => {
    const draw = () => canvasRef.current && drawPreview(canvasRef.current, photo, puzzle);
    draw();
    addEventListener('resize', draw);
    return () => removeEventListener('resize', draw);
  }, [photo, puzzle]);

  return (
    <>
      <StepHeader step={2} onBack={onBack} />
      <h1 className="screen-title">How big a challenge?</h1>

      <div className="preview card">
        <canvas ref={canvasRef} aria-label={`Your photo cut into ${puzzle.count} pieces`} role="img" />
        <button type="button" className="chip-dark" onClick={reshape}>
          <Icon name="shuffle" size={16} stroke={2} /> New shapes
        </button>
      </div>

      <div className="tier-grid" role="radiogroup" aria-label="Number of pieces">
        {tiers.map((t) => {
          const info = TIER_INFO[t];
          const on = t === tier;
          return (
            <button key={t} type="button" role="radio" aria-checked={on} className={on ? 'tier on' : 'tier'} onClick={() => setTier(t)}>
              <span className="tier-n">{t}</span>
              <span className="tier-label">{info.label}</span>
              <span className="pips" aria-label={`Difficulty ${info.level} of 5`}>
                {[1, 2, 3, 4, 5].map((i) => (
                  <span key={i} className={i <= info.level ? 'pip filled' : 'pip'} />
                ))}
              </span>
              <span className="tier-price">{prices[t] ? naira(prices[t]) : ''}</span>
            </button>
          );
        })}
      </div>
      <p className="muted" style={{ fontSize: 14, margin: '12px 2px 0' }}>
        {puzzle.count} pieces · {playTime(tier)} of play, starting when your first friend joins
      </p>

      <div className="grow" />
      <button type="button" className="btn btn-primary btn-block" onClick={onNext} style={{ marginTop: 16 }}>
        Continue
      </button>
    </>
  );
}
