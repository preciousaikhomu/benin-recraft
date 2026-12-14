// Listing assistant: turns one product photo into a marketplace-ready listing draft.
// Only signed-in, approved makers (or admins) can use it. Capped per user per day.
// Needs the AI_GATEWAY_API_KEY environment variable (Vercel AI Gateway key).

const SUPA = 'https://derfmcoyspwtgdixcdtw.supabase.co';
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRlcmZtY295c3B3dGdkaXhjZHR3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0NDc2MDksImV4cCI6MjEwOTAyMzYwOX0.bVfi2HUKc99AE6rAVM6b1CSMsxODQdPrNnIQFJwJr-U';
const GATEWAY = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const MODEL = 'anthropic/claude-haiku-5.5';
const DAILY_LIMIT = 20;
const MAX_IMAGE_CHARS = 1500000;
const CATEGORIES = ['Bags & Accessories', 'Footwear', 'Mats & Floor Coverings', 'Home & Decor', 'Other'];
const CHANNELS = {
  shop: 'the Benin ReCraft online shop',
  jumia: 'Jumia Nigeria (concise, clear, local buyers)',
  ebay: 'eBay for international buyers (title under 80 characters, clear about what is and is not included)',
  amazon_handmade: 'Amazon Handmade (describe the handmade process only if the maker stated it)'
};

const SYSTEM = `You write product listings for handmade goods from Benin City, Nigeria, sold on online marketplaces.
You receive one photo and optional facts from the maker.

Rules:
- Describe only what is visible in the photo or stated by the maker.
- Never invent materials, sizes, colours you cannot see, brands, certifications, weights or performance claims such as waterproof or durable.
- Say a product is recycled, upcycled or made from a specific recycled material ONLY if the maker's facts say so. Otherwise leave that out and add a question to needs_check.
- Plain, specific, honest English. No hype, no emojis, no hashtags.
- If the photo does not show a physical product, reply with exactly {"error":"not_a_product"}.

Reply with ONLY a JSON object with these keys:
title: string, at most 80 characters: item type, main material if known, colour, key feature.
category: one of ${CATEGORIES.map(c => '"' + c + '"').join(', ')}.
description: string, 70 to 130 words, two short paragraphs.
bullet_points: array of 3 to 5 short factual lines.
materials_used: string, empty if unknown.
culture_story: string, 1 to 3 sentences, only if the maker's notes give a story or inspiration, otherwise empty.
keywords: array of 6 to 10 search phrases a buyer would type.
care: string, short care advice only if the material is known, otherwise empty.
needs_check: array of short questions the maker must answer before publishing, such as size, weight, material, colour options, stock.`;

const send = (res, status, body) => { res.status(status).setHeader('Cache-Control', 'no-store'); res.json(body); };
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ').trim().slice(0, n);
const list = (v, maxItems, maxLen) => (Array.isArray(v) ? v : []).map(x => clip(x, maxLen)).filter(Boolean).slice(0, maxItems);

function parseModelJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return send(res, 401, { error: 'Please sign in first.' });

  const key = process.env.AI_GATEWAY_API_KEY;
  if (!key) return send(res, 503, { error: 'The listing assistant is not switched on yet. The site owner needs to add the AI key.' });

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const image = typeof body.image === 'string' ? body.image : '';
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > MAX_IMAGE_CHARS) {
    return send(res, 400, { error: 'Send one JPG, PNG or WebP photo under about 1 MB.' });
  }
  const channel = Object.prototype.hasOwnProperty.call(CHANNELS, body.channel) ? body.channel : 'shop';
  const materials = clip(body.materials, 200);
  const notes = clip(body.notes, 800);
  const priceNum = Number(body.price);
  const price = Number.isFinite(priceNum) && priceNum >= 0 && priceNum < 1e9 ? priceNum : null;

  const hdr = { apikey: ANON, Authorization: 'Bearer ' + token };
  try {
    // 1. Who is this?
    const u = await fetch(SUPA + '/auth/v1/user', { headers: hdr });
    if (!u.ok) return send(res, 401, { error: 'Your session has expired. Please sign in again.' });
    const user = await u.json();
    if (!user || !user.id) return send(res, 401, { error: 'Please sign in again.' });

    // 2. Approved maker or admin only
    const p = await fetch(SUPA + '/rest/v1/profiles?select=role,status&id=eq.' + encodeURIComponent(user.id), { headers: hdr });
    const prof = p.ok ? (await p.json())[0] : null;
    const allowed = prof && (prof.role === 'admin' || (prof.role === 'maker' && prof.status === 'approved'));
    if (!allowed) return send(res, 403, { error: 'The listing assistant is for approved makers.' });

    // 3. Daily limit (counted per user, under row-level security)
    const ins = await fetch(SUPA + '/rest/v1/ai_listing_usage', {
      method: 'POST', headers: { ...hdr, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({})
    });
    if (!ins.ok) return send(res, 500, { error: 'Could not check your daily limit. Try again.' });
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const c = await fetch(SUPA + '/rest/v1/ai_listing_usage?select=id&created_at=gte.' + encodeURIComponent(since), {
      headers: { ...hdr, Prefer: 'count=exact', Range: '0-0' }
    });
    const total = parseInt(String(c.headers.get('content-range') || '').split('/')[1], 10);
    if (Number.isFinite(total) && total > DAILY_LIMIT) {
      return send(res, 429, { error: 'You have used your ' + DAILY_LIMIT + ' listings for today. Try again tomorrow.' });
    }

    // 4. Ask the model
    const facts = [
      'Write this listing for ' + CHANNELS[channel] + '.',
      materials ? 'Maker says it is made from: ' + materials : 'The maker did not say what it is made from.',
      price != null ? 'Price: NGN ' + price : '',
      notes ? 'Maker notes: ' + notes : ''
    ].filter(Boolean).join('\n');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 28000);
    let ai;
    try {
      ai = await fetch(GATEWAY, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        signal: ctl.signal,
        body: JSON.stringify({
          model: MODEL, max_tokens: 1400, temperature: 0.3,
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: [{ type: 'text', text: facts }, { type: 'image_url', image_url: { url: image } }] }
          ]
        })
      });
    } finally { clearTimeout(timer); }
    if (!ai.ok) return send(res, 502, { error: 'The AI service could not write the listing. Try again in a minute.' });
    const out = await ai.json();
    const raw = out && out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content;
    const j = parseModelJson(typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map(x => x && x.text || '').join('') : '');
    if (!j) return send(res, 502, { error: 'The AI reply could not be read. Try again.' });
    if (j.error === 'not_a_product') return send(res, 422, { error: 'That photo does not show a product. Use a clear photo of one item.' });

    // 5. Clean what comes back; the browser escapes it again when showing it.
    const title = clip(j.title, 80);
    if (!title) return send(res, 502, { error: 'The AI reply was incomplete. Try again.' });
    return send(res, 200, {
      title,
      category: CATEGORIES.includes(j.category) ? j.category : 'Other',
      description: clip(j.description, 1500),
      bullet_points: list(j.bullet_points, 6, 200),
      materials_used: clip(j.materials_used, 300),
      culture_story: clip(j.culture_story, 600),
      keywords: list(j.keywords, 12, 60),
      care: clip(j.care, 300),
      needs_check: list(j.needs_check, 8, 200),
      channel
    });
  } catch (e) {
    return send(res, 500, { error: 'Something went wrong. Try again.' });
  }
};
