// 서울(icn1)에서 OpenDART로 요청을 전달하는 중계 함수
// 주소 예: https://내프로젝트.vercel.app/api/dart?path=fnlttMultiAcnt.json&crtfc_key=...
const zlib = require("zlib");

const DART = "https://opendart.fss.or.kr/api/";
const JSON_PATHS = new Set(["fnlttMultiAcnt.json", "stockTotqySttus.json"]);

// corpCode.xml(zip)에서 첫 파일을 꺼냄
function unzipFirst(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("zip 아님");
  const cd = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error("zip 구조 오류");
  const method = buf.readUInt16LE(cd + 10);
  const size = buf.readUInt32LE(cd + 20);
  const local = buf.readUInt32LE(cd + 42);
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const data = buf.subarray(start, start + size);
  return method === 0 ? data : zlib.inflateRawSync(data);
}

const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const unescape = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENT[m]);
const pick = (re, s) => { const m = re.exec(s); return m ? unescape(m[1].trim()) : ""; };
const RE_CORP = /<corp_code>([^<]*)<\/corp_code>/;
const RE_NAME = /<corp_name>([^<]*)<\/corp_name>/;
const RE_STOCK = /<stock_code>([^<]*)<\/stock_code>/;

// 상장사만 골라 작은 JSON으로
function listedCorps(xml) {
  const out = [];
  const re = /<list>([\s\S]*?)<\/list>/g;
  let m;
  while ((m = re.exec(xml))) {
    const stock = pick(RE_STOCK, m[1]);
    if (stock) out.push({ stock_code: stock, corp_code: pick(RE_CORP, m[1]), name: pick(RE_NAME, m[1]) });
  }
  return out;
}

module.exports = async (req, res) => {
  const { path, ...params } = req.query || {};
  const token = process.env.RELAY_TOKEN;
  if (token && req.headers["x-relay-token"] !== token) {
    return res.status(401).json({ status: "401", message: "중계 토큰이 맞지 않아요" });
  }
  if (path !== "corpList" && !JSON_PATHS.has(path)) {
    return res.status(400).json({ status: "400", message: "허용되지 않은 요청이에요" });
  }
  const upstream = path === "corpList" ? "corpCode.xml" : path;
  const url = DART + upstream + "?" + new URLSearchParams(params).toString();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(25000) });
    const buf = Buffer.from(await r.arrayBuffer());
    if (path !== "corpList") {
      res.setHeader("content-type", "application/json; charset=utf-8");
      return res.status(r.status).send(buf);
    }
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) {
      // zip이 아니면 DART가 보낸 오류(JSON/XML)를 그대로 전달
      const text = buf.toString("utf8");
      const status = /<status>([^<]*)<\/status>/.exec(text);
      const message = /<message>([^<]*)<\/message>/.exec(text);
      if (status) return res.status(200).json({ status: status[1], message: message ? message[1] : "" });
      res.setHeader("content-type", "application/json; charset=utf-8");
      return res.status(200).send(buf);
    }
    return res.status(200).json({ status: "000", list: listedCorps(unzipFirst(buf).toString("utf8")) });
  } catch (e) {
    return res.status(502).json({ status: "502", message: "DART 연결 실패: " + e.name });
  }
};
