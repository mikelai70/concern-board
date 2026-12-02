// logic.js — 業務規則（純函式）。不碰 DOM、不碰 Firebase，可以在 Node 單獨測試。
// 規則編號見 docs/spec.md B1（T1～T22、R1～R6）與 B6。

export const TOOL = 'concern-board';
export const SCHEMA_VERSION = 1;
export const MAX_GROUPS = 8;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉容易混淆的 I、O、0、1

// ---------- 小工具 ----------
const entries = (obj) => Object.entries(obj || {});
// Firebase 會把數字 key 的物件存成陣列（{1:true,3:true} → [null,true,null,true]），所以只取值為 true 的 key
const groupKeys = (item) => Object.entries((item && item.groups) || {}).filter(([, v]) => v === true)
  .map(([k]) => Number(k)).filter((n) => n > 0).sort((a, b) => a - b);
const isActive = (item) => item && item.status === 'active';

/** 組別顯示文字：{1:true,3:true} → 「第 1、3 組」 */
export function groupLabel(groups) {
  const keys = groupKeys({ groups });
  return keys.length ? `第 ${keys.join('、')} 組` : '';
}

// ---------- T18：題目文字 ----------
/** 去除前後空白後檢查必填與長度上限。 */
export function normalizeItemText(text, maxLength = 150) {
  const value = String(text ?? '').trim();
  if (!value) return { ok: false, value, error: '題目必填' };
  if ([...value].length > maxLength) return { ok: false, value, error: `題目上限 ${maxLength} 字` };
  return { ok: true, value, error: null };
}

// ---------- T19：PIN ----------
export function isValidPin(pin) {
  return /^\d{6}$/.test(String(pin ?? ''));
}

// ---------- 場次代碼 ----------
/** 產生 6 碼場次代碼；random 預設用 Math.random，測試時可以注入。 */
export function generateCode(random = Math.random) {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_CHARS[Math.floor(random() * CODE_CHARS.length)];
  return s;
}
export function isValidCode(code) {
  return new RegExp(`^[${CODE_CHARS}]{6}$`).test(String(code ?? ''));
}

// ---------- T3：投票者姓名 ----------
export function normalizeName(name) {
  return String(name ?? '').trim();
}
/** 同組同名（不分大小寫、去除前後空白）且不是自己時，回傳 true。 */
export function isDuplicateName(participants, name, group, selfUid) {
  const n = normalizeName(name).toLowerCase();
  return entries(participants).some(([uid, p]) =>
    uid !== selfUid && Number(p.group) === Number(group) && normalizeName(p.name).toLowerCase() === n);
}
/** 同組又同名的清單：[{ group, name, uids: [...] }] */
export function dupNameWarnings(participants) {
  const map = new Map();
  for (const [uid, p] of entries(participants)) {
    const key = `${Number(p.group)}|${normalizeName(p.name).toLowerCase()}`;
    if (!map.has(key)) map.set(key, { group: Number(p.group), name: normalizeName(p.name), uids: [] });
    map.get(key).uids.push(uid);
  }
  return [...map.values()].filter((w) => w.uids.length > 1)
    .sort((a, b) => a.group - b.group || a.name.localeCompare(b.name, 'zh-Hant'));
}

// ---------- T2、T8：誰能編輯哪一題 ----------
/**
 * 小幫手能不能編輯（新增、修改、刪除）這一題。
 * 收集階段只能編輯本組（新題目也必須屬於本組）；合併階段可以編輯所有組；其他階段（含投票）一律不行。
 */
export function canHelperEdit(phaseType, helperGroup, item) {
  if (phaseType === 'merge') return true;
  if (phaseType !== 'collect') return false;
  if (!item) return true; // 新增本組的題目
  return Boolean(item.groups && item.groups[String(helperGroup)]);
}

/**
 * 小幫手對一題能做哪些事（畫面依此顯示按鈕）。
 * 合併、拆回、刪除合併後的題目只在合併階段（A5、T20）；複製到另一類依 T24（收集限本組、合併所有組，合併後的題目不行）。
 */
export function helperActions(phaseType, helperGroup, item) {
  const edit = canHelperEdit(phaseType, helperGroup, item);
  const merged = Boolean(item && item.sources);
  const inMerge = phaseType === 'merge';
  return {
    edit,
    split: edit && Boolean(item) && isActive(item) && !merged,
    select: inMerge && Boolean(item) && isActive(item),
    unmerge: inMerge && merged,
    delete: edit && (!merged || inMerge),
  };
}

