'use strict';
const gallery = document.querySelector('#gallery');
const status = document.querySelector('#status');
const viewer = document.querySelector('#viewer');
const viewerImage = document.querySelector('#viewer-image');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let imageRequest = 0, displayed = -1, closing = false;
let animations = [], hiddenTile;
const imageStatus = document.querySelector('#image-status');
const infoToggle = document.querySelector('#info-toggle');
const photoInfo = document.querySelector('#photo-info');
let photos = [], active = 0, opener;
let fullTimer, fullController, displayedUrl;

function cancelFullImage() {
  clearTimeout(fullTimer);
  fullController?.abort();
  fullController = null;
}
function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
function featuredOrder(items) {
  const pinned=items.filter(photo=>Number.isInteger(photo.pin)&&photo.pin>0).sort((a,b)=>a.pin-b.pin||a.full.localeCompare(b.full));
  return pinned.concat(shuffle(items.filter(photo=>!Number.isInteger(photo.pin)||photo.pin<=0)));
}
// Keep decoded previews close at hand even when their grid tiles are offscreen.
const previews = new Map();
function preparePreview(url, priority) {
  let entry = previews.get(url);
  if (!entry) {
    const image = new Image();
    image.fetchPriority = priority;
    image.src = url;
    entry = {image, ready: image.decode()};
    previews.set(url, entry);
    entry.ready.catch(() => {
      if (previews.get(url) === entry) previews.delete(url);
    });
  }
  entry.image.fetchPriority = priority;
  return entry;
}

function show(index) {
  if (closing) return;
  active = (index + photos.length) % photos.length;
  const photo = photos[active];
  const details = photo.details || {};
  const fields = [['Date', details.date], ['Camera', details.camera], ['Lens', details.lens], ['Focal length', details.focal], ['Aperture', details.aperture], ['Shutter', details.shutter], ['ISO', details.iso]];
  const entries = fields.filter(([, value]) => value);
  photoInfo.replaceChildren(...entries.map(([label, value]) => {
    const row = document.createElement('div');
    const name = document.createElement('span'); name.textContent = label;
    const content = document.createElement('span'); content.textContent = value;
    row.append(name, content); return row;
  }));
  if (!entries.length && closeInfo.isPinned()) {
    const message = document.createElement('p');
    message.textContent = 'No photo information available.';
    photoInfo.append(message);
  }
  infoToggle.hidden = !entries.length && !closeInfo.isPinned();
  if (!entries.length && !closeInfo.isPinned()) closeInfo();
  cancelFullImage();
  const request = ++imageRequest;
  imageStatus.textContent = '';
  stopMotion();
  const tile = gallery.children[active];
  const thumb = tile.querySelector('img');
  const alt = photo.alt || 'Wildlife photograph by Michael Horowitz';
  // Commit the aspect ratio and decoded pixels together, never a blank frame.
  function display(image, url = null) {
    image.alt = alt;
    viewerImage.style.setProperty('--image-ratio', (photo.width || 4) / (photo.height || 3));
    viewerImage.replaceChildren(image);
    if (displayedUrl) URL.revokeObjectURL(displayedUrl);
    displayedUrl = url;
    displayed = active;
  }
  const adjacent = new Set([-1, 1].map(offset =>
    photos[(active + offset + photos.length) % photos.length].thumb));
  adjacent.delete(photo.thumb);
  for (const url of previews.keys()) {
    if (url !== photo.thumb && !adjacent.has(url)) previews.delete(url);
  }
  if (!viewer.open && thumb.naturalWidth) {
    const preview = thumb.cloneNode();
    preview.loading = 'eager';
    display(preview);
  } else {
    const preview = preparePreview(photo.thumb, 'high');
    preview.ready.then(() => {
      if (request === imageRequest && viewer.open && displayed !== active) display(preview.image);
    }).catch(() => {});
  }
  async function loadFullImage() {
    const controller = new AbortController();
    fullController = controller;
    let url;
    try {
      const response = await fetch(photo.full, {signal: controller.signal});
      if (!response.ok) throw new Error('Image unavailable');
      url = URL.createObjectURL(await response.blob());
      const image = new Image();
      image.src = url;
      await image.decode();
      if (request !== imageRequest || !viewer.open) return;
      display(image, url);
      url = null; // The viewer owns this URL until the next swap or close.
    } catch {
      if (!controller.signal.aborted && request === imageRequest && viewer.open) {
        imageStatus.textContent = 'Full-size photograph could not load. Try another.';
      }
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (fullController === controller) fullController = null;
    }
  }

  // Open immediately from the grid. Briefly wait for navigation to settle.
  if (viewer.open) fullTimer = setTimeout(loadFullImage, 150);
  else loadFullImage();
  for (const url of adjacent) preparePreview(url, 'low');
}
function stopMotion() {
  for (const animation of animations) animation.cancel();
  animations = [];
  hiddenTile?.classList.remove('in-viewer');
  hiddenTile = null;
}

