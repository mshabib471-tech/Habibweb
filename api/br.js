export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }
  const toEnglishDigits = (s) =>
    String(s || "").replace(/[\u09E6-\u09EF]/g, (d) => String(d.charCodeAt(0) - 0x09E6));
  const brn = toEnglishDigits(req.query.brn).trim();
  const dob = String(req.query.dob || "").trim();
  if (!/^\d{17}$/.test(brn)) {
    return res.status(400).json({ success: false, message: "BRN must be 17 digits" });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return res.status(400).json({ success: false, message: "Date of birth must be YYYY-MM-DD" });
  }
  const base = (process.env.API_URL || "").trim();
  if (!base) return res.status(500).json({ success: false, message: "API_URL set kora nai" });

  // API_URL should be base only (no ?brn=...&dob=...); drop pasted sample params.
  let url;
  try {
    const u = new URL(base);
    u.searchParams.delete("brn");
    u.searchParams.delete("dob");
    u.searchParams.set("brn", brn);
    u.searchParams.set("dob", dob);
    url = u.toString();
  } catch {
    return res.status(500).json({
      success: false,
      message: "API_URL format thik nai - Vercel env e sudhu base URL bosan, ?brn= chara",
      diagnostic: { config: "invalid_api_url" },
    });
  }

  const diag = (r, text) => {
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    const head = text.slice(0, 200).trim().toLowerCase();
    const kind = !text.trim()
      ? "empty"
      : head.startsWith("<!doctype") || head.startsWith("<html") || ct.includes("text/html")
        ? "html"
        : ct.includes("json")
          ? "json"
          : "text";
    return { upstream_status: r.status, content_type: ct || "unknown", body_kind: kind, body_length: text.length };
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let r;
    try {
      r = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": "Habibifix/1.0" },
        redirect: "follow",
      });
    } finally {
      clearTimeout(timer);
    }
    const text = await r.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({
        success: false,
        message: "Upstream did not return valid data",
        diagnostic: diag(r, text),
      });
    }

    const pick = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : null);
    let record =
      pick(data.data) || pick(data.result) || pick(data.record) ||
      pick(data.person) || pick(data.info) || null;
    if (!record && Array.isArray(data.data) && data.data.length) record = pick(data.data[0]);
    if (!record && (data.nameBangla || data.nameEnglish || data.brn)) record = data;
    if (record && (record.data || record.result)) {
      record = pick(record.data) || pick(record.result) || record;
    }

    if (!r.ok) {
      return res.status(502).json({
        success: false,
        message: (data && data.message) || "Upstream error",
        diagnostic: diag(r, text),
      });
    }
    if (record) {
      return res.status(200).json({
        success: data.success !== false,
        message: data.message || "",
        data: record,
      });
    }
    return res.status(200).json({
      success: false,
      message: (data && data.message) || "No data found for this BRN and date of birth",
      diagnostic: { ...diag(r, text), shape_keys: Object.keys(data || {}).slice(0, 12) },
    });
  } catch (err) {
    const timedOut = err && err.name === "AbortError";
    return res.status(timedOut ? 504 : 502).json({
      success: false,
      message: timedOut ? "Upstream request timed out" : "Upstream request failed",
      diagnostic: { error: timedOut ? "timeout" : "network" },
    });
  }
}
