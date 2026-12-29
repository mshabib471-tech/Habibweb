export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }
  const toEnglishDigits = (s) => String(s || "").replace(/[\u09E6-\u09EF]/g, (d) => String(d.charCodeAt(0) - 0x09E6));
  const brn = toEnglishDigits(req.query.brn).trim();
  const dob = String(req.query.dob || "").trim();
  if (!/^\d{17}$/.test(brn)) {
    return res.status(400).json({ success: false, message: "BRN must be 17 digits" });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return res.status(400).json({ success: false, message: "Date of birth must be YYYY-MM-DD" });
  }
  const base = process.env.API_URL;
  if (!base) return res.status(500).json({ success: false, message: "API_URL set kora nai" });
  const sep = base.includes("?") ? "&" : "?";
  const url = `${base}${sep}brn=${encodeURIComponent(brn)}&dob=${encodeURIComponent(dob)}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let r;
    try {
      r = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({ success: false, message: "Upstream did not return valid data" });
    }
    return res.status(r.ok ? 200 : 502).json(data);
  } catch (err) {
    const timedOut = err && err.name === "AbortError";
    return res.status(timedOut ? 504 : 502).json({
      success: false,
      message: timedOut ? "Upstream request timed out" : "Upstream request failed",
    });
  }
}