// ---------- T10：組數 ----------
/** 已使用的最大組號（題目、參與者、選票都算）；沒有時是 0。 */
export function maxUsedGroup(session) {
  let max = 0;
  for (const [, item] of entries(session && session.items)) for (const g of groupKeys(item)) max = Math.max(max, g);
  for (const [, p] of entries(session && session.participants)) max = Math.max(max, Number(p.group) || 0);
  for (const [, byUid] of entries(session && session.votes)) for (const [, v] of entries(byUid)) max = Math.max(max, Number(v.group) || 0);
  return max;
}
/** 組數是否可以設定：1～max（最多 8），且不小於已使用的最大組號。 */
export function validateGroupCount(count, config, session) {
  const n = Number(count);
  const max = Math.min(MAX_GROUPS, Number(config && config.groups && config.groups.max) || MAX_GROUPS);
  if (!Number.isInteger(n) || n < 1 || n > max) return { ok: false, error: `組數必須是 1～${max}` };
  const used = maxUsedGroup(session);
  if (n < used) return { ok: false, error: `已經用到第 ${used} 組，組數不能小於 ${used}` };
  return { ok: true, error: null };
}

// ---------- R1 ----------
export function maxVotes(config, items, cat) {
  const n = entries(items).filter(([, it]) => isActive(it) && it.cat === cat).length;
  return Math.min(Number(config.vote.maxPerVoter), n);
}

// ---------- 投票（R1、T4） ----------
const VOTE_KEYS = ['v1', 'v2', 'v3'];
/** 選票裡選了哪些題目（依 v1、v2、v3 順序） */
export function ballotIds(ballot) {
  return VOTE_KEYS.map((k) => ballot && ballot[k]).filter(Boolean);
}
/**
 * 檢查參與者勾選的題目：至少 1 題、最多 maxVotes 題（R1）、不重複、都是該類 active 題目。
 * 通過時回傳 ballot＝{ v1, v2, v3 }（只含有選的）。
 */
export function validateBallot(config, items, cat, ids) {
  const list = (ids || []).filter(Boolean);
  if (new Set(list).size !== list.length) return { ok: false, error: '同一題只能選一次', ballot: null };
  if (list.length < 1) return { ok: false, error: '請至少選 1 題', ballot: null };
  const max = maxVotes(config, items, cat);
  if (list.length > max) return { ok: false, error: `最多選 ${max} 題`, ballot: null };
  if (list.some((id) => !isActive(items && items[id]) || items[id].cat !== cat)) {
    return { ok: false, error: '有題目已經不在這一類的投票清單，請重新選擇', ballot: null };
  }
  return { ok: true, error: null, ballot: Object.fromEntries(list.map((id, i) => [VOTE_KEYS[i], id])) };
}
/**
 * T30：主持人在結果階段調整選票。action：'edit'（修改）、'delete'（刪除）、'add'（代為投票）。
 * 回傳 { ok, error, ballot, log }：ballot 是要寫入的選票（刪除時 null，不含時間欄位），
 * log 是要寫入 voteLog 的紀錄（不含 at）。時間欄位由呼叫端用伺服器時間補上。
 * opts：{ voterId（add 時必須以 host- 開頭）, ids, name, group, by }
 */
export function planBallotAdjust(config, items, votes, phaseType, cat, action, opts = {}) {
  const fail = (error) => ({ ok: false, error, ballot: null, log: null });
  if (phaseType !== 'results') return fail('只有在結果階段才能調整選票');
  if (!config.categories.some((c) => c.key === cat)) return fail('分類不存在');
  const id = opts.voterId;
  const before = votes && votes[id];
  const pick = (b) => (b ? Object.fromEntries(VOTE_KEYS.filter((k) => b[k]).map((k) => [k, b[k]])) : null);
  const base = { action, cat, voterId: id, by: opts.by ?? null };
  if (action === 'delete') {
    if (!before) return fail('找不到這張選票');
    return { ok: true, error: null, ballot: null, log: { ...base, name: before.name, group: before.group, before: pick(before), after: null } };
  }
  const v = validateBallot(config, items, cat, opts.ids);
  if (!v.ok) return fail(v.error);
  if (action === 'edit') {
    if (!before) return fail('找不到這張選票');
    const ballot = { name: before.name, group: Number(before.group), ...v.ballot, hostEdited: true };
    return { ok: true, error: null, ballot, log: { ...base, name: before.name, group: Number(before.group), before: pick(before), after: v.ballot } };
  }
  if (action === 'add') {
    if (!String(id || '').startsWith('host-')) return fail('代投的選票代號必須以 host- 開頭');
    if (before) return fail('這個代號已經有選票');
    const name = normalizeName(opts.name);
    const group = Number(opts.group);
    if (!name || name.length > 30) return fail('請輸入姓名（30 字以內）');
    if (!Number.isInteger(group) || group < 1) return fail('請選擇組別');
    return { ok: true, error: null, ballot: { name, group, ...v.ballot, hostEdited: true }, log: { ...base, name, group, before: null, after: v.ballot } };
  }
  return fail(`不認得的動作：${action}`);
}
/** 選票的備註（T30）：主持人代投／主持人修改／空字串 */
export function ballotNote(voterId, ballot) {
  if (String(voterId).startsWith('mock-')) return '模擬'; // T42
  if (!ballot || !ballot.hostEdited) return '';
  return String(voterId).startsWith('host-') ? '主持人代投' : '主持人修改';
}

