const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");
const multer = require("multer");
const AdmZip = require("adm-zip");

// Static assets (public/) are read-only and safe to bundle inside a pkg snapshot,
// so they're resolved relative to the script itself (__dirname), which pkg
// transparently redirects into the snapshot filesystem. Data/images are written
// at runtime, so as a packaged exe they must live in a real, writable directory
// next to the exe rather than inside the read-only snapshot.
const ASSETS_ROOT = __dirname;
const APP_ROOT = process.pkg ? path.dirname(process.execPath) : __dirname;
const DATA_DIR = path.join(APP_ROOT, "data");
const DECKS_DIR = path.join(DATA_DIR, "decks");
const IMAGES_DIR = path.join(APP_ROOT, "images");
const CARDS_FILE = path.join(DATA_DIR, "cards.json");
const POOLS_FILE = path.join(DATA_DIR, "cardpools.json");
// オリカメーカーで作ったカードの「作成時の設定」(state)を1カード1ファイルで置く。
// カードプールのスタイルを変えたときに既存のオリカを描き直すのに使う。
// cards.json に混ぜるとイラストのbase64で巨大になるので別ファイルにしている。
const ORICARD_STATES_DIR = path.join(DATA_DIR, "oricard-states");
// Pre-made card pools now live as committed pool-exports/*.dvpool files in the
// (public) GitHub repo and are fetched live at import time — see the
// "Pre-made card pool import from GitHub" section below. Nothing is bundled
// into the exe for this anymore.
const GITHUB_REPO = "satoa-may5/deck-viewer";
const GITHUB_BRANCH = "master";

for (const dir of [DATA_DIR, DECKS_DIR, IMAGES_DIR, ORICARD_STATES_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}
if (!fs.existsSync(CARDS_FILE)) {
  fs.writeFileSync(CARDS_FILE, "[]\n");
}
if (!fs.existsSync(POOLS_FILE)) {
  fs.writeFileSync(POOLS_FILE, "[]\n");
}

const ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const MIME_TO_EXT = {
  "image/jpeg": "jpg",
  "image/png": "png",
};

// 直接上書きすると、書き込みの途中で落ちた(exeのウィンドウを閉じた等)ときに
// cards.jsonが途中で切れて全カードが読めなくなる。別名に書き切ってからrenameで
// 差し替えることで、常に「前の内容」か「新しい内容」のどちらかが残るようにする。
function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    // Windowsでは、ウイルス対策ソフト等が対象ファイルを開いている瞬間だけ
    // renameがEPERM/EBUSYで失敗することがある。保存できないよりは直接書く。
    fs.writeFileSync(file, data);
    fs.rmSync(tmp, { force: true });
  }
}

function writeJson(file, value) {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + "\n");
}

function readCards() {
  return JSON.parse(fs.readFileSync(CARDS_FILE, "utf8"));
}

function writeCards(cards) {
  writeJson(CARDS_FILE, cards);
}

function readPools() {
  return JSON.parse(fs.readFileSync(POOLS_FILE, "utf8"));
}

function writePools(pools) {
  writeJson(POOLS_FILE, pools);
}

function imageFile(id, ext) {
  return path.join(IMAGES_DIR, `${id}.${ext}`);
}

// Deck ids arrive straight from the URL (/api/decks/:id) and get turned into a
// filename, so they have to be validated before touching the filesystem.
// Express percent-decodes route params, so a request for
// "/api/decks/..%2F..%2Fpackage" hands us the string "../../package", which
// path.join() would happily resolve outside DECKS_DIR -- that was readable via
// GET and, worse, deletable via DELETE. ID_PATTERN allows no path separator
// (and no ":" for Windows drive/stream syntax), so a name that passes it can
// only ever name a file directly inside DECKS_DIR.
function deckFile(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
  return path.join(DECKS_DIR, `${id}.json`);
}

function readDeck(id) {
  const file = deckFile(id);
  if (!file || !fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeDeck(deck) {
  const file = deckFile(deck.id);
  // Ids written here are always server-generated (see POST /api/decks), so an
  // invalid one means a bug upstream rather than bad input -- fail loudly.
  if (!file) throw new Error(`不正なデッキIDです: ${deck.id}`);
  writeJson(file, deck);
}

function listDecks() {
  return fs
    .readdirSync(DECKS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(DECKS_DIR, f), "utf8")));
}

function nextDeckOrder(decks) {
  return decks.reduce((max, d) => Math.max(max, typeof d.order === "number" ? d.order : 0), 0) + 1;
}

function orderOf(item) {
  return typeof item.order === "number" ? item.order : 0;
}

function nextCardOrder(cards) {
  return cards.reduce((max, c) => Math.max(max, orderOf(c)), 0) + 1;
}

// 並び替えAPIの共通処理。画面側は絞り込み中(「お気に入りのみ表示」やカードの
// 絞り込み)だと見えているものの並びしか知らないので、一部のIDだけでも受け付け、
// 「それらが今占めている位置」の中だけで入れ替える(見えていないものは動かさない)。
// 知らないID・重複したIDが混じっていたらnull。
function mergeOrder(currentIds, order) {
  if (!Array.isArray(order)) return null;
  const listed = new Set(order);
  const known = new Set(currentIds);
  if (listed.size !== order.length || !order.every((id) => known.has(id))) return null;
  let next = 0;
  return currentIds.map((id) => (listed.has(id) ? order[next++] : id));
}

