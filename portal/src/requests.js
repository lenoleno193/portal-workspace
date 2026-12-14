// PM の返事から「直す担当への依頼」の塊を見つける
//   [依頼]
//   （指示の本文）
//   [/依頼]
const BLOCK_RE = /\[依頼\]\s*([\s\S]*?)\s*\[\/依頼\]/g;
const MAX_REQUESTS = 3;
export const MAX_REQUEST_TEXT = 2000;

// 戻り値：{ text: 塊を除いた返事, requests: [指示の本文, ...] }
export function splitRequests(reply) {
  const requests = [];
  const text = String(reply ?? '')
    .replace(BLOCK_RE, (_all, body) => {
      const t = body.trim();
      if (t && requests.length < MAX_REQUESTS) requests.push(t.slice(0, MAX_REQUEST_TEXT));
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, requests };
}
