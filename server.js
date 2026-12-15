'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');

function resolveStatic(file) {
  const inPublic = path.join(PUBLIC_DIR, file);
  if (fs.existsSync(inPublic)) return inPublic;
  const inRoot = path.join(ROOT, file);
  if (fs.existsSync(inRoot)) return inRoot;
  return inPublic;
}
const DATA_DIR = path.join(ROOT, 'data');
const PHOTOS_DIR = path.join(DATA_DIR, 'photos');
const META_FILE = path.join(DATA_DIR, 'photos.json');

const MAX_IMAGE_SIZE = 30 * 1024 * 1024;
const MAX_VIDEO_SIZE = 200 * 1024 * 1024;
const PAGE_SIZE = 48;

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const BUCKET = process.env.SUPABASE_BUCKET || 'photos';
const CLOUD = Boolean(SUPABASE_URL && SUPABASE_KEY);

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
};

const EXT_TO_MIME = Object.fromEntries(
  Object.entries(MIME_TO_EXT).map(([mime, ext]) => [ext, mime])
);

function kindForExt(ext) {
  return ['mp4', 'webm', 'mov', 'm4v'].includes(ext) ? 'video' : 'image';
}

function maxSizeForKind(kind) {
  return kind === 'video' ? MAX_VIDEO_SIZE : MAX_IMAGE_SIZE;
}

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

let photos = [];

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(res.headOnly ? undefined : body);
}

function sendFile(res, file, type, cacheControl) {
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const range = res.rangeHeader;
    const common = {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    };

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        let start = match[1] === '' ? NaN : Number(match[1]);
        let end = match[2] === '' ? NaN : Number(match[2]);
        if (match[1] === '' && match[2] !== '') {
          const suffix = Number(match[2]);
          start = Math.max(0, stat.size - suffix);
          end = stat.size - 1;
        } else {
          if (Number.isNaN(start)) start = 0;
          if (Number.isNaN(end) || end >= stat.size) end = stat.size - 1;
        }
        if (start <= end && start < stat.size) {
          res.writeHead(206, {
            ...common,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': end - start + 1,
          });
          if (res.headOnly) {
            res.end();
            return;
          }
          fs.createReadStream(file, { start, end }).pipe(res);
          return;
        }
        res.writeHead(416, { ...common, 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
    }

    res.writeHead(200, { ...common, 'Content-Length': stat.size });
    if (res.headOnly) {
      res.end();
      return;
    }
    fs.createReadStream(file).pipe(res);
  });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        const error = new Error('Файл слишком большой');
        error.status = 413;
        reject(error);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

/* ——— Локальное хранилище (без переменных окружения) ——— */

function loadLocalPhotos() {
  fs.mkdirSync(PHOTOS_DIR, { recursive: true });
  try {
    const parsed = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
    if (Array.isArray(parsed)) {
      photos = parsed
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
          const ext = String(item.ext || '').toLowerCase();
          return {
            id: String(item.id || ''),
            ext,
            kind: item.kind === 'video' || kindForExt(ext) === 'video' ? 'video' : 'image',
            w: Math.max(1, Number(item.w) || 1200),
            h: Math.max(1, Number(item.h) || 800),
            size: Number(item.size) || 0,
            at: Number(item.at) || 0,
          };
        })
        .filter((item) => item.id && EXT_TO_MIME[item.ext]);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Failed to read photos.json:', err.message);
  }
}

function saveMeta() {
  const tmp = `${META_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(photos), 'utf8');
  fs.renameSync(tmp, META_FILE);
}

/* ——— Облачное хранилище Supabase Storage (бесплатный тариф) ——— */

function cloudHeaders(withJson) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...(withJson ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function cloudRequest(endpoint, options) {
  const res = await fetch(`${SUPABASE_URL}/storage/v1${endpoint}`, options);
  if (!res.ok) {
    let detail = '';
    try {
      const error = await res.json();
      detail = error.message || error.error || error.msg || '';
    } catch {
      detail = await res.text().catch(() => '');
    }
    const err = new Error(`Supabase ${res.status}${detail ? `: ${detail}` : ''}`);
    err.status = 502;
    throw err;
  }
  return res;
}

function cloudPublicUrl(name) {
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${name}`;
}

function parseCloudName(name) {
  const match = /^([a-f0-9-]{36})_(\d+)x(\d+)\.(jpg|png|webp|gif|avif|mp4|webm|mov|m4v)$/.exec(name);
  if (!match) return null;
  const ext = match[4];
  return {
    id: match[1],
    w: Number(match[2]),
    h: Number(match[3]),
    ext,
    kind: kindForExt(ext),
    name,
    url: cloudPublicUrl(name),
  };
}

async function loadCloudPhotos() {
  const limit = 1000;
  let offset = 0;
  for (;;) {
    const res = await cloudRequest(`/object/list/${BUCKET}`, {
      method: 'POST',
      headers: cloudHeaders(true),
      body: JSON.stringify({
        prefix: '',
        limit,
        offset,
        sortBy: { column: 'created_at', order: 'desc' },
      }),
    });
    const batch = await res.json();
    if (!Array.isArray(batch) || !batch.length) break;

    for (const object of batch) {
      const parsed = parseCloudName(object.name);
      if (!parsed) continue;
      photos.push({
        ...parsed,
        size: object.metadata?.size || 0,
        at: Date.parse(object.created_at) || 0,
      });
    }

    if (batch.length < limit) break;
    offset += limit;
  }
}