function transition(tile, exiting) {
  // Sample an interrupted opening before resetting to measure the unscaled frame.
  const current = getComputedStyle(viewerImage).transform;
  const shade = getComputedStyle(viewer).backgroundColor;
  stopMotion();
  const frame = viewerImage.getBoundingClientRect();
  const rect = tile?.getBoundingClientRect();
  if (reducedMotion.matches || !rect?.width || !frame.width || rect.bottom <= 0 || rect.top >= innerHeight) {
    if (exiting) viewer.close();
    return;
  }
  hiddenTile = tile;
  tile.classList.add('in-viewer');
  const x = rect.left - frame.left + (rect.width - frame.width) / 2;
  const y = rect.top - frame.top + (rect.height - frame.height) / 2;
  const small = 'translate(' + x + 'px,' + y + 'px) scale(' + rect.width/frame.width + ',' + rect.height/frame.height + ')';
  const timing = {duration: exiting ? 220 : 270, easing:'cubic-bezier(.25,.75,.25,1)', fill:'both'};
  const move = viewerImage.animate({transform: exiting ? [current, small] : [small, 'none']}, timing);
  animations = [move, viewer.animate({backgroundColor: exiting ? [shade, 'transparent'] : ['transparent', shade]}, timing)];
  move.onfinish = () => {
    if (animations[0] !== move) return;
    if (exiting) viewer.close();
    stopMotion();
  };
}

let openedWithPointer = false;
document.addEventListener('keydown', () => {
  document.querySelectorAll('.returning-from-viewer').forEach(tile => tile.classList.remove('returning-from-viewer'));
});
gallery.addEventListener('click', event => {
  const button = event.target.closest('.photo');
  if (!button || closing) return;
  opener = button;
  openedWithPointer = event.detail !== 0;
  show(Number(button.dataset.index));
  viewer.showModal();
  if (displayed === active) transition(button, false);
});
function closeViewer() {
  if (closing || !viewer.open) return;
  closing = true;
  cancelFullImage();
  imageRequest++;
  closeInfo();
  viewer.classList.add('closing');
  const target = gallery.children[displayed];
  if (target) {
    opener = target;
    const rect = target.getBoundingClientRect();
    // Move the gallery behind the opaque viewer before measuring the return path.
    if (rect.top < 0 || rect.bottom > innerHeight) {
      target.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
    }
  }
  transition(target, true);
}
document.querySelector('#close').onclick = closeViewer;
viewer.addEventListener('cancel', event => { event.preventDefault(); closeViewer(); });
document.querySelector('#previous').onclick = () => show(active - 1);
document.querySelector('#next').onclick = () => show(active + 1);
viewer.addEventListener('click', event => { if (event.target === viewer) closeViewer(); });
viewer.addEventListener('close', () => {
  stopMotion();
  viewer.classList.remove('closing');
  closing = false;
  displayed = -1;
  closeInfo();
  cancelFullImage();
  if (displayedUrl) URL.revokeObjectURL(displayedUrl);
  displayedUrl = null;
  previews.clear();
  imageRequest++;
  viewerImage.replaceChildren();
  if (opener) {
    if (openedWithPointer) {
      opener.classList.add('returning-from-viewer');
      const focusedTile = opener;
      focusedTile.addEventListener('blur', () => focusedTile.classList.remove('returning-from-viewer'), {once:true});
    }
    opener.focus({preventScroll:true});
  }
});
viewer.addEventListener('keydown', event => {
  if (closing) return;
  if (event.key === 'ArrowLeft') {event.preventDefault(); show(active - 1);}
  if (event.key === 'ArrowRight') {event.preventDefault(); show(active + 1);}
});
let touchStart;
viewer.addEventListener('touchstart', event => { if(event.touches.length===1) touchStart={x:event.touches[0].clientX,y:event.touches[0].clientY}; else touchStart=null; },{passive:true});
viewer.addEventListener('touchend', event => {
  if (!touchStart || !event.changedTouches.length) return;
  const dx=event.changedTouches[0].clientX-touchStart.x, dy=event.changedTouches[0].clientY-touchStart.y;
  if(Math.abs(dx)>65 && Math.abs(dx)>Math.abs(dy)*1.5) show(active + (dx<0?1:-1));
  touchStart=null;
},{passive:true});
function layoutGallery(){
    const style=getComputedStyle(gallery);
    const columns=style.gridTemplateColumns.split(' ').filter(Boolean);
    const width=parseFloat(columns[0]);
    if(!width) return;
    gallery.querySelectorAll('.photo').forEach(button=>{
      const ratio=Number(button.style.getPropertyValue('--ratio'))||1;
      button.style.gridRowEnd=`span ${Math.ceil(width/ratio)+6}`;
    });
}
new ResizeObserver(layoutGallery).observe(gallery);
// A failed thumbnail stays broken when its tile is reused after sorting.
function loadThumbnail(img, src) {
  const delays = [300, 1200];
  function retry() {
    const delay = delays.shift();
    if (delay === undefined) {
      img.removeEventListener('error', retry);
      return;
    }
    setTimeout(() => {
      if (img.isConnected && !img.naturalWidth) img.src = src;
    }, delay);
  }
  img.addEventListener('error', retry);
  img.classList.add('loading');
  img.addEventListener('load', async () => {
    img.removeEventListener('error', retry);
    // A sort can interrupt decode even though the image has loaded.
    await img.decode().catch(() => {});
    img.classList.remove('loading');
  }, {once:true});
  img.src = src;
}

