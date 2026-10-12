/* Standalone UI enhancement; no API or library writes. */
(() => {
  const entries = new Map();
  let frame = 0;
  const page = document.scrollingElement;
  function measure(entry) {
    const {target,track,thumb} = entry;
    const root = target === page;
    const rect = root ? {top:0,right:innerWidth,height:innerHeight} : target.getBoundingClientRect();
    const height = root ? innerHeight : target.clientHeight;
    const range = target.scrollHeight - height;
    track.hidden = range <= 1 || rect.height <= 0 || rect.top >= innerHeight || rect.top + rect.height <= 0;
    if (track.hidden) return;
    const thumbHeight = Math.min(height, Math.max(28,height * height / target.scrollHeight));
    entry.travel = height - thumbHeight;
    entry.range = range;
    track.style.top = `${rect.top}px`;
    track.style.left = `${rect.right - 14}px`;
    track.style.height = `${height}px`;
    thumb.style.height = `${thumbHeight}px`;
    thumb.style.top = `${target.scrollTop / range * entry.travel}px`;
  }
  function show(entry) {
    entry.track.classList.add('is-scrolling');
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => entry.track.classList.remove('is-scrolling'),900);
  }
  function attach(target) {
    if (entries.has(target)) return;
    const track = document.createElement('div');track.className = 'overlay-scroll-track';track.setAttribute('aria-hidden','true');
    const thumb = document.createElement('div');thumb.className = 'overlay-scroll-thumb';track.append(thumb);document.body.append(track);
    const entry = {target,track,thumb,timer:null,travel:0,range:0};entries.set(target,entry);
    track.addEventListener('wheel',event => {event.preventDefault();target.scrollTop += event.deltaY;show(entry);},{passive:false});
    track.addEventListener('pointerdown',event => {
      if(event.button !== 0 || !entry.travel)return;
      event.preventDefault();track.setPointerCapture(event.pointerId);track.classList.add('is-dragging');
      if(event.target !== thumb)target.scrollTop = Math.max(0,(event.clientY-track.getBoundingClientRect().top-thumb.offsetHeight/2)/entry.travel)*entry.range;
      const startY=event.clientY,startScroll=target.scrollTop;
      const move=e=>{target.scrollTop=startScroll+(e.clientY-startY)/entry.travel*entry.range;measure(entry)};
      const end=()=>{track.classList.remove('is-dragging');track.removeEventListener('pointermove',move);track.removeEventListener('pointerup',end);track.removeEventListener('pointercancel',end);show(entry)};
      track.addEventListener('pointermove',move);track.addEventListener('pointerup',end);track.addEventListener('pointercancel',end);
    });
  }
  function refresh() {
    frame=0;
    for(const [target,entry] of entries)if(!target.isConnected){clearTimeout(entry.timer);entry.track.remove();entries.delete(target)}
    attach(page);document.querySelectorAll('.filter-panel,.resource-filter-panel').forEach(attach);
    entries.forEach(measure);
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(refresh)}
  document.addEventListener('scroll',event=>{const target=event.target===document?page:event.target;const entry=entries.get(target);if(entry){measure(entry);show(entry)}schedule()},{capture:true,passive:true});
  // Each sidebar and matching-song list owns its scrolling, including at
  // its boundaries. Blank space keeps the main page's native scrolling.
  document.addEventListener('wheel',event => {
    if(event.ctrlKey || event.shiftKey || event.defaultPrevented || !(event.target instanceof Element))return;
    if(!event.deltaY || Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
    if(event.target.closest('.overlay-scroll-track'))return;
    if(document.querySelector('.auth-overlay,.history-overlay,.backup-overlay,dialog[open],[aria-modal="true"]'))return;
    const panel=event.target.closest('.filter-panel,.resource-filter-panel,.resource-song-list');
    if(panel){
      if(/auto|scroll/.test(getComputedStyle(panel).overflowY)){
        event.preventDefault();
        const scale=event.deltaMode===1?16:event.deltaMode===2?panel.clientHeight:1;
        panel.scrollTop+=event.deltaY*scale;
      }
      return;
    }
  },{passive:false});
  window.addEventListener('resize',schedule);
  new MutationObserver(schedule).observe(document.getElementById('root'),{childList:true,subtree:true});
  new ResizeObserver(schedule).observe(document.getElementById('root'));
  document.documentElement.classList.add('overlay-scrollbars');refresh();
})();
