import { Icon, Logo } from './Icon.jsx';

/** Top of each create step: back button (or brand on step 1) and progress dots. */
export function StepHeader({ step, total = 4, onBack }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 44 }}>
      {onBack ? (
        <button type="button" className="btn btn-icon" onClick={onBack} aria-label="Back">
          <Icon name="back" />
        </button>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Logo />
          <span style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 20, letterSpacing: '-0.02em' }}>jigsaw</span>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6 }} role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step} aria-label={`Step ${step} of ${total}`}>
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i}
            style={{
              width: i + 1 === step ? 22 : 10,
              height: 6,
              borderRadius: 3,
              background: i + 1 === step ? 'var(--accent)' : i + 1 < step ? 'var(--accent-soft)' : '#D9DDE3',
              transition: 'width 240ms var(--ease), background 240ms var(--ease)',
            }}
          />
        ))}
      </div>
    </div>
  );
}