const tiles = new WeakMap();
function renderGallery(){
    const fragment=document.createDocumentFragment();
    photos.forEach((photo,index)=>{
      let button = tiles.get(photo);
      if (!button) {
        button = document.createElement('button');
        button.className = 'photo';
        const img = document.createElement('img');
        img.width = photo.width || 4;
        img.height = photo.height || 3;
        button.style.setProperty('--ratio', img.width / img.height);
        img.alt = photo.alt || '';
        img.style.objectPosition = photo.position || '50% 50%';
        img.loading = index < 4 ? 'eager' : 'lazy';
        img.decoding = 'async';
        loadThumbnail(img, photo.thumb);
        button.append(img);
        tiles.set(photo, button);
      }
      button.dataset.index = index;
      button.setAttribute('aria-label', `Open photograph ${index+1}`);
      fragment.append(button);
    });
    gallery.replaceChildren(fragment);
    layoutGallery();
}
document.querySelector('#sort-controls').addEventListener('click',event=>{
  const button=event.target.closest('button[data-sort]');
  if (!button) return;
  if (button.getAttribute('aria-pressed') === 'true') {
    window.scrollTo({top:0, behavior:'instant'});
    return;
  }
  function reorder() {
    if(button.dataset.sort==='newest') photos.sort((a,b)=>(b.captured||0)-(a.captured||0)||a.full.localeCompare(b.full));
    else if(button.dataset.sort==='featured') photos=featuredOrder(photos);
    else shuffle(photos);
    document.querySelectorAll('[data-sort]').forEach(control=>control.setAttribute('aria-pressed',String(control===button)));
    renderGallery();
    window.scrollTo({top:0, behavior:'instant'});
  }
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    reorder();
    return;
  }
  document.startViewTransition(() => {
    reorder();
    // Keep the previous frame visible while the first screen of thumbnails decodes.
    const visible = [...gallery.querySelectorAll('img')].filter(img => img.getBoundingClientRect().top < innerHeight);
    return Promise.race([
      Promise.allSettled(visible.map(img => img.decode())),
      new Promise(resolve => setTimeout(resolve, 180))
    ]);
  });
});
async function loadGallery(){
  try {
    const response=await fetch('photos.json',{cache:'no-cache'});
    if(!response.ok) throw new Error('Photo list unavailable');
    const items=await response.json();
    const hasPins=items.some(photo=>Number.isInteger(photo.pin)&&photo.pin>0);
    const featured=document.querySelector('[data-sort="featured"]');
    const random=document.querySelector('[data-sort="random"]');
    featured.hidden=!hasPins;
    featured.setAttribute('aria-pressed',String(hasPins));
    random.setAttribute('aria-pressed',String(!hasPins));
    photos=hasPins?featuredOrder(items):shuffle(items);
    renderGallery();status.textContent=photos.length?'':'No photographs yet.';
  } catch(error) { status.textContent='The photographs could not load. Please refresh to try again.'; }
}
loadGallery();

let closeActivePanel;
const closeInfo = setupPanel(infoToggle.parentElement, 150);
for (const dock of document.querySelectorAll('.floating-action')) setupPanel(dock);

function setupPanel(dock, delay = 0) {
  const trigger = dock.querySelector('button');
  const panel = document.getElementById(trigger.getAttribute('aria-controls'));
  let pinned = false;
  let hoverTimer;

  function close() {
    clearTimeout(hoverTimer);
    pinned = false;
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (closeActivePanel === close) closeActivePanel = null;
  }

  function open() {
    if (!panel.hidden) return;
    closeActivePanel?.();
    closeActivePanel = close;
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  }

  trigger.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse' || !panel.hidden) return;
    if (delay) hoverTimer = setTimeout(open, delay);
    else open();
  });
  dock.addEventListener('pointerleave', () => {
    if (!pinned && !panel.contains(document.activeElement)) close();
  });
  trigger.addEventListener('click', () => {
    clearTimeout(hoverTimer);
    if (pinned) return close();
    open();
    pinned = true;
  });
  panel.addEventListener('click', event => {
    if (!event.target.closest('[data-sort]')) return;
    close();
    trigger.focus({preventScroll:true});
  });
  function dismissOutside(event) {
    if (dock === infoToggle.parentElement && pinned &&
        event.target.closest('#previous, #next')) return;
    if (!dock.contains(event.target)) close();
  }
  document.addEventListener('click', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      if (panel.contains(document.activeElement)) trigger.focus({preventScroll:true});
      close();
    }
  });
  close.isPinned = () => pinned;
  return close;
}
