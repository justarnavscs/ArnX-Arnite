import { useEffect, useRef, useState } from 'react';
import coinArtwork from './startup-coin.webp';
import './startup-intro.css';

export function StartupIntro() {
  const [visible, setVisible] = useState(true);
  const ref = useRef(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!visible || typeof dialog?.showModal !== 'function') return undefined;

    const artwork = dialog.querySelector('img');
    if (!artwork) return undefined;

    let timer;
    let opened = false;
    const dismiss = () => setVisible(false);
    const show = () => {
      if (opened) return;
      if (!artwork.naturalWidth || document.activeElement !== document.body) {
        dismiss();
        return;
      }
      opened = true;
      window.clearTimeout(artworkTimeout);
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        || document.documentElement.classList.contains('pref-reduced');
      dialog.classList.toggle('startup-intro--still', reducedMotion);

      // Prerender the dialog closed so the portfolio stays reachable without JavaScript.
      // Native modality leaves the Skip control focused and the page behind it inert.
      dialog.showModal();
      timer = window.setTimeout(dismiss, reducedMotion ? 350 : 3100);
    };
    // Don't hide an already usable page for a late, unavailable or uncached logo.
    const artworkTimeout = window.setTimeout(dismiss, 1000);
    artwork.addEventListener('load', show);
    artwork.addEventListener('error', dismiss);
    if (artwork.complete) show();
    return () => {
      window.clearTimeout(artworkTimeout);
      window.clearTimeout(timer);
      artwork.removeEventListener('load', show);
      artwork.removeEventListener('error', dismiss);
      dialog.close();
    };
  }, [visible]);

  if (!visible) return null;
  const skip = () => setVisible(false);

  return (
    <dialog
      ref={ref}
      className="startup-intro"
      aria-label="The Studio ArnX brand introduction"
      onCancel={(event) => {
        event.preventDefault();
        skip();
      }}
    >
      <div className="startup-intro__ambient" aria-hidden="true" />
      <button className="startup-intro__skip" type="button" onClick={skip}>Skip</button>

      <div className="startup-intro__stage">
        <div className="startup-intro__coin" aria-hidden="true">
          <div className="startup-intro__coin-spin">
            <div className="startup-intro__edge" />
            <div className="startup-intro__face startup-intro__face--front">
              <img src={coinArtwork} alt="" />
              <span className="startup-intro__sheen" />
            </div>
            <div className="startup-intro__face startup-intro__face--back">
              <img src={coinArtwork} alt="" />
              <span className="startup-intro__sheen" />
            </div>
          </div>
        </div>

        <div className="startup-intro__brand">
          <p>THE STUDIO ARNX</p>
          <span>Logic in every layer.</span>
        </div>
      </div>
    </dialog>
  );
}