// リクエストボディの値は型が保証されない(数値が来ることもある)ので、
// 必ずこれを通してから保存する。
function toText(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function toNumberOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// Appends " (1)", " (2)", ... until `desired` no longer collides with anything
// in `existingNames` (case-sensitive exact match, matching how names are shown
// in the UI). Pass the current name in `existingNames` when renaming something
// in place so it doesn't collide with itself.
function uniqueName(desired, existingNames) {
  if (!existingNames.includes(desired)) return desired;
  let n = 1;
  while (existingNames.includes(`${desired} (${n})`)) n++;
  return `${desired} (${n})`;
}

// Ids are `<prefix>-<ms>`, and a card's id doubles as its image filename, so a
// duplicate silently overwrites another card's image. A bare Date.now() isn't
// enough for that: the bulk-add flow POSTs cards back to back and can put two
// in the same millisecond, and a pool import mints hundreds in one go. Two
// guards, because either alone has a hole -- the per-prefix counter keeps ids
// strictly increasing within this process (covering same-millisecond bursts),
// and the `takenIds` check covers a restart landing inside a window some
// earlier burst had already run its counter into.
const lastIdStamp = new Map(); // prefix -> last stamp handed out
function uniqueId(prefix, takenIds) {
  let stamp = Math.max(Date.now(), (lastIdStamp.get(prefix) || 0) + 1);
  while (takenIds.has(`${prefix}-${stamp}`)) stamp++;
  lastIdStamp.set(prefix, stamp);
  return `${prefix}-${stamp}`;
}

const app = express();
// オリカメーカーのスタイル保存(カード名/背景/テキストエリアイラストをbase64の
// data URLとしてpools.jsonに埋め込む)がデフォルトの100kbを超えることがあるため拡張。
app.use(express.json({ limit: "25mb" }));
app.use(express.static(path.join(ASSETS_ROOT, "public")));
app.use("/images", express.static(IMAGES_DIR));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});
// A pool export bundles every card's image into one zip, easily well past a
// single card image's 15MB limit above for any pool of real size.
const uploadZip = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 },
});

// ホーム画面のクレジット表記(バージョン)がpackage.jsonとズレないよう、
// バージョン文字列自体はここから配る(index.htmlに手書きで埋め込まない)。
const APP_VERSION = require("./package.json").version;

app.get("/api/version", (req, res) => {
  res.json({ version: APP_VERSION });
});

// ホーム画面に「新しいバージョンがあります」の案内を出すための、簡易的な
// 更新チェック(自動ダウンロード・自動差し替えまではしない)。GitHubの
// latest release APIを叩くだけなので軽いが、それでも毎回のホーム画面表示で
// 叩くのは無駄なので短いTTLでキャッシュする。
let latestReleaseCache = null; // { fetchedAt, data: { tagName, url } | null }
const LATEST_RELEASE_CACHE_TTL = 60 * 60 * 1000; // 1時間
// 一覧やリリース情報のような小さい取得の上限。これが無いと、回線が半端に
// 切れているときに画面が「読み込み中...」のまま数分固まる。
const GITHUB_FETCH_TIMEOUT = 15 * 1000;

app.get("/api/latest-release", async (req, res) => {
  if (latestReleaseCache && Date.now() - latestReleaseCache.fetchedAt < LATEST_RELEASE_CACHE_TTL) {
    return res.json(latestReleaseCache.data);
  }
  try {
    const releaseRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { "User-Agent": "deck-viewer", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(GITHUB_FETCH_TIMEOUT),
    });
    if (!releaseRes.ok) throw new Error(`release fetch failed: ${releaseRes.status}`);
    const json = await releaseRes.json();
    const data = { tagName: json.tag_name || null, url: json.html_url || null };
    latestReleaseCache = { fetchedAt: Date.now(), data };
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: "GitHubからの取得に失敗しました" });
  }
});

// ---- Card pools ----

// 画像を差し替えたときだけURLが変わるよう、更新時刻をクエリに付ける
// (付けないとファイル名が同じなのでブラウザが古い画像を出し続ける)。
function cardImageUrl(card) {
  if (!card) return null;
  const base = `/images/${card.id}.${card.imageExt}`;
  return card.imageUpdatedAt ? `${base}?v=${card.imageUpdatedAt}` : base;
}

app.get("/api/pools", (req, res) => {
  const pools = readPools();
  const counts = new Map();
  const cardsById = new Map();
  for (const card of readCards()) {
    counts.set(card.poolId, (counts.get(card.poolId) || 0) + 1);
    cardsById.set(card.id, card);
  }
  res.json(
    pools.map((p) => ({
      ...p,
      cardCount: counts.get(p.id) || 0,
      thumbnailUrl: cardImageUrl(cardsById.get(p.thumbnailCardId)),
    }))
  );
});

app.post("/api/pools", (req, res) => {
  const name = toText(req.body.name);
  if (!name) {
    return res.status(400).json({ error: "カードプール名は必須です" });
  }

  const pools = readPools();
  const pool = {
    id: uniqueId("pool", new Set(pools.map((p) => p.id))),
    name: uniqueName(name, pools.map((p) => p.name)),
    favorite: false,
    createdAt: new Date().toISOString(),
  };
  pools.push(pool);
  writePools(pools);
  res.status(201).json(pool);
});

