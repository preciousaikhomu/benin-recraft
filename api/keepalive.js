// Daily ping so the free Supabase project does not pause from inactivity.
// Called by the Vercel cron in vercel.json. Read-only; uses the public anon key.
const URL = 'https://derfmcoyspwtgdixcdtw.supabase.co/rest/v1/products?select=id&limit=1';
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRlcmZtY295c3B3dGdkaXhjZHR3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM0NDc2MDksImV4cCI6MjEwOTAyMzYwOX0.bVfi2HUKc99AE6rAVM6b1CSMsxODQdPrNnIQFJwJr-U';

module.exports = async (req, res) => {
  try {
    const r = await fetch(URL, { headers: { apikey: KEY, Authorization: 'Bearer ' + KEY } });
    res.status(r.ok ? 200 : 502).json({ ok: r.ok, status: r.status });
  } catch (e) {
    res.status(502).json({ ok: false });
  }
};