/* ——— Общее ——— */

function publicPhoto(item, index) {
  return {
    id: item.id,
    kind: item.kind || kindForExt(item.ext),
    url: CLOUD ? item.url : `/photos/${item.id}.${item.ext}`,
    w: item.w,
    h: item.h,
    size: item.size,
    n: index + 1,
  };
}

async function handleUpload(req, res) {
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = MIME_TO_EXT[contentType];
  if (!ext) {
    json(res, 415, { error: 'Поддерживаются только JPG, PNG, WebP, GIF, AVIF, MP4, WebM, MOV' });
    return;
  }

  const kind = kindForExt(ext);
  const limit = maxSizeForKind(kind);
  const body = await readBody(req, limit);
  if (!body.length) {
    json(res, 400, { error: 'Пустой файл' });
    return;
  }

  const width = Math.min(20000, Math.max(1, parseInt(req.headers['x-width'], 10) || 1200));
  const height = Math.min(20000, Math.max(1, parseInt(req.headers['x-height'], 10) || 800));
  const id = crypto.randomUUID();

  if (CLOUD) {
    const name = `${id}_${width}x${height}.${ext}`;
    await cloudRequest(`/object/${BUCKET}/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: {
        ...cloudHeaders(false),
        'Content-Type': contentType,
        'x-upsert': 'false',
      },
      body,
    });

    const item = {
      id,
      ext,
      kind,
      w: width,
      h: height,
      size: body.length,
      at: Date.now(),
      name,
      url: cloudPublicUrl(name),
    };
    photos.unshift(item);
    json(res, 201, { ok: true, photo: publicPhoto(item, photos.length - 1) });
    return;
  }

  const file = `${id}.${ext}`;
  fs.writeFileSync(path.join(PHOTOS_DIR, file), body);
  const item = { id, ext, kind, w: width, h: height, size: body.length, at: Date.now() };
  photos.unshift(item);
  saveMeta();
  json(res, 201, { ok: true, photo: publicPhoto(item, photos.length - 1) });
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    json(res, 400, { error: 'Некорректный адрес' });
    return;
  }

  const pathname = url.pathname;

  res.headOnly = req.method === 'HEAD';
  res.rangeHeader = String(req.headers.range || '');
  const method = res.headOnly ? 'GET' : req.method;

  try {
    if (pathname === '/api/photos' && method === 'GET') {
      const offset = Math.max(0, parseInt(url.searchParams.get('offset'), 10) || 0);
      const limit = Math.min(120, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || PAGE_SIZE));
      const slice = photos.slice(offset, offset + limit);
      json(res, 200, {
        total: photos.length,
        photos: slice.map((item, i) => publicPhoto(item, offset + i)),
      });
      return;
    }

    if (pathname === '/api/photos' && method === 'POST') {
      await handleUpload(req, res);
      return;
    }

    if (pathname.startsWith('/photos/') && method === 'GET') {
      const name = decodeURIComponent(pathname.slice('/photos/'.length));
      if (!/^[a-f0-9-]{36}\.(jpg|png|webp|gif|avif|mp4|webm|mov|m4v)$/.test(name)) {
        json(res, 400, { error: 'Неверное имя файла' });
        return;
      }
      if (CLOUD) {
        const item = photos.find((photo) => `${photo.id}.${photo.ext}` === name);
        if (!item) {
          json(res, 404, { error: 'Файл не найден' });
          return;
        }
        res.writeHead(302, { Location: item.url });
        res.end();
        return;
      }
      const ext = name.split('.').pop().toLowerCase();
      sendFile(res, path.join(PHOTOS_DIR, name), EXT_TO_MIME[ext], 'public, max-age=31536000, immutable');
      return;
    }

    if (method === 'GET' && Object.hasOwn(STATIC_FILES, pathname)) {
      const [file, type] = STATIC_FILES[pathname];
      sendFile(res, resolveStatic(file), type, 'no-cache');
      return;
    }

    if (method === 'GET') {
      json(res, 404, { error: 'Страница не найдена' });
      return;
    }

    json(res, 405, { error: 'Метод не поддерживается' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, err.status || 500, { error: err.message || 'Ошибка сервера' });
  }
});

async function start() {
  if (CLOUD) {
    try {
      await loadCloudPhotos();
    } catch (err) {
      console.error('Не удалось получить список фото из Supabase:', err.message);
    }
  } else {
    loadLocalPhotos();
  }

  server.listen(PORT, () => {
    console.log(`ТЕНЬ. — галерея доступна на http://localhost:${PORT}`);
    console.log(
      CLOUD
        ? `Хранилище: Supabase, бакет «${BUCKET}», фото: ${photos.length}`
        : `Хранилище: локальное (${PHOTOS_DIR}), фото: ${photos.length}`
    );
  });
}

start();