app.patch("/api/pools/:id", (req, res) => {
  const pools = readPools();
  const pool = pools.find((p) => p.id === req.params.id);
  if (!pool) return res.status(404).json({ error: "カードプールが見つかりません" });

  if (req.body.name !== undefined) {
    const name = toText(req.body.name);
    if (!name) {
      return res.status(400).json({ error: "カードプール名は必須です" });
    }
    const otherNames = pools.filter((p) => p.id !== pool.id).map((p) => p.name);
    pool.name = uniqueName(name, otherNames);
  }
  if (req.body.favorite !== undefined) {
    pool.favorite = Boolean(req.body.favorite);
  }
  if (req.body.thumbnailCardId !== undefined) {
    const thumbnailCardId = req.body.thumbnailCardId;
    if (thumbnailCardId === null) {
      pool.thumbnailCardId = null;
    } else {
      const card = readCards().find((c) => c.id === thumbnailCardId && c.poolId === pool.id);
      if (!card) {
        return res.status(400).json({ error: "指定されたカードがこのプールに見つかりません" });
      }
      pool.thumbnailCardId = thumbnailCardId;
    }
  }
  // オリカメーカーの「カードプールにこのスタイルを保存」用。
  // 中身(カード名/背景/テキストエリアイラストやフレーム色など)はoricard側だけが
  // 解釈する不透明なオブジェクトとして、そのまま保存/上書きする。nullで解除。
  if (req.body.oricardStyle !== undefined) {
    if (req.body.oricardStyle === null) {
      delete pool.oricardStyle; // 解除時はキーごと消す(nullを残さない)
    } else {
      pool.oricardStyle = req.body.oricardStyle;
    }
  }
  // カードスタイルを変えたとき、登録済みのオリカも描き直すかどうか(既定はtrue)。
  if (req.body.oricardApplyToExisting !== undefined) {
    pool.oricardApplyToExisting = Boolean(req.body.oricardApplyToExisting);
  }
  writePools(pools);
  res.json(pool);
});

app.post("/api/pools/reorder", (req, res) => {
  const pools = readPools();
  const merged = mergeOrder(pools.map((p) => p.id), req.body.order);
  if (!merged) return res.status(400).json({ error: "並び順の指定が不正です" });
  const byId = new Map(pools.map((p) => [p.id, p]));
  writePools(merged.map((id) => byId.get(id)));
  res.status(204).end();
});

app.delete("/api/pools/:id", (req, res) => {
  const pools = readPools();
  const pool = pools.find((p) => p.id === req.params.id);
  if (!pool) return res.status(404).json({ error: "カードプールが見つかりません" });

  const cards = readCards();
  // DBを先に更新する。画像の削除で失敗しても、残るのは誰も参照しない
  // ファイルだけで済む(逆順だと画像の無いカードが残る)。
  writeCards(cards.filter((c) => c.poolId !== pool.id));
  writePools(pools.filter((p) => p.id !== pool.id));
  for (const card of cards) {
    if (card.poolId === pool.id) deleteCardFiles(card);
  }
  res.status(204).end();
});

// ---- Pre-made card pool import from GitHub ----
//
// Pools are prepared ahead of time by exporting them as a .dvpool file (the
// "カードプールをエクスポート" button, see the export-zip endpoint below) and
// committing that file under pool-exports/ in this GitHub repo (public, so no
// auth is needed to fetch it). The app fetches the current file listing and,
// on import, the raw file bytes, straight from GitHub at runtime -- nothing
// is bundled into the exe, and whoever downloads and runs the exe only ever
// sees the import side: picking a pool from the list and clicking a button.
// No git, no commands on their end.

function defaultNameFromImage(image) {
  return image ? path.basename(image, path.extname(image)) : "";
}

const CARD_TYPES = ["character", "event", "field"];
const TRIGGER_TYPES = ["active", "drow", "final", "get", "raid", "special", "color"];

function normalizeCardType(type) {
  return CARD_TYPES.includes(type) ? type : "";
}

function normalizeTrigger(trigger) {
  return TRIGGER_TYPES.includes(trigger) ? trigger : "";
}

