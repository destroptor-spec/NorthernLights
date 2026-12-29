import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface CoverImgProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  /** The picture is fully there, its fade over. Can be called more than once. */
  onShown?: () => void;
}

/**
 * An <img> for covers and artist pictures. One the browser can draw with the
 * page is there at once; any other fades in over its frame instead of popping
 * up, however soon it comes (a fast server's covers land one by one too).
 * Only the first picture fades: a later `src` swaps as an <img> does, so a
 * track change never blinks. Styles: `.cover-img` in index.css.
 */
export const CoverImg: React.FC<CoverImgProps> = ({ className = '', onLoad, onError, onShown, ...props }) => {
  const ref = useRef<HTMLImageElement>(null);
  const [phase, setPhase] = useState<'waiting' | 'fading' | 'shown'>('waiting');

  useLayoutEffect(() => {
    if (ref.current?.complete && ref.current.naturalWidth > 0) setPhase('shown');
  }, []);

  useEffect(() => {
    if (!onShown || phase === 'waiting') return;
    let gone = false;
    const tell = () => { if (!gone) onShown(); };
    // The browser's own fade, so its length lives in the CSS alone. None with
    // reduced motion: then the picture is already there.
    const fades = phase === 'fading' ? ref.current?.getAnimations?.() ?? [] : [];
    if (fades.length === 0) tell();
    else void Promise.allSettled(fades.map((fade) => fade.finished)).then(tell);
    return () => { gone = true; };
  }, [phase, onShown]);

  return (
    <img
      {...props}
      ref={ref}
      className={`cover-img ${className}`}
      data-cover={phase}
      onLoad={(event) => {
        // Decoded first, or the fade would run before there is anything to see.
        const fade = () => setPhase((now) => (now === 'waiting' ? 'fading' : now));
        const image = event.currentTarget;
        if (phase === 'waiting' && image.decode) void image.decode().then(fade, fade);
        else fade();
        onLoad?.(event);
      }}
      onError={(event) => {
        setPhase('shown');
        onError?.(event);
      }}
    />
  );
};
