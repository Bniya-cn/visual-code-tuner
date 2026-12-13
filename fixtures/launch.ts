import { mountVCTOverlay } from '../packages/overlay/dist/index.js';

const launch = document.createElement('button');
launch.id = 'vct-launch';
launch.type = 'button';
launch.textContent = '点选调优';
launch.style.cssText = 'position:fixed;right:18px;bottom:max(18px,env(safe-area-inset-bottom));z-index:2147483645;padding:13px 21px;color:white;background:#102339;border:1px solid #49657b;border-radius:12px;cursor:pointer;font:600 14px system-ui;box-shadow:0 5px 16px #081e3633';
launch.onclick = () => {
  launch.hidden = true;
  mountVCTOverlay();
  const observer = new MutationObserver(()=>{
    if(!document.querySelector('vct-root')){
      observer.disconnect();
      launch.hidden = false;
    }
  });
  observer.observe(document.documentElement, {childList:true});
};
document.body.append(launch);