// attribute (特徴) arrives as a real array in a JSON body (PATCH) but has to be
// JSON-stringified by the client for multipart form submission (POST with an
// image file), so this accepts either.
function normalizeAttribute(attribute) {
  let arr = attribute;
  if (typeof arr === "string") {
    try {
      arr = JSON.parse(arr);
    } catch (err) {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr.filter((a) => typeof a === "string" && a.trim()).map((a) => a.trim());
}

// ファイルが無ければ空オブジェクト、JSONとして壊れていればnull。
function readManifest(folder, fileName) {
  const manifestFile = path.join(folder, fileName);
  if (!fs.existsSync(manifestFile)) return {};
  try {
    // メモ帳などで手直しするとBOMが付くことがあるので外してから読む
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8").replace(/^\uFEFF/, ""));
    return manifest && typeof manifest === "object" ? manifest : null;
  } catch (err) {
    return null;
  }
}

// ---- カードレコード ⇔ manifest(.dvpool / .dvdeck共通)の変換 ----
//
// 書き出しと読み込みで項目がズレると「往復したら値が消えた」になるので、
// カードの項目を増やすときは必ずこの2つの関数を両方直すこと。
//
// manifestの`name`は表示用のカード名(アプリ内のcardName)。アプリ内のname
// (カード番号)は`code`から、`code`が無いファイル(配布中の.dvpoolは全てこちら)
// では画像ファイル名から取る。

function cardToManifest(card, imageName) {
  return {
    code: card.name || "",
    name: card.cardName || "",
    cost: card.cost ?? null,
    color: card.color || "",
    parallel: Boolean(card.parallel),
    type: normalizeCardType(card.type),
    trigger: normalizeTrigger(card.trigger),
    rarity: card.rarity || "",
    ap: typeof card.ap === "number" ? card.ap : null,
    bp: card.bp || "",
    attribute: Array.isArray(card.attribute) ? card.attribute : [],
    generatedEnergy: card.generatedEnergy || "",
    effect: card.effect || "",
    image: imageName,
  };
}

function manifestToCard(item) {
  return {
    name: toText(item.code) || defaultNameFromImage(item.image),
    cardName: toText(item.name),
    cost: toNumberOrNull(item.cost),
    color: toText(item.color),
    parallel: Boolean(item.parallel),
    type: normalizeCardType(item.type),
    trigger: normalizeTrigger(item.trigger),
    rarity: toText(item.rarity),
    ap: toNumberOrNull(item.ap),
    bp: toText(item.bp),
    attribute: normalizeAttribute(item.attribute),
    generatedEnergy: toText(item.generatedEnergy),
    effect: toText(item.effect),
  };
}

// 書き出すzipの中での画像ファイル名。カード番号をそのまま使う(`code`を知らない
// 旧バージョンで開いても番号が残るように)。ファイル名に使えない文字は置き換え、
// 重複したら連番を付ける。
function exportImageName(card, usedNames) {
  const safe = toText(card.name)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .slice(0, 100)
    .replace(/[. ]+$/, "");
  const base = safe || card.id;
  let name = base;
  for (let n = 2; usedNames.has(name.toLowerCase()); n++) name = `${base}_${n}`;
  usedNames.add(name.toLowerCase());
  return `${name}.${card.imageExt}`;
}

// カードの画像をzipに足し、manifestのcards配列に入れる要素を返す。
// 画像ファイルが無いカード(参照切れ)は飛ばす。
function addCardToZip(zip, card, usedNames) {
  if (!card || !card.imageExt) return null;
  const srcImage = imageFile(card.id, card.imageExt);
  if (!fs.existsSync(srcImage)) return null;
  const imageName = exportImageName(card, usedNames);
  zip.addFile(`images/${imageName}`, fs.readFileSync(srcImage));
  // png/jpegは既に圧縮済みで、deflateし直しても縮まず時間だけかかる。
  zip.getEntry(`images/${imageName}`).header.method = 0; // 0 = 無圧縮で格納
  return cardToManifest(card, imageName);
}

function sendZip(res, zip, filename) {
  res.set({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  });
  res.send(zip.toBuffer());
}

// Explicit manifest.cards wins (lets you pick order/cost/color/... by hand);
// otherwise every image file found in images/ is used, sorted by filename,
// with everything else left at its default (unknown from a filename alone).
function listManifestCards(folder, manifest) {
  if (Array.isArray(manifest.cards)) {
    return manifest.cards.filter((item) => item && typeof item.image === "string" && item.image);
  }
  const imagesFolder = path.join(folder, "images");
  if (!fs.existsSync(imagesFolder)) return [];
  return fs
    .readdirSync(imagesFolder)
    .filter((f) => /\.(png|jpe?g)$/i.test(f))
    .sort()
    .map((image) => ({ image }));
}

// 展開済みフォルダのカードを、新しいカードプールとして取り込む(.dvpoolと
// .dvdeckの両方で使う)。戻り値のcardsは[{ item, card }](manifestの要素と
// 作られたカード)。取り込める画像が1枚も無ければ何も書き込まずnullを返す。
function importCardsAsPool(folder, manifest, desiredName) {
  const items = listManifestCards(folder, manifest);
  const pools = readPools();
  const newPool = {
    id: uniqueId("pool", new Set(pools.map((p) => p.id))),
    name: uniqueName(desiredName, pools.map((p) => p.name)),
    favorite: false,
    thumbnailCardId: null,
    createdAt: new Date().toISOString(),
  };

  const cards = readCards();
  const takenCardIds = new Set(cards.map((c) => c.id));
  let order = nextCardOrder(cards);
  const imagesFolder = path.join(folder, "images");
  const thumbnailName = typeof manifest.thumbnail === "string" ? path.basename(manifest.thumbnail) : null;
  const imported = [];
  for (const item of items) {
    // item.image comes from the imported file's own manifest, so it's
    // untrusted: "../../../<something>" would otherwise read a file from
    // outside the extracted folder and republish it under /images. Exports
    // only ever write flat filenames here, so collapsing to the basename
    // costs nothing, and the extension allowlist keeps a hand-written
    // manifest from planting a non-image into that served directory.
    const imageName = path.basename(item.image);
    const ext = path.extname(imageName).slice(1).toLowerCase();
    if (!["png", "jpg", "jpeg"].includes(ext)) continue;
    const srcImage = path.join(imagesFolder, imageName);
    if (!fs.existsSync(srcImage)) continue;
    const id = uniqueId("card", takenCardIds);
    takenCardIds.add(id);
    fs.writeFileSync(imageFile(id, ext), fs.readFileSync(srcImage));
    const card = {
      id,
      ...manifestToCard({ ...item, image: imageName }),
      poolId: newPool.id,
      imageExt: ext,
      order: order++,
      createdAt: new Date().toISOString(),
    };
    cards.push(card);
    imported.push({ item, card });
    if (imageName === thumbnailName) newPool.thumbnailCardId = id;
  }
  if (imported.length === 0) return null;

  pools.push(newPool);
  writePools(pools);
  writeCards(cards);
  return { pool: newPool, cards: imported };
}

// zipのBufferを一時フォルダに展開してfnに渡し、終わったら必ず片付ける。
// 壊れたzipならfnを呼ばずに400を返す。
function withExtractedZip(buffer, res, fn) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dv-import-"));
  try {
    try {
      new AdmZip(buffer).extractAllTo(tempDir, true);
    } catch (err) {
      return res.status(400).json({ error: "ファイルの読み込みに失敗しました" });
    }
    return fn(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function importPoolZip(buffer, res, { name, fallbackName }) {
  return withExtractedZip(buffer, res, (folder) => {
    const manifest = readManifest(folder, "manifest.json");
    if (!manifest) return res.status(400).json({ error: "manifest.jsonの形式が不正です" });
    const result = importCardsAsPool(folder, manifest, toText(name) || toText(manifest.poolName) || fallbackName);
    if (!result) return res.status(400).json({ error: "インポートできる画像が見つかりません" });
    res.status(201).json({ pool: result.pool, cardCount: result.cards.length });
  });
}

const GITHUB_DVPOOL_NAME = /^[A-Za-z0-9._-]+\.dvpool$/;

// 以前は一覧取得のたびにGitHubのContents APIを叩き、さらに新規/更新された
// .dvpoolごとに本体(数十MBのzip)を丸ごとダウンロードしてmanifest.jsonだけを
// 読む、という重い処理をしていた(サーバー再起動直後の初回アクセスが特に遅い
// 原因だった)。pool-exports/index.json(tools/build-pool-export-index.jsで
// .dvpoolを追加/更新するたびに作り直し、一緒にコミットしておく事前生成済みの
// 一覧)を1回fetchするだけで済むようにした。
let githubPoolListCache = null; // { fetchedAt, pools }
const GITHUB_POOL_LIST_CACHE_TTL = 60 * 1000; // 短時間の連打で何度もfetchしないための最小限のTTL

async function listGithubPools() {
  if (githubPoolListCache && Date.now() - githubPoolListCache.fetchedAt < GITHUB_POOL_LIST_CACHE_TTL) {
    return githubPoolListCache.pools;
  }
  const indexUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/${GITHUB_BRANCH}/pool-exports/index.json`;
  const res = await fetch(indexUrl, {
    headers: { "User-Agent": "deck-viewer" },
    signal: AbortSignal.timeout(GITHUB_FETCH_TIMEOUT),
  });
  if (!res.ok) throw new Error(`index fetch failed: ${res.status}`);
  const entries = await res.json();
  const pools = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && GITHUB_DVPOOL_NAME.test(e.name))
    .map((e) => ({
      name: e.name,
      poolName: e.poolName || path.basename(e.name, ".dvpool"),
      release: e.release || null,
      size: e.size,
    }));
  githubPoolListCache = { fetchedAt: Date.now(), pools };
  return pools;
}

app.get("/api/github-pools", async (req, res) => {
  try {
    res.json(await listGithubPools());
  } catch (err) {
    // 一時的につながらないだけなら、少し古くても前回の一覧を出す方がよい。
    if (githubPoolListCache) return res.json(githubPoolListCache.pools);
    res.status(502).json({ error: "GitHubからの取得に失敗しました" });
  }
});

app.post("/api/github-pools/import", async (req, res) => {
  const fileName = req.body.fileName;
  if (typeof fileName !== "string" || !GITHUB_DVPOOL_NAME.test(fileName)) {
    return res.status(400).json({ error: "不正なファイル名です" });
  }

  let buffer;
  try {
    const rawUrl = `https://raw.githubusercontent.com/${GITHUB_REPO}/${GITHUB_BRANCH}/pool-exports/${fileName}`;
    const fileRes = await fetch(rawUrl, { headers: { "User-Agent": "deck-viewer" } });
    if (!fileRes.ok) throw new Error(`download failed: ${fileRes.status}`);
    buffer = Buffer.from(await fileRes.arrayBuffer());
  } catch (err) {
    return res.status(502).json({ error: "GitHubからのダウンロードに失敗しました" });
  }
  // ここから先の失敗(ディスク容量不足など)はダウンロードの問題ではないので、
  // 上のtryには含めず末尾の共通エラーハンドラに任せる。
  try {
    importPoolZip(buffer, res, { name: req.body.name, fallbackName: path.basename(fileName, ".dvpool") });
  } catch (err) {
    sendError(err, res);
  }
});

// ---- Card pool export/import as a downloadable .dvpool file ----
//
// .dvpool is just a renamed .zip (manifest.json + images/), not a real distinct
// format -- the extension keeps it from being mistaken for a generic archive
// the OS might try to "helpfully" auto-extract.

app.get("/api/pools/:id/export-zip", (req, res) => {
  const pool = readPools().find((p) => p.id === req.params.id);
  if (!pool) return res.status(404).json({ error: "カードプールが見つかりません" });

  const zip = new AdmZip();
  const usedNames = new Set();
  const manifestCards = [];
  let thumbnail = null;
  const cards = readCards()
    .filter((c) => c.poolId === pool.id)
    .sort((a, b) => orderOf(a) - orderOf(b));
  for (const card of cards) {
    const entry = addCardToZip(zip, card, usedNames);
    if (!entry) continue;
    manifestCards.push(entry);
    if (card.id === pool.thumbnailCardId) thumbnail = entry.image;
  }
  const manifest = { poolName: pool.name, thumbnail, exportedAt: new Date().toISOString(), cards: manifestCards };
  zip.addFile("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
  sendZip(res, zip, `${pool.name}.dvpool`);
});

app.post("/api/pools/import-zip", uploadZip.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "ファイルが送信されていません" });
  importPoolZip(req.file.buffer, res, { name: req.body.name, fallbackName: "インポートしたカードプール" });
});

