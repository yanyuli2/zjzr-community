'use strict';
// SQLite 持久化数据库 — Node.js 24 内置 SQLite
// 2026-10-29 改造（数值重构）：
//   1) 种子文件变更自动刷新：data/<col>.data.json 的大小+mtime 存进 documents 的 _meta，
//      不一致就整表重灌（否则改了种子 JSON 而 SQLite 里还是旧数据）。
//   2) 集合解析缓存 + 字段索引：db_get 从「每次全表 JSON.parse」改为 O(1)~O(k) 命中，
//      6712 条球员模板下必须这么做，否则一场比赛 11 次查表要几百毫秒。
//   写操作（add/update/upsert/delete）会让对应集合的缓存失效。
const fs = require('fs');
const path = require('path');
const { DatabaseSync: Database } = require('node:sqlite');

let _db = null;
let _dbPath = null;
let _stmtInsert, _stmtUpdate, _stmtSelect, _stmtSelectOne, _stmtDelete, _stmtCount, _stmtGlobalMaxId;

// ---- 集合缓存（解析后的文档 + 字段索引）----
// { docs: [], byId: Map(doc_id -> doc), idx: Map(field -> Map(typeKey -> doc[])) }
const _collCache = new Map();

function _openDB() {
  const folder = path.resolve(__dirname, '..', '..', 'save');
  fs.mkdirSync(folder, { recursive: true });
  const targetPath = path.join(folder, 'team.sqlite');
  if (fs.realpathSync(folder) !== folder || (fs.existsSync(targetPath) && fs.realpathSync(targetPath) !== targetPath)) {
    throw new Error('存档路径必须在解压目录内');
  }

  if (_db && _dbPath === targetPath) return _db;

  if (_db) _db.close();
  _db = new Database(targetPath);
  _db.exec('PRAGMA journal_mode = WAL');
  _db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      collection TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER,
      UNIQUE(collection, doc_id)
    );
    CREATE INDEX IF NOT EXISTS idx_collection ON documents(collection);
  `);

  _stmtInsert = _db.prepare('INSERT INTO documents (collection, doc_id, data, created_at) VALUES (?, ?, ?, ?)');
  _stmtUpdate = _db.prepare('UPDATE documents SET data = ?, updated_at = ? WHERE collection = ? AND doc_id = ?');
  _stmtSelect = _db.prepare('SELECT doc_id, data FROM documents WHERE collection = ?');
  _stmtSelectOne = _db.prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND doc_id = ?');
  _stmtDelete = _db.prepare('DELETE FROM documents WHERE collection = ? AND doc_id = ?');
  _stmtCount = _db.prepare('SELECT COUNT(*) as cnt FROM documents WHERE collection = ?');
  _stmtGlobalMaxId = _db.prepare("SELECT MAX(CAST(doc_id AS INTEGER)) as maxId FROM documents");

  _dbPath = targetPath;
  _collCache.clear();
  return _db;
}

// 自增 ID
let _nextUserId = (() => {
  _openDB();
  const row = _stmtGlobalMaxId.get();
  return row && row.maxId ? row.maxId + 1 : 100001;
})();

function nextUserId() { return _nextUserId++; }

function _match(doc, where) {
  for (const k of Object.keys(where)) {
    if (doc[k] !== where[k]) return false;
  }
  return true;
}

// ---- 集合缓存（解析后的文档 + 字段索引）----
// 缓存结构见文件顶部声明；写操作后整表失效，下次 db_get 重新解析。
function _invalidate(collection) { _collCache.delete(collection); }

// 跨进程写入感知（2026-10-31）：缓存只在「本进程的写」时失效，
// 而运维脚本（scripts/cleanup-test-accounts.js、gm-unlock.js、gm-verify.js…）
// 都是独立进程直接写库 → 服务端会一直发旧数据直到重启（实测：脚本清了测试号，
// 排行榜仍返回旧名字）。SQLite 的 `PRAGMA data_version` 在**其它连接**提交时会变，
// 用它做整库失效信号：每个 db_get 查一次 pragma（本地调用，开销极小）。
let _lastDataVersion = null;
function _checkExternalWrites() {
  try {
    const row = _openDB().prepare('PRAGMA data_version').get();
    const v = row ? row.data_version : null;
    if (_lastDataVersion === null) { _lastDataVersion = v; return; }
    if (v !== _lastDataVersion) {
      _lastDataVersion = v;
      _collCache.clear();
    }
  } catch (e) { /* pragma 失败不影响读写 */ }
}

function _typeKey(v) { return (typeof v) + ':' + String(v); }

function _loadCollection(collection) {
  let c = _collCache.get(collection);
  if (c) return c;
  _openDB();
  const rows = _stmtSelect.all(collection);
  const docs = [];
  const byId = new Map();
  for (const row of rows) {
    let doc;
    try { doc = JSON.parse(row.data); } catch (e) { continue; }
    doc._id = row.doc_id;
    docs.push(doc);
    byId.set(row.doc_id, doc);
  }
  c = { docs, byId, idx: new Map() };
  _collCache.set(collection, c);
  return c;
}

function _bucket(c, field) {
  let m = c.idx.get(field);
  if (m) return m;
  m = new Map();
  for (const doc of c.docs) {
    if (!(field in doc)) continue;
    const k = _typeKey(doc[field]);
    let arr = m.get(k);
    if (!arr) { arr = []; m.set(k, arr); }
    arr.push(doc);
  }
  c.idx.set(field, m);
  return m;
}

// ---- 种子数据加载 ----
function _seedSignature(file) {
  try {
    const st = fs.statSync(file);
    return st.size + ':' + Math.round(st.mtimeMs);
  } catch (e) { return null; }
}

function _readSeedDocs(file) {
  const text = fs.readFileSync(file, 'utf-8');
  const docs = [];
  for (const line of text.trim().split('\n')) {
    if (!line) continue;
    try { docs.push(JSON.parse(line)); } catch (e) {}
  }
  return docs;
}

let _seedAutoId = 1;
const _seeded = new Set();
function _trySeedFromFile(collection) {
  if (_seeded.has(collection)) return;
  _seeded.add(collection);
  _openDB();
  const dataFile = path.join(__dirname, 'data', collection + '.data.json');
  const sig = _seedSignature(dataFile);
  if (sig === null) return;
  const metaId = '_seed_sig_' + collection;
  const metaRow = _stmtSelectOne.get('_meta', metaId);
  const oldSig = metaRow ? (JSON.parse(metaRow.data).sig || '') : null;
  const count = _stmtCount.get(collection);
  if (oldSig === sig && count && count.cnt > 0) return;

  // 种子变了（或首次）：整表重灌，避免旧数据残留
  if (count && count.cnt > 0) {
    _openDB().prepare('DELETE FROM documents WHERE collection = ?').run(collection);
    console.log(`[DB] Seed changed for ${collection} (${oldSig || 'none'} -> ${sig}), reloading`);
  }
  const db = _openDB();
  const docs = _readSeedDocs(dataFile);
  if (docs.length === 0) return;
  // 初始化可能嵌在比赛结算事务中。
  db.exec('SAVEPOINT seed_rows');
  try {
    for (const doc of docs) {
      const docId = doc._id !== undefined ? String(doc._id) : String(_seedAutoId++);
      _stmtInsert.run(collection, docId, JSON.stringify(doc), Date.now());
    }
    db.exec('RELEASE seed_rows');
  } catch (err) {
    db.exec('ROLLBACK TO seed_rows; RELEASE seed_rows');
    throw err;
  }
  const metaDoc = JSON.stringify({ sig, count: docs.length, at: Date.now() });
  if (metaRow) _stmtUpdate.run(metaDoc, Date.now(), '_meta', metaId);
  else _stmtInsert.run('_meta', metaId, metaDoc, Date.now());
  _invalidate(collection);
  console.log(`[DB] Seeded ${docs.length} docs into ${collection}`);
}

// === 公开 API ===

async function db_get(collection, where) {
  _checkExternalWrites();
  _trySeedFromFile(collection);
  const c = _loadCollection(collection);
  const keys = where ? Object.keys(where) : [];
  if (keys.length === 0) return c.docs.slice();
  // 先挑最小的索引桶，再在桶里按严格相等过滤（与旧 _match 语义一致）
  let best = null;
  for (const k of keys) {
    const bucket = _bucket(c, k).get(_typeKey(where[k]));
    if (!bucket) return [];
    if (!best || bucket.length < best.length) best = bucket;
  }
  if (!best) return [];
  return best.filter(doc => _match(doc, where));
}

// 给没有业务日期的旧记录提供只读时间依据，不向文档注入字段。
function documentWriteTime(collection, docId) {
  return _openDB().prepare('SELECT COALESCE(updated_at, created_at) AS at FROM documents WHERE collection = ? AND doc_id = ?')
    .get(collection, String(docId))?.at;
}

async function db_getById(collection, docId) {
  _checkExternalWrites();
  _trySeedFromFile(collection);
  const c = _loadCollection(collection);
  return c.byId.get(String(docId)) || null;
}

async function db_add(collection, data) {
  _openDB();
  const autoId = !data._id;
  let docId = data._id || String(_nextUserId++);
  const now = Date.now();
  const docData = { ...data };
  delete docData._id;
  try {
    _stmtInsert.run(collection, docId, JSON.stringify(docData), now);
  } catch (e) {
    // UNIQUE 撞 id 兜底（2026-10-31 用户实测出现 3 次 UNIQUE constraint failed）：
    // 自动 id 撞（多进程并发写库时 _nextUserId 双方同起点）→ 重取全局 max+1 重试一次；
    // 显式 _id 撞 → 抛回给调用方（语义上是重复写，不该静默覆盖）。
    if (autoId && /UNIQUE/i.test(String(e && e.message))) {
      const row = _stmtGlobalMaxId.get();
      docId = String((row && row.maxId ? row.maxId : _nextUserId) + 1);
      _nextUserId = Number(docId) + 1;
      _stmtInsert.run(collection, docId, JSON.stringify(docData), now);
    } else {
      throw e;
    }
  }
  // 增量更新缓存：追加文档即可，字段索引清空后按需重建（否则签到/建号时 6712 次全表重解析）
  const c = _collCache.get(collection);
  if (c) {
    const doc = { ...docData, _id: docId };
    c.docs.push(doc);
    c.byId.set(docId, doc);
    c.idx.clear();
  }
  return { id: docId };
}

async function db_update(collection, where, data) {
  _trySeedFromFile(collection);
  _openDB();
  const rows = _stmtSelect.all(collection);
  for (const row of rows) {
    const doc = JSON.parse(row.data);
    doc._id = row.doc_id;
    if (_match(doc, where)) {
      const merged = { ...doc, ...data };
      delete merged._id;
      _stmtUpdate.run(JSON.stringify(merged), Date.now(), collection, row.doc_id);
      _invalidate(collection);
      return { _id: row.doc_id, ...merged };
    }
  }
  return null;
}

async function db_upsert(collection, where, data) {
  const updated = await db_update(collection, where, data);
  if (updated) return updated;
  const res = await db_add(collection, { ...where, ...data });
  return { _id: res.id, ...data };
}

async function db_delete(collection, where) {
  _trySeedFromFile(collection);
  _openDB();
  const rows = _stmtSelect.all(collection);
  let deleted = 0;
  for (const row of rows) {
    const doc = JSON.parse(row.data);
    doc._id = row.doc_id;
    if (_match(doc, where)) {
      _stmtDelete.run(collection, row.doc_id);
      deleted++;
    }
  }
  if (deleted) _invalidate(collection);
  return deleted;
}

// 加载 members_db 模板（走缓存，兼容旧接口）
let _memberDB = null;
function getMemberDB() {
  if (_memberDB && _memberDB.__sig === (_seedSignature(path.join(__dirname, 'data', 'members_db.data.json')) || '')) return _memberDB;
  _trySeedFromFile('members_db');
  const c = _loadCollection('members_db');
  const byId = {};
  for (const doc of c.docs) {
    const mid = doc.memberId || doc._id;
    byId[mid] = doc;
  }
  _memberDB = { byId, memberById: byId, __sig: _seedSignature(path.join(__dirname, 'data', 'members_db.data.json')) || '' };
  console.log(`[DB] Loaded ${c.docs.length} member templates`);
  return _memberDB;
}

// CloudBase 兼容 mock — 支持链式调用
function cloudbase() {
  return {
    collection(name) {
      return {
        _coll: name,
        _where: {},
        _limit: Infinity,
        where(conditions) { this._where = { ...this._where, ...conditions }; return this; },
        limit(n) { this._limit = n; return this; },
        async get() {
          const all = await db_get(this._coll, this._where);
          return { data: all.slice(0, this._limit) };
        }
      };
    }
  };
}

// 获取玩家当前资源余额
async function getPlayerResources(userId) {
  const rows = await db_get('players', { userId: String(userId) });
  const doc = rows[0];
  if (!doc) return { gold: 0, diam: 0, energy: 0 };
  return { gold: doc.gold || 0, diam: doc.diam || 0, energy: doc.energy || 0 };
}

// 调用方在路由队列内串行执行；事务只包含本地数据库操作。
async function matchTransaction(run) {
  const db = _openDB();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = await run();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    _collCache.clear();
    throw err;
  }
}

function close() {
  if (_db) { _db.close(); _db = null; }
  _dbPath = null;
  _collCache.clear();
  _memberDB = null;
}

module.exports = { matchTransaction, getDB: cloudbase, db_get, db_getById, documentWriteTime, db_add, db_update, db_upsert, db_delete, nextUserId, getMemberDB, getPlayerResources, close, _invalidate };
