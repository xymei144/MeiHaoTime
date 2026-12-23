export function cleanMediaTitle(raw = '') {
  return String(raw || '')
    .replace(/【[^】]*】|\[[^\]]*\]/g, ' ')
    .replace(/\b(?:2160p|1080p|720p|480p|4K|8K|HD|BD|UHD|TS|TC)\b/gi, ' ')
    .replace(/(?:蓝光|超清|高清|标清|国语版?|粤语版?|日语版?|中文字幕|中字|双语|未删减|完整版)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSeasonEpisode(title = '') {
  const sMatch = title.match(/(?:\bS(?:eason\s*)?0*(\d+)(?=E|\b)|第\s*([零〇一二两三四五六七八九十百0-9]+)\s*季)/i);
  const eMatch = title.match(/(?:第\s*([零〇一二两三四五六七八九十百0-9]+)\s*[集话期]|(?:\bS\d+)?\bE(?:P)?\s*0*(\d+)\b)/i);
  return {
    season: sMatch ? parseCnNum(sMatch[1] || sMatch[2]) : null,
    episode: eMatch ? parseCnNum(eMatch[1] || eMatch[2]) : null
  };
}

function parseCnNum(s) {
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const map = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  if (s === '十') return 10;
  let val = 0;
  for (const ch of s) {
    if (map[ch] !== undefined) val = val * 10 + map[ch];
  }
  return val || null;
}

export function isLikelyTrailer(title = '') {
  return /(?:预告|預告|特辑|彩蛋|片花|花絮|先导|番外|特别篇|特别版|加长版|导演剪辑|trailer|preview|\b(?:OVA|OAD|SP)\d*\b)/i.test(String(title || ''));
}

export function scoreMatchCandidate(targetTitle, targetYear, candidateTitle, candidateSub = '') {
  const a = cleanMediaTitle(targetTitle).toLowerCase();
  const b = cleanMediaTitle(candidateTitle).toLowerCase();
  if (!a || !b) return 0;

  let score = 0;
  if (a === b) score += 100;
  else if (b.includes(a) || a.includes(b)) score += 60;

  if (targetYear && (candidateTitle.includes(targetYear) || candidateSub.includes(targetYear))) {
    score += 20;
  }
  if (isLikelyTrailer(candidateTitle) && !isLikelyTrailer(targetTitle)) {
    score -= 45;
  }
  return score;
}
