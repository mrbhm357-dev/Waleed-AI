'use strict';

require('dotenv').config();
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');

const app = express();
const port = Number(process.env.PORT || 3000);
const publicDir = path.join(__dirname, '..', 'public');
const apiBase = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const uploadLimit = Math.max(1, Number(process.env.MAX_UPLOAD_MB || 10)) * 1024 * 1024;

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '12mb' }));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 25, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(publicDir));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: uploadLimit, files: 1 },
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ];
    cb(allowed.includes(file.mimetype) ? null : new Error('نوع الملف غير مدعوم. ارفع PDF أو DOCX أو TXT.'), allowed.includes(file.mimetype));
  }
});

function requireApiKey(res) {
  const key = process.env.AI_API_KEY;
  if (!key || key === 'ضع_مفتاح_API_هنا') {
    res.status(503).json({ error: 'لم يتم إعداد مفتاح الذكاء الاصطناعي على الخادم. أضف AI_API_KEY في إعدادات الاستضافة.' });
    return null;
  }
  return key;
}

function providerError(data, status) {
  return data?.error?.message || `استجابة المزود: ${status}`;
}

app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'Waleed AI' }));

app.post('/api/chat', async (req, res) => {
  const key = requireApiKey(res);
  if (!key) return;
  try {
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 40) {
      return res.status(400).json({ error: 'المحادثة غير صالحة أو طويلة جداً.' });
    }
    const clean = messages.map(m => {
      if (!m || !['system', 'user', 'assistant'].includes(m.role) ||
          !(typeof m.content === 'string' || Array.isArray(m.content))) throw new Error('صيغة رسالة غير صحيحة.');
      return { role: m.role, content: m.content };
    });
    const upstream = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.AI_MODEL || 'gpt-4.1-mini',
        messages: clean,
        temperature: 0.7
      })
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return res.status(502).json({ error: providerError(data, upstream.status) });
    const reply = data?.choices?.[0]?.message?.content;
    if (!reply) return res.status(502).json({ error: 'لم يصل نص رد مفهوم من المزود.' });
    res.json({ reply });
  } catch (e) {
    res.status(400).json({ error: e.message || 'تعذر تنفيذ الطلب.' });
  }
});

app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'اختر ملفاً أولاً.' });
    const name = req.file.originalname || 'document';
    let extracted = '';
    if (req.file.mimetype === 'application/pdf') {
      const parsed = await pdfParse(req.file.buffer);
      extracted = parsed.text || '';
    } else if (req.file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const parsed = await mammoth.extractRawText({ buffer: req.file.buffer });
      extracted = parsed.value || '';
    } else {
      extracted = req.file.buffer.toString('utf8');
    }
    extracted = extracted.trim().slice(0, 60_000);
    if (!extracted) return res.status(422).json({ error: 'لم أستطع استخراج نص من الملف. قد يكون PDF ممسوحاً ضوئياً كصورة.' });
    res.json({ name, text: extracted, truncated: extracted.length >= 60_000 });
  } catch (e) {
    res.status(400).json({ error: `تعذرت قراءة الملف: ${e.message}` });
  }
});

app.post('/api/image', async (req, res) => {
  const key = requireApiKey(res);
  if (!key) return;
  try {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt || prompt.length > 4000) return res.status(400).json({ error: 'اكتب وصفاً للصورة (حتى 4000 حرف).' });
    const upstream = await fetch(`${apiBase}/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.AI_IMAGE_MODEL || 'gpt-image-1',
        prompt,
        size: '1024x1024'
      })
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return res.status(502).json({ error: providerError(data, upstream.status) });
    const item = data?.data?.[0];
    if (item?.b64_json) return res.json({ image: `data:image/png;base64,${item.b64_json}` });
    if (item?.url) return res.json({ image: item.url });
    res.status(502).json({ error: 'لم يرجع المزود صورة قابلة للعرض.' });
  } catch (e) {
    res.status(500).json({ error: e.message || 'تعذر توليد الصورة.' });
  }
});

app.get('*', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));
app.use((err, _req, res, _next) => {
  res.status(400).json({ error: err.message || 'طلب غير صالح.' });
});

app.listen(port, () => console.log(`Waleed AI listening on ${port}`));