/** 某一類的投票人數 */
export function voterCount(votes) {
  return Object.keys(votes || {}).length;
}

// ---------- T6：占比（小數點後一位、最大餘數法） ----------
/**
 * 回傳和輸入同順序的占比（例如 25.7），加總剛好 100.0；總數 0 時全部 null。
 * 先把千分比全部捨去，差額每次 0.1 依序補給捨去部分最大的項目（相同時補給排在前面的）。
 * 用整數運算，避免浮點誤差。
 */
export function percentShares(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return counts.map(() => null);
  const base = counts.map((c) => Math.floor((c * 1000) / total));
  const rem = counts.map((c, i) => c * 1000 - base[i] * total); // 餘數 × total
  let left = 1000 - base.reduce((a, b) => a + b, 0);
  const order = counts.map((_, i) => i).sort((a, b) => rem[b] - rem[a] || a - b);
  for (const i of order) { if (left <= 0) break; if (rem[i] > 0) { base[i] += 1; left -= 1; } }
  return base.map((t) => t / 10);
}

// ---------- R3 ----------
/** competition ranking：同票同名次，下一名跳號。回傳和輸入同順序的名次。 */
export function rankCompetition(counts) {
  return counts.map((c) => 1 + counts.filter((x) => x > c).length);
}

// ---------- R2～R4 ----------
/**
 * 計票。只計算該類 active 的項目；指向非 active（或別類）項目的票忽略。
 * votes：{ uid: { v1, v2, v3, ... } }（該類的選票）
 * 回傳依票數由高到低、同票依文字排序。
 */
export function tally(items, votes, cat, voteCfg = {}) {
  const topN = voteCfg.priorityTopN ?? 3;
  const minVotes = voteCfg.priorityMinVotes ?? 1;
  const list = entries(items).filter(([, it]) => isActive(it) && it.cat === cat)
    .map(([id, it]) => ({ id, text: it.text, groups: it.groups || {}, votes: 0 }));
  const byId = new Map(list.map((r) => [r.id, r]));
  for (const [, ballot] of entries(votes)) {
    const picked = new Set();
    for (const k of ['v1', 'v2', 'v3']) {
      const id = ballot && ballot[k];
      if (!id || picked.has(id)) continue; // 一題最多一票
      picked.add(id);
      const row = byId.get(id);
      if (row) row.votes += 1;
    }
  }
  list.sort((a, b) => b.votes - a.votes || String(a.text).localeCompare(String(b.text), 'zh-Hant'));
  const total = list.reduce((s, r) => s + r.votes, 0);
  const ranks = rankCompetition(list.map((r) => r.votes));
  const shares = percentShares(list.map((r) => r.votes));
  return list.map((r, i) => ({
    ...r,
    pct: shares[i],
    rank: ranks[i],
    priority: ranks[i] <= topN && r.votes >= minVotes,
  }));
}

// ---------- R6：合併、拆回 ----------
/**
 * 合併 2 題以上的 active 項目成為一個新項目。
 * 回傳 { id, item, updates }：updates 是要寫入 items/ 的變更（新項目＋來源改為 merged）。
 * opts：{ newId, uid, now }（id 與時間由呼叫端提供，保持純函式）。
 */
/** 能不能合併：2 題以上、都是 active、同一分類（T23）。 */
export function canMerge(items, ids) {
  const uniq = [...new Set(ids || [])];
  if (uniq.length < 2) return { ok: false, error: '至少要選 2 題才能合併' };
  if (uniq.some((id) => !isActive(items && items[id]))) return { ok: false, error: '有題目不存在或已經被合併' };
  const cats = new Set(uniq.map((id) => items[id].cat));
  if (cats.size > 1) return { ok: false, error: '不同分類的題目不能合併，請先把分類改成一致' };
  return { ok: true, error: null };
}

