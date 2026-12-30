// ActVox fork: when the admin uses the phone layout. theme/*.css has the same condition. A phone in landscape
// is wider than 768 px, but it is low and has a touch screen.
import { useSyncExternalStore } from 'react';

const watch = (query: MediaQueryList) => {
  const subscribe = (notify: () => void) => { query.addEventListener('change', notify); return () => query.removeEventListener('change', notify); };
  return () => useSyncExternalStore(subscribe, () => query.matches);
};
const LOW_TOUCH = '(max-height: 500px) and (pointer: coarse)';
export const usePhone = watch(matchMedia(`(max-width: 768px), ${LOW_TOUCH}`));
/** A wide table needs more room than the sidebar leaves on a tablet: until 1000 px the clients and the requests are rows. */
export const useRows = watch(matchMedia(`(max-width: 1000px), ${LOW_TOUCH}`));
