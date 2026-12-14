'use strict';

const el = {
  navHome: document.getElementById('nav-home'),
  navAdd: document.getElementById('nav-add'),
  viewHome: document.getElementById('view-home'),
  viewAdd: document.getElementById('view-add'),
  grid: document.getElementById('grid'),
  empty: document.getElementById('empty'),
  sentinel: document.getElementById('sentinel'),
  loading: document.getElementById('loading'),
  count: document.getElementById('photo-count'),
  countLabel: document.getElementById('count-label'),
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('file-input'),
  queue: document.getElementById('queue'),
  queueCount: document.getElementById('queue-count'),
  publish: document.getElementById('publish'),
  status: document.getElementById('status'),
  lightbox: document.getElementById('lightbox'),
  lbStage: document.getElementById('lb-stage'),
  lbImg: document.getElementById('lb-img'),
  lbVideo: document.getElementById('lb-video'),
  lbCounter: document.getElementById('lb-counter'),
  lbClose: document.getElementById('lb-close'),
  lbPrev: document.getElementById('lb-prev'),
  lbNext: document.getElementById('lb-next'),
};

const state = {
  photos: [],
  total: 0,
  offset: 0,
  loading: false,
  view: 'home',
  lightbox: -1,
  queue: [],
  publishing: false,
};

const PAGE_SIZE = 48;
const ACCEPTED_PREFIXES = ['image/', 'video/'];

function plural(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'файл';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'файла';
  return 'файлов';
}

function kindOf(item) {
  return item && item.kind === 'video' ? 'video' : 'image';
}

function updateCount() {
  el.count.textContent = String(state.total);
  el.countLabel.textContent = plural(state.total);
}

function switchView(view) {
  state.view = view;
  const home = view === 'home';
  el.viewHome.classList.toggle('hidden', !home);
  el.viewAdd.classList.toggle('hidden', home);
  el.navHome.classList.toggle('active', home);
  el.navAdd.classList.toggle('active', !home);
  el.navHome.setAttribute('aria-pressed', String(home));
  el.navAdd.setAttribute('aria-pressed', String(!home));
  window.scrollTo({ top: 0, behavior: 'instant' });
}

el.navHome.addEventListener('click', () => switchView('home'));
el.navAdd.addEventListener('click', () => switchView('add'));

/* ---------- Лента ---------- */

function makeCard(photo, index) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'card';
  card.style.setProperty('--ar', `${photo.w || 1200} / ${photo.h || 800}`);

  const isVideo = kindOf(photo) === 'video';
  let media;
  if (isVideo) {
    const video = document.createElement('video');
    video.src = photo.url;
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('aria-label', `Видео ${index + 1}`);
    media = video;
  } else {
    const img = document.createElement('img');
    img.src = photo.url;
    img.alt = `Фото ${index + 1}`;
    img.loading = 'lazy';
    img.decoding = 'async';
    media = img;
  }
  media.className = 'card-media';

  const num = document.createElement('span');
  num.className = 'card-num';
  num.textContent = String(index + 1).padStart(3, '0');

  const meta = document.createElement('span');
  meta.className = 'card-meta';
  const parts = [];
  if (isVideo) parts.push('VIDEO');
  if (photo.w && photo.h) parts.push(`${photo.w}×${photo.h}`);
  meta.textContent = parts.join(' · ');
  if (!meta.textContent) meta.hidden = true;

  card.append(media, num, meta);

  if (isVideo) {
    const badge = document.createElement('span');
    badge.className = 'card-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>';
    card.append(badge);
  }

  card.addEventListener('click', () => openLightbox(index));
  return card;
}

async function loadMore() {
  if (state.loading || state.view !== 'home') return;
  if (state.total && state.offset >= state.total) return;

  state.loading = true;
  el.loading.hidden = false;

  try {
    const res = await fetch(`/api/photos?offset=${state.offset}&limit=${PAGE_SIZE}`);
    if (!res.ok) throw new Error(`Ошибка загрузки: ${res.status}`);
    const data = await res.json();

    state.total = data.total;
    const fragment = document.createDocumentFragment();
    data.photos.forEach((photo) => {
      const index = state.photos.length;
      state.photos.push(photo);
      fragment.append(makeCard(photo, index));
    });
    el.grid.append(fragment);
    state.offset += data.photos.length;

    updateCount();
    el.empty.hidden = state.total > 0;
  } catch (err) {
    console.error(err);
    el.status.textContent = err.message;
  } finally {
    state.loading = false;
    el.loading.hidden = true;
  }
}

function resetFeed() {
  el.grid.replaceChildren();
  state.photos = [];
  state.total = 0;
  state.offset = 0;
  el.empty.hidden = true;
  updateCount();
}

const observer = new IntersectionObserver(
  (entries) => {
    if (entries.some((entry) => entry.isIntersecting)) loadMore();
  },
  { rootMargin: '900px 0px' }
);
observer.observe(el.sentinel);

/* ---------- Просмотр ---------- */

function stopVideo() {
  el.lbVideo.pause();
  el.lbVideo.removeAttribute('src');
  el.lbVideo.load();
}

function openLightbox(index) {
  if (index < 0 || index >= state.photos.length) return;
  state.lightbox = index;
  renderLightbox();
  el.lightbox.classList.add('open');
  el.lightbox.setAttribute('aria-hidden', 'false');
  document.body.classList.add('no-scroll');
  el.lbClose.focus();
}

function closeLightbox() {
  el.lightbox.classList.remove('open');
  el.lightbox.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('no-scroll');
  stopVideo();
  el.lbImg.src = '';
  state.lightbox = -1;
}

