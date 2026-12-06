// LEO AI STUDIO back end: password login + Fal AI queue proxy.
// Serves index.html, app.js and style.css from the same folder.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');

try { process.loadEnvFile && process.loadEnvFile(); } catch {}

const PORT = process.env.PORT || 3000;
const { STUDIO_PASSWORD, SESSION_SECRET, FAL_KEY } = process.env;
const TEXT_MODEL = process.env.FAL_TEXT_MODEL || 'fal-ai/kling-video/v2.1/master/text-to-video';
const IMAGE_MODEL = process.env.FAL_IMAGE_MODEL || 'fal-ai/kling-video/v2.1/standard/image-to-video';

if (!STUDIO_PASSWORD || !SESSION_SECRET) {
  console.error('Set STUDIO_PASSWORD and SESSION_SECRET (see .env.example).');
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '25mb' }));

// ---------- session (signed, httpOnly cookie) ----------
const COOKIE = 'leo_session';
const sign = v => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('base64url');
const sha = v => crypto.createHash('sha256').update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function readCookie(req, name) {
  const m = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : '';
}
function isAuthed(req) {
  const [exp, sig] = readCookie(req, COOKIE).split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, sign(exp));
}
function requireAuth(req, res, next) {
  if (!isAuthed(req)) return res.status(401).json({ error: 'Please unlock the studio first.' });
  next();
}

// ---------- login (with simple rate limit) ----------
const attempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const now = Date.now();
  const rec = attempts.get(ip) || { n: 0, reset: now + 15 * 60 * 1000 };
  if (now > rec.reset) { rec.n = 0; rec.reset = now + 15 * 60 * 1000; }
  if (rec.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!safeEqual(req.body?.password || '', STUDIO_PASSWORD)) {
    rec.n++; attempts.set(ip, rec);
    return res.status(401).json({ error: 'Wrong password.' });
  }
  attempts.delete(ip);
  const exp = String(now + 7 * 24 * 3600 * 1000);
  res.cookie(COOKIE, `${exp}.${sign(exp)}`, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 3600 * 1000,
  });
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });
app.get('/api/status', (req, res) => res.json({ authenticated: isAuthed(req) }));
app.get('/api/config', requireAuth, (req, res) => res.json({ configured: !!FAL_KEY }));

// ---------- reference image upload (returned as a data URI that Fal accepts) ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
app.post('/api/upload', requireAuth, (req, res) => {
  upload.single('image')(req, res, err => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Image is larger than 15 MB.' : 'Upload failed.' });
    const f = req.file;
    if (!f || !['image/png', 'image/jpeg', 'image/webp'].includes(f.mimetype)) {
      return res.status(400).json({ error: 'Use a PNG, JPG or WEBP image.' });
    }
    res.json({ url: `data:${f.mimetype};base64,${f.buffer.toString('base64')}` });
  });
});

// ---------- Fal AI queue ----------
const jobs = new Map(); // request_id -> { statusUrl, responseUrl }
const falHeaders = { Authorization: `Key ${FAL_KEY}`, 'Content-Type': 'application/json' };
const falError = async r => {
  const d = await r.json().catch(() => ({}));
  const detail = d.detail;
  return (Array.isArray(detail) ? detail.map(x => x.msg).join('; ') : detail) || d.error || `Provider error (${r.status})`;
};

app.post('/api/generate', requireAuth, async (req, res) => {
  try {
    if (!FAL_KEY) return res.status(500).json({ error: 'FAL_KEY is not configured on the server.' });
    const { prompt, mode, imageUrl, aspectRatio, duration, negativePrompt, seed } = req.body || {};
    if (!prompt || !String(prompt).trim()) return res.status(400).json({ error: 'Write a prompt first.' });
    if (String(prompt).length > 2000) return res.status(400).json({ error: 'Prompt is longer than 2000 characters.' });

    const isImage = mode === 'image';
    if (isImage && !imageUrl) return res.status(400).json({ error: 'Upload a reference image first.' });

    const input = { prompt: String(prompt).trim(), duration: ['5', '10'].includes(String(duration)) ? String(duration) : '5' };
    if (isImage) input.image_url = imageUrl;
    else input.aspect_ratio = ['16:9', '9:16', '1:1'].includes(aspectRatio) ? aspectRatio : '16:9';
    if (negativePrompt && String(negativePrompt).trim()) input.negative_prompt = String(negativePrompt).trim();
    if (seed !== '' && seed != null && Number.isFinite(Number(seed))) input.seed = Number(seed);

    const model = isImage ? IMAGE_MODEL : TEXT_MODEL;
    const r = await fetch(`https://queue.fal.run/${model}`, { method: 'POST', headers: falHeaders, body: JSON.stringify(input) });
    if (!r.ok) return res.status(502).json({ error: await falError(r) });
    const d = await r.json();

    const base = `https://queue.fal.run/${model.split('/').slice(0, 2).join('/')}/requests/${d.request_id}`;
    jobs.set(d.request_id, { statusUrl: d.status_url || `${base}/status`, responseUrl: d.response_url || base });
    if (jobs.size > 500) jobs.delete(jobs.keys().next().value);
    res.json({ id: d.request_id });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not reach the video provider.' });
  }
});

app.get('/api/jobs/:id', requireAuth, async (req, res) => {
  try {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found (the server may have restarted). Check your Fal dashboard.' });
    const s = await fetch(job.statusUrl, { headers: falHeaders });
    if (!s.ok) return res.status(502).json({ error: await falError(s) });
    const st = await s.json();
    if (st.status !== 'COMPLETED') return res.json({ status: st.status || 'IN_PROGRESS' });

    const r = await fetch(job.responseUrl, { headers: falHeaders });
    if (!r.ok) return res.json({ status: 'FAILED', error: await falError(r) });
    res.json({ status: 'COMPLETED', result: await r.json() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Could not check job status.' });
  }
});

// ---------- static front end (only these three files are public) ----------
for (const f of ['app.js', 'style.css']) app.get('/' + f, (req, res) => res.sendFile(path.join(__dirname, f)));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.listen(PORT, () => console.log(`LEO AI STUDIO running on http://localhost:${PORT}`));
