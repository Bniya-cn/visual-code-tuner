import { toggleVCTOverlay } from '@vct/overlay';

window.addEventListener('message', (ev) => {
  if (ev.source === window && ev.data?.type === 'VCT_EXT_RELAY_READY') {
    (window as any).__VCT_EXT_RELAY_READY__ = true;
  }
});

toggleVCTOverlay();