function renderLightbox() {
  const photo = state.photos[state.lightbox];
  if (!photo) return;
  const isVideo = kindOf(photo) === 'video';

  el.lbImg.hidden = isVideo;
  el.lbVideo.hidden = !isVideo;

  if (isVideo) {
    el.lbImg.removeAttribute('src');
    el.lbVideo.src = photo.url;
    el.lbVideo.play().catch(() => {});
  } else {
    stopVideo();
    el.lbImg.src = photo.url;
    el.lbImg.alt = `Фото ${state.lightbox + 1}`;
  }

  el.lbCounter.textContent = `${String(state.lightbox + 1).padStart(3, '0')} / ${String(state.total).padStart(3, '0')}`;
}

function stepLightbox(direction) {
  if (state.lightbox < 0 || !state.photos.length) return;
  const next = state.lightbox + direction;
  if (next >= state.photos.length) {
    if (state.offset < state.total) loadMore();
    state.lightbox = 0;
  } else if (next < 0) {
    state.lightbox = state.photos.length - 1;
  } else {
    state.lightbox = next;
  }
  renderLightbox();
}

el.lbClose.addEventListener('click', closeLightbox);
el.lbPrev.addEventListener('click', () => stepLightbox(-1));
el.lbNext.addEventListener('click', () => stepLightbox(1));
el.lightbox.addEventListener('click', (event) => {
  if (event.target === el.lightbox || event.target === el.lbStage) closeLightbox();
});

document.addEventListener('keydown', (event) => {
  if (!el.lightbox.classList.contains('open')) return;
  if (event.key === 'Escape') closeLightbox();
  if (event.key === 'ArrowLeft') stepLightbox(-1);
  if (event.key === 'ArrowRight') stepLightbox(1);
});

/* ---------- Загрузка ---------- */

function readMediaDimensions(file, url) {
  return new Promise((resolve) => {
    if (file.type.startsWith('video/')) {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.onloadedmetadata = () => {
        resolve({
          w: video.videoWidth || 1280,
          h: video.videoHeight || 720,
        });
        video.removeAttribute('src');
        video.load();
      };
      video.onerror = () => resolve({ w: 1280, h: 720 });
      video.src = url;
      return;
    }

    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 1200, h: img.naturalHeight || 800 });
    img.onerror = () => resolve({ w: 1200, h: 800 });
    img.src = url;
  });
}

async function addFiles(fileList) {
  const files = Array.from(fileList).filter((file) =>
    ACCEPTED_PREFIXES.some((prefix) => file.type.startsWith(prefix))
  );
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const dims = await readMediaDimensions(file, url);
    state.queue.push({
      file,
      url,
      w: dims.w,
      h: dims.h,
      kind: file.type.startsWith('video/') ? 'video' : 'image',
    });
  }
  renderQueue();
  if (files.length) {
    el.status.textContent = '';
  } else if (fileList && fileList.length) {
    el.status.textContent = 'Этот тип файла не поддерживается';
  }
}

function renderQueue() {
  el.queue.replaceChildren();

  state.queue.forEach((item, index) => {
    const tile = document.createElement('div');
    tile.className = 'q-item';

    let media;
    if (item.kind === 'video') {
      const video = document.createElement('video');
      video.src = item.url;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      media = video;
    } else {
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = `Файл ${index + 1}`;
      media = img;
    }
    tile.append(media);

    if (item.kind === 'video') {
      const badge = document.createElement('span');
      badge.className = 'q-badge';
      badge.textContent = 'VIDEO';
      tile.append(badge);
    }

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'q-remove';
    remove.textContent = '×';
    remove.title = 'Убрать из очереди';
    remove.setAttribute('aria-label', `Убрать файл ${index + 1}`);
    remove.addEventListener('click', () => {
      URL.revokeObjectURL(item.url);
      state.queue.splice(index, 1);
      renderQueue();
    });

    tile.append(remove);
    el.queue.append(tile);
  });

  el.queueCount.textContent = String(state.queue.length);
  el.publish.disabled = state.queue.length === 0 || state.publishing;
}

el.fileInput.addEventListener('change', () => {
  addFiles(el.fileInput.files);
  el.fileInput.value = '';
});

['dragenter', 'dragover'].forEach((type) => {
  el.dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    el.dropzone.classList.add('drag');
  });
});

['dragleave', 'drop'].forEach((type) => {
  el.dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    el.dropzone.classList.remove('drag');
  });
});

el.dropzone.addEventListener('drop', (event) => {
  if (event.dataTransfer && event.dataTransfer.files) addFiles(event.dataTransfer.files);
});

el.publish.addEventListener('click', async () => {
  if (state.publishing || !state.queue.length) return;

  state.publishing = true;
  el.publish.disabled = true;
  const total = state.queue.length;

  try {
    for (let i = 0; i < total; i += 1) {
      const item = state.queue[i];
      el.status.textContent = `Загрузка ${i + 1} из ${total}`;

      const res = await fetch('/api/photos', {
        method: 'POST',
        headers: {
          'Content-Type': item.file.type || 'application/octet-stream',
          'X-Width': String(item.w),
          'X-Height': String(item.h),
        },
        body: item.file,
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.error || `Ошибка ${res.status}`);
      }
    }

    state.queue.forEach((item) => URL.revokeObjectURL(item.url));
    state.queue = [];
    renderQueue();
    el.status.textContent = 'Готово';
    resetFeed();
    switchView('home');
    await loadMore();
    setTimeout(() => {
      if (el.status.textContent === 'Готово') el.status.textContent = '';
    }, 1800);
  } catch (err) {
    console.error(err);
    el.status.textContent = err.message;
  } finally {
    state.publishing = false;
    el.publish.disabled = state.queue.length === 0;
  }
});

loadMore();
