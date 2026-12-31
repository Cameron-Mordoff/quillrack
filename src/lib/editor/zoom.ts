/** Larger or smaller text for a while, without changing the settings. */
import { ViewPlugin } from '@codemirror/view';
import type { Extension } from '@codemirror/state';

/** In percent, as in web browsers. */
export const ZOOM_LEVELS = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400] as const;

/** The next level in this direction, or the same one at the end. */
export function zoomed(percent: number, step: 1 | -1): number {
  const next = step > 0 ? ZOOM_LEVELS.find((level) => level > percent) : ZOOM_LEVELS.findLast((level) => level < percent);
  return next ?? percent;
}

/** One notch of a mouse wheel is about 100. Two fingers on a touchpad send many small steps. */
const NOTCH = 60;

/** Ctrl and the mouse wheel. Two fingers on a touchpad look the same to Chromium. */
export function zoomWithWheel(zoom: (step: 1 | -1) => void): Extension {
  return ViewPlugin.define(({ scrollDOM }) => {
    let turned = 0;
    const listener = ({ ctrlKey, deltaY }: WheelEvent) => {
      if (!ctrlKey) return void (turned = 0);
      if (Math.sign(deltaY) !== Math.sign(turned)) turned = 0;
      turned += deltaY;
      if (Math.abs(turned) < NOTCH) return;
      zoom(turned < 0 ? 1 : -1);
      turned = 0;
    };
    // Passive, or every scrolling would have to wait for it.
    scrollDOM.addEventListener('wheel', listener, { passive: true });
    return { destroy: () => scrollDOM.removeEventListener('wheel', listener) };
  });
}
