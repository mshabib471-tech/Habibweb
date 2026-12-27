export default async function handler(req, res) {
  const { brn, dob } = req.query;
  const base = process.env.API_URL;
  if (!base) return res.status(500).json({ success: false, message: "API_URL set kora nai" });
  const r = await fetch(`${base}?brn=${encodeURIComponent(brn)}&dob=${encodeURIComponent(dob)}`);
  const data = await r.json();
  res.status(200).json(data);
}
