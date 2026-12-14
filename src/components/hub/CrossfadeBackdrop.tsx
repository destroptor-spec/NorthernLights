import React, { useEffect, useState } from 'react';

/** How long one picture takes to fade into the next. */
export const BACKDROP_CROSSFADE_MS = 6000;

interface Layer { src: string; key: number; shown: boolean }

/**
 * A background picture that fades slowly into the next when `src` changes:
 * the new one loads behind the scenes, then fades in over the old one
 * (BACKDROP_CROSSFADE_MS, the `--backdrop-crossfade` in CSS), and the old one
 * goes once it is covered. A picture that fails to load is dropped and the
 * last good one stays. Under reduced motion the swap is immediate.
 */
export const CrossfadeBackdrop: React.FC<{ src: string | null; className?: string }> = ({ src, className = '' }) => {
    const [layers, setLayers] = useState<Layer[]>([]);

    useEffect(() => {
        setLayers((current) => {
            const top = current[current.length - 1];
            if (!src) return current.filter((layer) => layer.shown).slice(-1).map((layer) => ({ ...layer, shown: false }));
            if (top?.src === src) return current;
            return [...current, { src, key: (top?.key ?? 0) + 1, shown: false }];
        });
    }, [src]);

    // Fade a loaded picture in over the last one showing; anything under that
    // is already covered (this also keeps the stack short under reduced
    // motion, where no transition ends).
    const reveal = (key: number) => setLayers((current) => {
        const at = current.findIndex((layer) => layer.key === key);
        if (at < 0) return current;
        let under = at - 1;
        while (under >= 0 && !current[under].shown) under -= 1;
        // Keep the picture it fades over, itself, and newer ones still loading.
        return current.slice(Math.max(0, under))
            .filter((layer) => layer.shown || layer.key >= key)
            .map((layer) => (layer.key === key ? { ...layer, shown: true } : layer));
    });
    const drop = (key: number) => setLayers((current) => current.filter((layer) => layer.key !== key));
    // Once a picture has faded in, the ones under it are hidden: let them go.
    const settle = (key: number) => setLayers((current) => {
        const at = current.findIndex((layer) => layer.key === key);
        return at > 0 && current[at].shown ? current.slice(at) : current;
    });

    if (!layers.length) return null;
    return (
        <div className={`crossfade-backdrop ${className}`} aria-hidden="true">
            {layers.map((layer) => (
                <img
                    key={layer.key}
                    src={layer.src}
                    alt=""
                    decoding="async"
                    onLoad={(event) => {
                        // A cached picture can load before it was ever drawn
                        // invisible, and then the fade is skipped: settle its
                        // starting style first, so it fades in from nothing.
                        void getComputedStyle(event.currentTarget).opacity;
                        reveal(layer.key);
                    }}
                    onError={() => drop(layer.key)}
                    onTransitionEnd={() => settle(layer.key)}
                    className={`crossfade-backdrop__image ${layer.shown ? 'is-shown' : ''}`}
                    style={{ transitionDuration: `${BACKDROP_CROSSFADE_MS}ms` }}
                />
            ))}
        </div>
    );
};

/** Calls `onTick` every `ms` while the page is visible and `paused` is false. */
export function useInterval(onTick: () => void, ms: number, paused: boolean): void {
    const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
    useEffect(() => {
        const update = () => setHidden(document.visibilityState === 'hidden');
        document.addEventListener('visibilitychange', update);
        return () => document.removeEventListener('visibilitychange', update);
    }, []);
    useEffect(() => {
        if (paused || hidden) return;
        const timer = window.setInterval(onTick, ms);
        return () => window.clearInterval(timer);
    }, [onTick, ms, paused, hidden]);
}