export function mergeItems(items, ids, text, opts = {}) {
  const check = canMerge(items, ids);
  if (!check.ok) throw new Error(check.error);
  const uniq = [...new Set(ids)];
  const sources = uniq.map((id) => [id, items[id]]);
  const cat = sources[0][1].cat;
  const t = normalizeItemText(text, opts.maxLength);
  if (!t.ok) throw new Error(t.error);
  const id = opts.newId;
  if (!id) throw new Error('缺少新項目的 id');
  const groups = {};
  for (const [, it] of sources) for (const g of groupKeys(it)) groups[String(g)] = true;
  const now = opts.now ?? null;
  const item = {
    text: t.value,
    cat,
    groups,
    status: 'active',
    sources: Object.fromEntries(uniq.map((s) => [s, true])),
    createdBy: opts.uid ?? null,
    createdGroup: opts.group ?? null,
    createdAt: now, updatedAt: now, updatedBy: opts.uid ?? null,
  };
  const updates = { [id]: item };
  for (const [sid, it] of sources) updates[sid] = { ...it, status: 'merged', mergedInto: id, updatedAt: now, updatedBy: opts.uid ?? null };
  return { id, item, updates };
}

/**
 * T32、T38：合併題目的原始來源（來源本身是合併題時，展開到最原始的題目）。
 * 回傳 [{ id, text, groups, group }]，依組別、建立時間排序；group 是第一個組號（原始題目只屬於一組）。
 * onlyGroup：只留屬於該組的原始題目（T39，大組分享依組別顯示時用）。
 */
export function originalSources(items, id, onlyGroup = null) {
  const out = [];
  const seen = new Set();
  const walk = (x) => {
    if (seen.has(x)) return;
    seen.add(x);
    const it = items[x];
    if (!it) return;
    if (it.sources) { Object.keys(it.sources).forEach(walk); return; }
    out.push({ id: x, text: it.text, groups: it.groups || {}, group: groupKeys(it)[0] ?? null, createdAt: it.createdAt });
  };
  const root = items[id];
  if (!root || !root.sources) return [];
  Object.keys(root.sources).forEach(walk);
  const list = onlyGroup === null ? out : out.filter((s) => s.groups && s.groups[String(onlyGroup)]);
  return list.sort((a, b) => (a.group ?? 99) - (b.group ?? 99) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || a.id.localeCompare(b.id));
}
/** T34、T39：合併標籤，例如「合併（第 1、2、4、5 組）」；不是合併題時回傳空字串。 */
export function mergeLabel(item) {
  return item && item.sources ? `合併（${groupLabel(item.groups)}）` : '';
}
/** 來源條列的一行：「第 X 組：原始題目」 */
export function sourceLine(src) {
  return `${groupLabel(src.groups) || '（組別不明）'}：${src.text}`;
}

/** 拆回一層：來源恢復 active、移除 mergedInto；刪除合併後的項目。回傳 updates（被刪的值為 null）。 */
export function unmerge(items, id, opts = {}) {
  const merged = items[id];
  if (!merged || !merged.sources) throw new Error('這一題不是合併產生的');
  const now = opts.now ?? null;
  const updates = { [id]: null };
  for (const sid of Object.keys(merged.sources)) {
    const src = items[sid];
    if (!src) continue;
    const { mergedInto, ...rest } = src;
    updates[sid] = { ...rest, status: 'active', updatedAt: now, updatedBy: opts.uid ?? null };
  }
  return updates;
}

/**
 * T20：刪除項目。一般項目直接刪除。合併產生的項目：
 * mode='unmerge'（預設）＝拆回一層；mode='cascade'＝連同所有來源（含來源的來源）一起刪除。
 * 回傳要寫入 items/ 的變更（被刪的值為 null）。
 */
export function deleteItem(items, id, mode = 'unmerge', opts = {}) {
  const it = items[id];
  if (!it) throw new Error('題目不存在');
  if (!it.sources) return { [id]: null };
  if (mode === 'unmerge') return unmerge(items, id, opts);
  if (mode !== 'cascade') throw new Error(`不認得的刪除方式：${mode}`);
  const updates = {};
  const walk = (x) => {
    if (x in updates) return;
    updates[x] = null;
    const node = items[x];
    if (node && node.sources) Object.keys(node.sources).forEach(walk);
  };
  walk(id);
  return updates;
}

/**
 * T24：複製到另一類（原名「分拆」）。複製出一個新項目：組別相同、分類為設定檔中的下一類、文字沿用（T31：不再標示已改寫）。
 * 不記錄來源關係。opts：{ newId, uid, group, now }
 */