// ---- Cards ----

app.get("/api/cards", (req, res) => {
  let cards = readCards();
  if (req.query.poolId) {
    cards = cards.filter((c) => c.poolId === req.query.poolId);
  }
  cards.sort((a, b) => orderOf(a) - orderOf(b));
  res.json(cards);
});

app.post("/api/cards", upload.single("image"), (req, res) => {
  const { poolId, parallel, unedited } = req.body;
  if (!poolId) {
    return res.status(400).json({ error: "カードプールを選択してください" });
  }
  const pools = readPools();
  if (!pools.some((p) => p.id === poolId)) {
    return res.status(400).json({ error: "指定されたカードプールが見つかりません" });
  }
  if (!req.file) {
    return res.status(400).json({ error: "画像が送信されていません" });
  }
  const ext = MIME_TO_EXT[req.file.mimetype];
  if (!ext) {
    return res.status(400).json({ error: `対応していない画像形式です: ${req.file.mimetype}` });
  }

  const cards = readCards();
  const id = uniqueId("card", new Set(cards.map((c) => c.id)));
  fs.writeFileSync(imageFile(id, ext), req.file.buffer);

  const card = {
    id,
    name: toText(req.body.name),
    cardName: toText(req.body.cardName),
    cost: toNumberOrNull(req.body.cost),
    color: toText(req.body.color),
    parallel: parallel === true || parallel === "true",
    type: normalizeCardType(req.body.type),
    trigger: normalizeTrigger(req.body.trigger),
    rarity: toText(req.body.rarity),
    ap: toNumberOrNull(req.body.ap),
    bp: toText(req.body.bp),
    attribute: normalizeAttribute(req.body.attribute),
    generatedEnergy: toText(req.body.generatedEnergy),
    effect: toText(req.body.effect),
    // 複数枚追加フロー(画像だけ登録し、情報入力は後回し)で作られたカードにだけ
    // 立つフラグ。「1枚追加」経由なら常にfalse(そちらは毎回このフォームを
    // 経由するため、情報が空でも「未編集」扱いにはしない)。
    unedited: unedited === true || unedited === "true",
    poolId,
    imageExt: ext,
    order: nextCardOrder(cards),
    createdAt: new Date().toISOString(),
  };
  cards.push(card);
  writeCards(cards);
  res.status(201).json(card);
});

