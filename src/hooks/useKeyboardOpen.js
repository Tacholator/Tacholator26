import { useEffect, useState } from 'react';

/**
 * True while the on-screen keyboard is open.
 *
 * A fixed bar cannot follow the visual viewport on iOS, so the floating bottom
 * navigation is hidden while typing rather than floating over form fields.
 * The threshold keeps small browser-chrome resizes from counting as a keyboard.
 */
export default function useKeyboardOpen(threshold = 150) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;

    const update = () => {
      const covered = window.innerHeight - viewport.height - viewport.offsetTop;
      setOpen(covered > threshold);
    };

    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [threshold]);

  return open;
}