export function splitItem(items, id, categories, opts = {}) {
  const it = items[id];
  if (!isActive(it)) throw new Error('只能複製目前有效的題目');
  if (it.sources) throw new Error('合併後的題目要先拆回，再對其中一題使用「複製到另一類」');
  if (!opts.newId) throw new Error('缺少新項目的 id');
  const keys = categories.map((c) => c.key);
  const i = keys.indexOf(it.cat);
  const cat = keys.length > 1 ? keys[(i + 1) % keys.length] : it.cat;
  const now = opts.now ?? null;
  const item = {
    text: it.text, cat, groups: Object.fromEntries(groupKeys(it).map((g) => [String(g), true])), status: 'active',
    createdBy: opts.uid ?? null, createdGroup: opts.group ?? null, createdAt: now, updatedAt: now, updatedBy: opts.uid ?? null,
  };
  return { id: opts.newId, item };
}

/**
 * 把上面函式產生的「整筆」變更轉成逐欄位的路徑寫入：新項目整筆寫入、刪除寫 null、
 * 既有項目只寫有變的欄位（不會蓋掉別人同時修改的其他欄位）。updatedAt、updatedBy 由呼叫端補上。
 */
export function toPathUpdates(items, updates) {
  const out = {};
  for (const [id, next] of Object.entries(updates)) {
    const cur = items[id];
    if (next === null) { out[id] = null; continue; }
    if (!cur) { out[id] = next; continue; }
    for (const k of new Set([...Object.keys(cur), ...Object.keys(next)])) {
      if (k === 'updatedAt' || k === 'updatedBy') continue;
      const a = cur[k] ?? null; const b = next[k] ?? null;
      if (JSON.stringify(a) !== JSON.stringify(b)) out[`${id}/${k}`] = b;
    }
  }
  return out;
}

// ---------- B4：設定檔驗證 ----------
export function validateConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') return { ok: false, errors: ['設定檔不是物件'] };
  const cats = Array.isArray(cfg.categories) ? cfg.categories : null;
  if (!cats || cats.length === 0) errors.push('categories 至少要有 1 個分類');
  const keys = new Set();
  for (const c of cats || []) {
    if (!c || typeof c.key !== 'string' || !c.key) { errors.push('每個分類都要有 key'); continue; }
    if (keys.has(c.key)) errors.push(`分類 key 重複：${c.key}`);
    keys.add(c.key);
    if (!c.label) errors.push(`分類 ${c.key} 缺少 label`);
  }
  const g = cfg.groups || {};
  const max = Number(g.max);
  const count = Number(g.count);
  if (!Number.isInteger(max) || max < 1 || max > MAX_GROUPS) errors.push(`groups.max 必須是 1～${MAX_GROUPS}`);
  if (!Number.isInteger(count) || count < 1 || (Number.isInteger(max) && count > max)) errors.push('groups.count 必須介於 1～groups.max');
  const phases = Array.isArray(cfg.phases) ? cfg.phases : null;
  if (!phases || phases.length === 0) errors.push('phases 至少要有 1 個階段');
  const types = ['qa', 'collect', 'merge', 'share', 'vote', 'results'];
  (phases || []).forEach((p, i) => {
    if (!p || !types.includes(p.type)) errors.push(`第 ${i + 1} 個階段的 type 不正確`);
    else if (p.type === 'vote' && !keys.has(p.category)) errors.push(`第 ${i + 1} 個階段的 category 不存在：${p.category}`);
    else if (p.category !== undefined && p.type !== 'vote' && !keys.has(p.category)) errors.push(`第 ${i + 1} 個階段的 category 不存在：${p.category}`);
  });
  const mpv = Number(cfg.vote && cfg.vote.maxPerVoter);
  if (!Number.isInteger(mpv) || mpv < 1 || mpv > 10) errors.push('vote.maxPerVoter 必須是 1～10');
  return { ok: errors.length === 0, errors };
}

// ---------- 階段 ----------
/** 從設定檔的第 index 個階段組成 meta.phase。 */
export function phaseAt(config, index) {
  const p = config.phases[index];
  if (!p) return null;
  const phase = { index, type: p.type };
  if (p.category !== undefined) phase.category = p.category;
  return phase;
}
/**
 * 下一個（dir=1）或上一個（dir=-1）階段。某一類沒有 active 題目時，跳過該類的投票階段。
 * 已經到頭時回傳 null。
 */
export function nextPhase(config, items, index, dir = 1) {
  const hasActive = (cat) => entries(items).some(([, it]) => isActive(it) && it.cat === cat);
  for (let i = index + dir; i >= 0 && i < config.phases.length; i += dir) {
    const p = config.phases[i];
    if (p.type === 'vote' && !hasActive(p.category)) continue;
    return phaseAt(config, i);
  }
  return null;
}