// PATCHで書き換えられる項目と、保存前の正規化。
const CARD_PATCH_FIELDS = {
  name: toText,
  cardName: toText,
  cost: toNumberOrNull,
  color: toText,
  parallel: Boolean,
  type: normalizeCardType,
  trigger: normalizeTrigger,
  rarity: toText,
  ap: toNumberOrNull,
  bp: toText,
  attribute: normalizeAttribute,
  generatedEnergy: toText,
  effect: toText,
};

app.patch("/api/cards/:id", (req, res) => {
  const cards = readCards();
  const card = cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: "カードが見つかりません" });

  // このエンドポイントは常に「カードを編集」モーダルの保存からしか呼ばれない
  // ため、到達した時点で「未編集」ではなくなったとみなしてよい。
  card.unedited = false;

  for (const [field, normalize] of Object.entries(CARD_PATCH_FIELDS)) {
    if (req.body[field] !== undefined) card[field] = normalize(req.body[field]);
  }
  writeCards(cards);
  res.json(card);
});

app.post("/api/cards/:id/image", upload.single("image"), (req, res) => {
  const cards = readCards();
  const card = cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: "カードが見つかりません" });
  if (!req.file) {
    return res.status(400).json({ error: "画像が送信されていません" });
  }
  const ext = MIME_TO_EXT[req.file.mimetype];
  if (!ext) {
    return res.status(400).json({ error: `対応していない画像形式です: ${req.file.mimetype}` });
  }

  // 新しい画像を書き終えてから古い方を消す(逆だと書き込み失敗時に両方失う)。
  const oldFile = imageFile(card.id, card.imageExt);
  const newFile = imageFile(card.id, ext);
  writeFileAtomic(newFile, req.file.buffer);
  if (oldFile !== newFile) fs.rmSync(oldFile, { force: true });
  card.imageExt = ext;
  // 画像URL(/images/<id>.<ext>)はファイル名が変わらないので、差し替えても
  // ブラウザがキャッシュした古い画像を表示し続けてしまう。更新時刻を持たせて
  // URLのクエリに付け、変わったときだけキャッシュを外す。
  card.imageUpdatedAt = Date.now();
  writeCards(cards);
  res.json(card);
});

app.post("/api/cards/reorder", (req, res) => {
  const cards = readCards();
  const listed = new Set(Array.isArray(req.body.order) ? req.body.order : []);
  const poolIds = new Set(cards.filter((c) => listed.has(c.id)).map((c) => c.poolId));
  const siblings = cards.filter((c) => poolIds.has(c.poolId)).sort((a, b) => orderOf(a) - orderOf(b));
  const merged = mergeOrder(siblings.map((c) => c.id), req.body.order);
  if (!merged) return res.status(400).json({ error: "並び順の指定が不正です" });
  const byId = new Map(siblings.map((c) => [c.id, c]));
  merged.forEach((id, index) => {
    byId.get(id).order = index;
  });
  writeCards(cards);
  res.status(204).end();
});

app.delete("/api/cards/:id", (req, res) => {
  const cards = readCards();
  const card = cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: "カードが見つかりません" });

  writeCards(cards.filter((c) => c.id !== card.id));
  deleteCardFiles(card);
  res.status(204).end();
});

// ---- オリカメーカーの作成時設定(カード1枚ぶん) ----
//
// カードプールのスタイルを変えたあと既存のオリカを描き直すために、作成時の
// state(オリカメーカーのフォーム内容とイラスト)をカードごとに保存しておく。
// イラストがbase64で大きいので cards.json ではなく1カード1ファイルにしている。

function oricardStateFile(id) {
  // deckFile()と同じ理由でIDを検証する(URLパラメータをそのままファイル名にしない)
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
  return path.join(ORICARD_STATES_DIR, `${id}.json`);
}