// ---------- B7：JSON 匯出、匯入 ----------
/** session：{ code, meta, items, votes, participants, voteLog }。只輸出這幾項，不含 access、secrets。voteLog 是 T30 的調整紀錄。 */
export function toExportJson(session, exportedAt = Date.now()) {
  return {
    tool: TOOL,
    schemaVersion: SCHEMA_VERSION,
    exportedAt,
    session: {
      code: session.code,
      meta: session.meta || {},
      items: session.items || {},
      votes: session.votes || {},
      participants: session.participants || {},
      voteLog: session.voteLog || {},
      questions: session.questions || {},
    },
  };
}

/** 舊版資料轉成目前版本（v1 還不需要轉換）。 */
export function migrate(json) {
  return json;
}

/**
 * 解析並驗證匯入的 JSON（字串或物件）。
 * 回傳 { ok, errors, session }；session.meta.visibility 一律設成 private。
 */
export function fromImportJson(input) {
  let json = input;
  if (typeof input === 'string') {
    try { json = JSON.parse(input); } catch { return { ok: false, errors: ['檔案不是有效的 JSON'], session: null }; }
  }
  const errors = [];
  if (!json || json.tool !== TOOL) errors.push('這不是關注點共編投票工具匯出的檔案');
  const ver = Number(json && json.schemaVersion);
  if (!Number.isInteger(ver) || ver < 1) errors.push('缺少 schemaVersion');
  else if (ver > SCHEMA_VERSION) errors.push(`檔案版本（${ver}）比程式新（${SCHEMA_VERSION}），請先更新程式`);
  if (errors.length) return { ok: false, errors, session: null };
  json = migrate(json);
  const s = json.session;
  if (!s || !s.meta) return { ok: false, errors: ['缺少 session 或 meta'], session: null };
  const cfgCheck = validateConfig(s.meta.config);
  if (!cfgCheck.ok) return { ok: false, errors: cfgCheck.errors.map((e) => `設定檔：${e}`), session: null };
  const session = {
    code: s.code,
    meta: { ...s.meta, visibility: 'private' },
    items: s.items || {},
    votes: s.votes || {},
    participants: s.participants || {},
    voteLog: s.voteLog || {},
    questions: s.questions || {},
  };
  return { ok: true, errors: [], session };
}