// カード本体(cards.json)以外に持っているファイルを消す。
function deleteCardFiles(card) {
  fs.rmSync(imageFile(card.id, card.imageExt), { force: true });
  const stateFile = oricardStateFile(card.id);
  if (stateFile) fs.rmSync(stateFile, { force: true });
}

app.get("/api/cards/:id/oricard-state", (req, res) => {
  const file = oricardStateFile(req.params.id);
  if (!file || !fs.existsSync(file)) {
    return res.status(404).json({ error: "作成時の設定が保存されていません" });
  }
  res.type("application/json").send(fs.readFileSync(file, "utf8"));
});

app.put("/api/cards/:id/oricard-state", (req, res) => {
  const file = oricardStateFile(req.params.id);
  if (!file) return res.status(400).json({ error: "不正なカードIDです" });
  const cards = readCards();
  const card = cards.find((c) => c.id === req.params.id);
  if (!card) return res.status(404).json({ error: "カードが見つかりません" });

  writeFileAtomic(file, JSON.stringify(req.body));
  // 一覧から「描き直せるカード」を判別できるよう、カード側にも印を付ける。
  if (!card.hasOricardState) {
    card.hasOricardState = true;
    writeCards(cards);
  }
  res.status(204).end();
});

// ---- Decks ----

app.get("/api/decks", (req, res) => {
  const cardsById = new Map(readCards().map((c) => [c.id, c]));
  const decks = listDecks()
    .map((d) => ({
      id: d.id,
      name: d.name,
      favorite: Boolean(d.favorite),
      totalCount: d.cards.reduce((sum, c) => sum + c.count, 0),
      thumbnailUrl: cardImageUrl(cardsById.get(d.thumbnailCardId)),
      updatedAt: d.updatedAt,
      order: orderOf(d),
    }))
    .sort((a, b) => a.order - b.order);
  res.json(decks);
});

app.get("/api/decks/:id", (req, res) => {
  const deck = readDeck(req.params.id);
  if (!deck) return res.status(404).json({ error: "デッキが見つかりません" });
  res.json(deck);
});

app.post("/api/decks", (req, res) => {
  const { id, cards, poolIds, thumbnailCardId } = req.body;
  const name = toText(req.body.name);
  if (!name) {
    return res.status(400).json({ error: "デッキ名は必須です" });
  }
  if (!Array.isArray(cards)) {
    return res.status(400).json({ error: "cardsは配列である必要があります" });
  }

  const decks = listDecks();
  const deckId =
    typeof id === "string" && ID_PATTERN.test(id) ? id : uniqueId("deck", new Set(decks.map((d) => d.id)));
  const existing = decks.find((d) => d.id === deckId);
  const otherNames = decks.filter((d) => d.id !== deckId).map((d) => d.name);
  // Silently dropped rather than rejected: a stale thumbnail pointing at a card
  // no longer in the deck shouldn't block saving the rest of the deck.
  const validThumbnail =
    thumbnailCardId && cards.some((c) => c.cardId === thumbnailCardId) ? thumbnailCardId : null;
  const deck = {
    id: deckId,
    name: uniqueName(name, otherNames),
    poolIds: Array.isArray(poolIds) ? poolIds : [],
    cards,
    thumbnailCardId: validThumbnail,
    // ★は一覧画面(PATCH)でしか変えられず、保存する側の画面は値を知らない。
    // ここで引き継がないと、デッキを保存するたびに★が外れてしまう。
    favorite: Boolean(existing && existing.favorite),
    order: existing && typeof existing.order === "number" ? existing.order : nextDeckOrder(decks),
    updatedAt: new Date().toISOString(),
  };
  writeDeck(deck);
  res.status(200).json(deck);
});

app.patch("/api/decks/:id", (req, res) => {
  const deck = readDeck(req.params.id);
  if (!deck) return res.status(404).json({ error: "デッキが見つかりません" });
  if (req.body.name !== undefined) {
    const name = toText(req.body.name);
    if (!name) return res.status(400).json({ error: "デッキ名は必須です" });
    const otherNames = listDecks().filter((d) => d.id !== deck.id).map((d) => d.name);
    deck.name = uniqueName(name, otherNames);
    deck.updatedAt = new Date().toISOString();
  }
  if (req.body.favorite !== undefined) {
    deck.favorite = Boolean(req.body.favorite);
  }
  writeDeck(deck);
  res.json(deck);
});

app.post("/api/decks/reorder", (req, res) => {
  const decks = listDecks().sort((a, b) => orderOf(a) - orderOf(b));
  const merged = mergeOrder(decks.map((d) => d.id), req.body.order);
  if (!merged) return res.status(400).json({ error: "並び順の指定が不正です" });
  const byId = new Map(decks.map((d) => [d.id, d]));
  merged.forEach((id, index) => {
    const deck = byId.get(id);
    if (deck.order !== index) writeDeck({ ...deck, order: index });
  });
  res.status(204).end();
});

app.delete("/api/decks/:id", (req, res) => {
  const file = deckFile(req.params.id);
  if (!file || !fs.existsSync(file)) return res.status(404).json({ error: "デッキが見つかりません" });
  fs.unlinkSync(file);
  res.status(204).end();
});

// ---- Deck export/import as a downloadable .dvdeck file ----
//
// A deck only ever references card ids that belong to whatever pool(s) it
// was built from -- meaningless on a different install where those ids
// don't exist. So exporting bundles each referenced card's own data +
// image (not just the deck's own {cardId,count} list), and importing
// recreates those cards fresh (new ids) in a brand-new pool made just for
// this deck, then points the new deck at that.

app.get("/api/decks/:id/export-zip", (req, res) => {
  const deck = readDeck(req.params.id);
  if (!deck) return res.status(404).json({ error: "デッキが見つかりません" });

  const cardsById = new Map(readCards().map((c) => [c.id, c]));
  const zip = new AdmZip();
  const usedNames = new Set();
  const manifestCards = [];
  let thumbnail = null;
  for (const { cardId, count } of deck.cards) {
    const entry = addCardToZip(zip, cardsById.get(cardId), usedNames);
    if (!entry) continue; // stale/orphaned reference -- skip, don't fail the whole export
    manifestCards.push({ ...entry, count });
    if (cardId === deck.thumbnailCardId) thumbnail = entry.image;
  }
  const manifest = { deckName: deck.name, thumbnail, exportedAt: new Date().toISOString(), cards: manifestCards };
  zip.addFile("deck.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"));
  sendZip(res, zip, `${deck.name}.dvdeck`);
});

app.post("/api/decks/import-zip", uploadZip.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "ファイルが送信されていません" });
  withExtractedZip(req.file.buffer, res, (folder) => {
    const manifest = readManifest(folder, "deck.json");
    if (!manifest || !Array.isArray(manifest.cards)) {
      return res.status(400).json({ error: "deck.jsonの形式が不正です" });
    }
    const deckName = toText(req.body.name) || toText(manifest.deckName) || "インポートしたデッキ";
    // A deck can't exist without its cards living in some pool -- give this
    // import a fresh one of its own rather than trying to merge into an
    // existing pool.
    const result = importCardsAsPool(folder, manifest, `${deckName} のカード`);
    if (!result) return res.status(400).json({ error: "インポートできるカードが見つかりません" });

    const decks = listDecks();
    const deck = {
      id: uniqueId("deck", new Set(decks.map((d) => d.id))),
      name: uniqueName(deckName, decks.map((d) => d.name)),
      poolIds: [result.pool.id],
      cards: result.cards.map(({ item, card }) => ({
        cardId: card.id,
        count: Number.isFinite(item.count) && item.count >= 1 ? Math.floor(item.count) : 1,
      })),
      thumbnailCardId: result.pool.thumbnailCardId,
      favorite: false,
      order: nextDeckOrder(decks),
      updatedAt: new Date().toISOString(),
    };
    writeDeck(deck);
    res.status(201).json({ deck, pool: result.pool, cardCount: deck.cards.length });
  });
});

// ---- エラー応答 ----
//
// 画面側は常にJSONを期待しているので、Expressの既定のHTMLエラーページを
// 返してはいけない(res.json()が「Unexpected token '<'」で失敗し、本当の原因が
// 分からなくなる)。/api以下の応答は、存在しないパスも含めて全てJSONで返す。

app.use("/api", (req, res) => {
  res.status(404).json({ error: "見つかりません" });
});

function sendError(err, res) {
  if (res.headersSent) return res.end();
  if (err.code === "LIMIT_FILE_SIZE" || err.type === "entity.too.large") {
    return res.status(413).json({ error: "ファイルサイズが大きすぎます" });
  }
  const status = err instanceof multer.MulterError ? 400 : err.status || 500;
  if (status < 500) return res.status(status).json({ error: "リクエストの形式が不正です" });
  console.error(err);
  const message = err.code === "ENOSPC" ? "ディスクの空き容量が足りません" : "サーバーでエラーが発生しました";
  res.status(status).json({ error: message });
}

app.use((err, req, res, next) => sendError(err, res));

// callbackは省略可(通常起動時は使わない)。EADDRINUSE時のように直後に
// process.exit()する場合は必ずcallback経由で呼ぶこと -- exec()は子プロセスの
// 起動を待たずに即座にreturnする非同期処理なので、呼び出し直後に
// process.exit()すると、OSに子プロセスを渡しきる前にイベントループごと
// 強制終了させてしまい、ブラウザが開かないことがある。
function openBrowser(url, callback) {
  const { exec } = require("child_process");
  const command =
    process.platform === "win32"
      ? `start "" "${url}"`
      : process.platform === "darwin"
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  // exec(command, undefined) throws under pkg's child_process shim ("callback
  // argument must be of type function") even though plain Node accepts it --
  // only pass the second argument when there actually is one.
  if (callback) exec(command, callback);
  else exec(command);
}

const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, "0.0.0.0", () => {
  const url = `http://localhost:${PORT}`;
  console.log(`deck-viewer server running: ${url}`);
  // Only auto-open when running as a packaged exe — during `npm start`/`npm run dev`
  // this would pop a new browser tab on every restart, which is just noise for development.
  if (process.pkg) {
    openBrowser(url);
  }
  // 起動直後に「カードプールをインポート」を開いても待たされないよう、一覧を
  // 先に取っておく。失敗しても、開いたときに改めて取りに行くだけなので無視する。
  listGithubPools().catch(() => {});
});

// exeを既に起動した状態(前回のウィンドウを閉じ忘れている、二重にダブルクリック
// してしまった等)でもう一度起動すると、このプロセスはポートを掴めずに
// クラッシュして一瞬でウィンドウが消えるだけになり、ブラウザも開かれない
// (「.exeを実行しても何も起きない」ように見える典型パターン)。 EADDRINUSE
// の場合は、既に立っている方のサーバーを対象にブラウザだけ開いて素直に
// 終了する -- 実行するたびに必ずブラウザが開く、という体験を優先する。
server.on("error", (err) => {
  if (err.code === "EADDRINUSE" && process.pkg) {
    // exec()のコールバックを待ってから終了する(理由はopenBrowser()のコメント参照)。
    openBrowser(`http://localhost:${PORT}`, () => process.exit(0));
    return;
  }
  throw err;
});