/** 匯出檔名：{title}_{code}_{yyyymmdd}.{ext} */
export function exportFileName(title, code, date, ext) {
  const d = new Date(date);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const safe = String(title || 'session').replace(/[\\/:*?"<>|]/g, '_');
  return `${safe}_${code}_${ymd}.${ext}`;
}

// ---------- T42：模擬資料 ----------
/**
 * 依模擬資料檔（config/templates/prmc-workshop.mock.json）產生 { items, questions }。
 * items 用檔案中的 id（m01…），帶 mock、mockWeight；questions 依序給 createdAt，讓全場序號和檔案順序一致。
 * 組數必須 ≥ 模擬資料的組數（5），否則丟出錯誤。
 */
export function mockSessionData(mock, config, groupCount, now = 0) {
  const need = (mock.groupSizes || []).length;
  if (groupCount < need) throw new Error(`模擬資料需要至少 ${need} 組（目前 ${groupCount} 組）`);
  const cats = new Set(config.categories.map((c) => c.key));
  const maxLen = (config.itemFields && config.itemFields.maxLength) || 150;
  const items = {};
  (mock.items || []).forEach((x, i) => {
    const t = normalizeItemText(x.text, maxLen);
    if (!t.ok || !cats.has(x.cat)) throw new Error(`模擬題目 ${x.id} 不正確`);
    items[x.id] = { text: t.value, cat: x.cat, groups: { [String(x.group)]: true }, status: 'active', mock: true, mockWeight: Number(x.weight) || 1,
      createdBy: 'mock', createdGroup: Number(x.group), createdAt: now + i, updatedAt: now, updatedBy: 'mock' };
  });
  const questions = {};
  (mock.questions || []).forEach((x, i) => {
    const t = normalizeItemText(x.text, maxLen);
    if (!t.ok || !cats.has(x.cat)) throw new Error(`模擬提問第 ${i + 1} 題不正確`);
    questions[`q${String(i + 1).padStart(2, '0')}`] = { text: t.value, cat: x.cat, group: Number(x.group), mock: true, createdBy: 'mock', createdAt: now + i };
  });
  return { items, questions };
}

/** 固定種子的亂數（mulberry32），讓模擬投票結果可以重現 */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** 模擬抽樣權重：原始題目用 mockWeight（沒有時 1）；合併題＝所有原始來源權重相加（T42） */
export function mockWeightOf(items, id) {
  const it = items[id];
  if (!it) return 0;
  if (!it.sources) return Number(it.mockWeight) || 1;
  return originalSources(items, id).reduce((s, x) => s + (Number(items[x.id].mockWeight) || 1), 0);
}
/**
 * T42：產生模擬投票。對 cat 這一類目前的 active 題目，產生 mock.groupSizes 加總人數（26）的選票：
 * uid mock-01…、姓名「模擬-01」…、組別依 groupSizes 分配；每人 min(3, 題數) 票、不重複，依權重抽樣（不放回）。
 * 種子＝mock.seed＋分類序號，結果可以重現。回傳 [{ voterId, name, group, ballot }]。
 */
export function mockBallots(mock, config, items, cat) {
  const ids = entries(items).filter(([, it]) => isActive(it) && it.cat === cat).map(([id]) => id).sort();
  const picks = maxVotes(config, items, cat);
  const catIndex = config.categories.findIndex((c) => c.key === cat);
  const rnd = seededRandom((Number(mock.seed) || 1) + catIndex * 7919);
  const groups = [];
  (mock.groupSizes || []).forEach((n, gi) => { for (let k = 0; k < n; k++) groups.push(gi + 1); });
  return groups.map((group, i) => {
    const pool = ids.map((id) => ({ id, w: mockWeightOf(items, id) }));
    const chosen = [];
    for (let k = 0; k < picks && pool.length; k++) {
      const total = pool.reduce((s, x) => s + x.w, 0);
      let r = rnd() * total;
      let j = 0;
      while (j < pool.length - 1 && r >= pool[j].w) { r -= pool[j].w; j++; }
      chosen.push(pool[j].id);
      pool.splice(j, 1);
    }
    const n = String(i + 1).padStart(2, '0');
    const v = validateBallot(config, items, cat, chosen);
    return { voterId: `mock-${n}`, name: `模擬-${n}`, group, ballot: v.ok ? v.ballot : {} };
  });
}

// ---------- T37：全場輪流問答 ----------
/** 依 createdAt（同時間依 id）排序，加上全場序號 seq（1 起算）。 */
export function orderQuestions(questions) {
  return entries(questions)
    .map(([id, q]) => ({ id, ...q }))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || String(a.id).localeCompare(String(b.id)))
    .map((q, i) => ({ ...q, seq: i + 1 }));
}
/** 依組別篩選（groups 為空或 null＝全部）；序號維持全場序號。 */
export function filterQuestions(ordered, groups) {
  if (!groups || groups.length === 0) return ordered;
  const set = new Set(groups.map(Number));
  return ordered.filter((q) => set.has(Number(q.group)));
}
/** 小幫手能不能新增、修改、刪除這一題提問：只在 qa 階段、只限本組（T37）。 */
export function canHelperEditQuestion(phaseType, helperGroup, q) {
  if (phaseType !== 'qa') return false;
  return !q || Number(q.group) === Number(helperGroup);
}
/** 檢查一題提問；回傳 { ok, error, value }（value 為要寫入的欄位，不含時間）。 */
export function validateQuestion(config, groupCount, { text, cat, group }) {
  const t = normalizeItemText(text, (config.itemFields && config.itemFields.maxLength) || 150);
  if (!t.ok) return { ok: false, error: t.error, value: null };
  if (!config.categories.some((c) => c.key === cat)) return { ok: false, error: '請選分類', value: null };
  const g = Number(group);
  if (!Number.isInteger(g) || g < 1 || g > groupCount) return { ok: false, error: '請選組別', value: null };
  return { ok: true, error: null, value: { text: t.value, cat, group: g } };
}

// ---------- B7：XLSX 的工作表 ----------
/** 時間格式：2026/12/11 15:07:03（使用執行環境的時區） */
export function formatTime(ts) {
  if (!Number.isFinite(Number(ts)) || !ts) return '';
  const d = new Date(Number(ts));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
/** 結果的占比文字（T28、R2）：null → 「—」 */
export function pctText(pct) {
  return pct === null || pct === undefined ? '—' : `${Number(pct).toFixed(1)}%`;
}
/**
 * session：{ code, meta, items, votes, participants }。
 * 回傳 [{ name, rows }]，rows 第一列是標題列；欄位依 B7。
 */
export function buildXlsxSheets(session, exportedAt = Date.now()) {
  const meta = session.meta || {};
  const cfg = meta.config;
  const items = session.items || {};
  const votes = session.votes || {};
  const textOf = (id) => (items[id] ? items[id].text : '（已刪除）');

  const summary = [['分類', '題目', '組別', '票數', '占比', '名次', '優先聚焦']];
  for (const c of cfg.categories) {
    for (const r of tally(items, votes[c.key], c.key, cfg.vote)) {
      summary.push([c.label, r.text, groupLabel(r.groups), r.votes, pctText(r.pct), r.rank, r.priority ? '是' : '']);
    }
  }

  const merges = [['合併後題目', '來源題目', '來源組別']];
  for (const [, it] of entries(items)) {
    if (!it.sources) continue;
    for (const sid of Object.keys(it.sources)) {
      const src = items[sid];
      merges.push([it.text, src ? src.text : '（已刪除）', src ? groupLabel(src.groups) : '']);
    }
  }

  const detail = [['分類', '姓名', '組別', '所投題目 1', '所投題目 2', '所投題目 3', '時間', '備註']];
  for (const c of cfg.categories) {
    const ballots = entries(votes[c.key])
      .sort(([, a], [, b]) => (Number(a.group) - Number(b.group)) || String(a.name).localeCompare(String(b.name), 'zh-Hant'));
    for (const [uid, b] of ballots) {
      const ids = ballotIds(b);
      detail.push([c.label, b.name, Number(b.group), ids[0] ? textOf(ids[0]) : '', ids[1] ? textOf(ids[1]) : '', ids[2] ? textOf(ids[2]) : '', formatTime(b.ts), ballotNote(uid, b)]);
    }
  }

  // T30：主持人調整選票的紀錄（依時間）
  const actionText = { edit: '修改', delete: '刪除', add: '代為投票' };
  const ballotText = (b) => ballotIds(b).map(textOf).join('、');
  const log = [['時間', '動作', '分類', '姓名', '組別', '調整前', '調整後']];
  for (const [, l] of entries(session.voteLog).sort(([, a], [, b]) => (Number(a.at) || 0) - (Number(b.at) || 0))) {
    const c = cfg.categories.find((x) => x.key === l.cat);
    log.push([formatTime(l.at), actionText[l.action] || l.action, c ? c.label : l.cat, l.name || '', l.group ?? '', ballotText(l.before), ballotText(l.after)]);
  }

  const phase = meta.phase && cfg.phases[meta.phase.index];
  const unique = new Set(cfg.categories.flatMap((c) => Object.keys(votes[c.key] || {})));
  const info = [['項目', '內容'],
    ['標題', meta.title || ''], ['代碼', session.code || ''], ['模板', meta.templateId || ''],
    ['階段', phase ? phase.label : ''], ['匯出時間', formatTime(exportedAt)],
    ...cfg.categories.map((c) => [`投票人數：${c.label}`, voterCount(votes[c.key])]),
    ['投票人數（不重複）', unique.size]];

  // T37：全場輪流問答紀錄
  const catLabel = (k) => (cfg.categories.find((c) => c.key === k) || {}).label || k;
  const qaRows = [['序號', '組別', '分類', '題目', '建立時間']];
  for (const q of orderQuestions(session.questions)) qaRows.push([q.seq, Number(q.group), catLabel(q.cat), q.text, formatTime(q.createdAt)]);

  return [
    { name: '建議關注點', rows: summary },
    { name: '合併紀錄', rows: merges },
    { name: '投票明細', rows: detail },
    { name: '場次資訊', rows: info },
    { name: '選票調整紀錄', rows: log },
    { name: '全場輪流問答紀錄', rows: qaRows },
  ];
}

// ---------- 畫面分組（投影） ----------
/** 依組別分組 active 項目：[{ group, items: [{id,...}] }]，跨組的合併題目會出現在每個來源組。 */
export function itemsByGroup(items, groupCount) {
  const out = [];
  for (let g = 1; g <= groupCount; g++) {
    out.push({ group: g, items: entries(items).filter(([, it]) => isActive(it) && it.groups && it.groups[String(g)])
      .map(([id, it]) => ({ id, ...it })).sort(byCreated) });
  }
  return out;
}
/** 依分類分組 active 項目：[{ cat, items }]，順序同設定檔。 */
export function itemsByCategory(items, categories) {
  return categories.map((c) => ({
    cat: c.key,
    items: entries(items).filter(([, it]) => isActive(it) && it.cat === c.key)
      .map(([id, it]) => ({ id, ...it })).sort(byCreated),
  }));
}
function byCreated(a, b) {
  return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || String(a.id).localeCompare(String(b.id));
}
