let allCards = [];
let cardById = {}; // allCardsをIDで引けるようにしたもの
let poolCards = []; // 参照中のカードプールに属するカード(絞り込み前)
let allPools = [];
let deckId = null;
let deckThumbnailCardId = null;
const deckCounts = new Map(); // cardId -> count
const selectedPoolIds = new Set();

const poolCheckboxList = document.getElementById("pool-checkbox-list");
const deckGrid = document.getElementById("deck-grid");
const collectionGrid = document.getElementById("collection-grid");
const nameInput = document.getElementById("deck-name-input");
const saveStatus = document.getElementById("save-status");

// 左クリック(タップ)で追加、右クリック(長押しの場合も含むcontextmenu)で
// 削除、という共通挙動をデッキ側・カードプール側の両ペインで共有する。
function attachCardClicks(el, { onAdd, onRemove }) {
  let downX = 0;
  let downY = 0;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return; // 右ボタンの押下はここでは追跡しない(削除はcontextmenu側で扱う)
    downX = e.clientX;
    downY = e.clientY;
  });
  el.addEventListener("pointerup", (e) => {
    if (e.button !== 0) return;
    // Dragging the card out and releasing it back near its starting point
    // (e.g. a reorder that ends up where it began) has a small net
    // displacement too, so checking distance alone would misread it as a
    // tap. makeSortable() adds this class the moment a real drag begins
    // (independent of net displacement) and only removes it in its own
    // pointerup handler, which — thanks to normal event bubble order —
    // fires after this element-level listener, so the class is still
    // present here for the whole gesture if a drag happened.
    if (el.classList.contains("dragging")) return;
    const dx = e.clientX - downX;
    const dy = e.clientY - downY;
    // Only a real tap/click triggers add — anything that moved more than
    // this is a scroll/swipe/drag gesture and should just scroll/reorder normally.
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) onAdd();
  });
  // contextmenu(右クリック、モバイルの長押しでも発火する)を削除に割り当て、
  // ブラウザ標準の右クリックメニューは出さない。
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    onRemove();
  });
}

// .builder-grid .card-item:active .card-frame scales down to 0.94 while
// pressed, and .builder-grid .card-item:hover .card-frame lifts it with
// translateY(-3px) -- getBoundingClientRect() on a transformed element
// reports the visually-transformed box, not the card's resting size.
// Forcing the transform off entirely (an earlier version of this function)
// is wrong for the hover case specifically: translateY is where the card
// is actually sitting on screen right now (still hovered, since the cursor
// hasn't moved), so discarding it puts the ghost a few px below the real,
// still-lifted card underneath it. What actually needs correcting is only
// the *scale* -- and since scale()'s default transform-origin is the
// element's own center, it doesn't move the center point at all. So: take
// the (possibly translated) rect's center as-is, and pair it with the
// untransformed size (offsetWidth/offsetHeight, which `transform` never
// affects) -- this is a no-op for a pure translate (rect.width/height are
// already untransformed, so the "corrected" box is identical to the
// original) and exactly cancels a pure scale (same center, real size).
function getRestFrameRect(frame) {
  const rect = frame.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const width = frame.offsetWidth;
  const height = frame.offsetHeight;
  return new DOMRect(cx - width / 2, cy - height / 2, width, height);
}

// Quick, non-blocking exit flourish: clones just the tapped card's thumbnail
// frame (not the whole tile — that includes the caption below it, which
// would stretch the image vertically to fill the extra height) into a ghost
// that slides sideways at the same y-position while fading out, then
// vanishes. position:fixed + appending to document.body (not the pane's own
// grid) is deliberate — .pane has overflow-y:auto, so a ghost positioned
// relative to the grid gets clipped the moment it crosses the pane's edge.
// A high z-index keeps it above the live (re-rendered) grid content, e.g.
// so it stays visible in the add case where the tapped card remains in
// place in the collection grid.
function prepareCardExit(sourceEl, direction) {
  const frame = sourceEl.querySelector(".card-frame");
  if (!frame) return null;
  const frameRect = getRestFrameRect(frame);
  const ghost = frame.cloneNode(true);

  return () => {
    ghost.style.position = "fixed";
    ghost.style.left = `${frameRect.left}px`;
    ghost.style.top = `${frameRect.top-3}px`;
    ghost.style.width = `${frameRect.width}px`;
    ghost.style.height = `${frameRect.height}px`;
    ghost.style.margin = "0";
    ghost.style.zIndex = "999";
    ghost.style.pointerEvents = "none";
    ghost.style.transition = "transform 0.1s ease-in, opacity 0.1s ease-in";
    document.body.appendChild(ghost);

    const dx = direction === "left" ? -60 : 60;
    requestAnimationFrame(() => {
      ghost.style.transform = `translateX(${dx}px)`;
      ghost.style.opacity = "0";
    });
    setTimeout(() => ghost.remove(), 110);
  };
}

// prepareCardExit()の逆再生: 「デッキ側を左クリックしてもう1枚追加」
// 「カードプール側を右クリックして削除」のように、タップされた要素自体は
// その場に残ったまま中身(枚数)だけ変わるケース向けの、うっすら入ってくる
// ような控えめな入場フラッシュ。枚数の変更で再描画された「後」の要素を
// 対象に呼ぶ必要がある(最終的な見た目の位置に向かって入ってくるように
// 見せるため)。枚数バッジ(.badge)は入場してくる演出には不要なので、
// 複製から取り除いてから表示する。
function prepareCardEnter(sourceEl, direction) {
  const frame = sourceEl && sourceEl.querySelector(".card-frame");
  if (!frame) return;
  const frameRect = getRestFrameRect(frame);
  const ghost = frame.cloneNode(true);
  const badge = ghost.querySelector(".badge");
  if (badge) badge.remove();
  ghost.style.position = "fixed";
  ghost.style.left = `${frameRect.left}px`;
  ghost.style.top = `${frameRect.top-4}px`;
  ghost.style.width = `${frameRect.width}px`;
  ghost.style.height = `${frameRect.height}px`;
  ghost.style.margin = "0";
  ghost.style.zIndex = "999";
  ghost.style.pointerEvents = "none";
  ghost.style.transition = "none";
  ghost.style.opacity = "0";
  const dx = direction === "left" ? -60 : 60;
  ghost.style.transform = `translateX(${dx}px)`;
  document.body.appendChild(ghost);

  // animateGrowと同じ理由でrAFではなくsetTimeoutを使う(初期状態を確実に
  // 1フレーム描画させてから遷移させないと、transitionが発火せず一瞬で
  // 完成形にスナップしてしまう)。
  setTimeout(() => {
    ghost.style.transition = "transform 0.1s ease-out, opacity 0.1s ease-out";
    ghost.style.transform = "translateX(0)";
    ghost.style.opacity = "1";
  }, 20);
  setTimeout(() => ghost.remove(), 130);
}

// ---- Undo/redo (deck composition: add/remove/reorder/sort/thumbnail) ----
// Deliberately scoped to the deck's card composition, not the deck name or
// which pools are referenced -- those are ordinary text/selection edits, not
// the kind of "oops" action this is meant to step back from.

const HISTORY_LIMIT = 30; // within the requested 20-50 range
const undoBtn = document.getElementById("undo-btn");
const redoBtn = document.getElementById("redo-btn");
// Named deckHistory, not history -- that shadowed the global window.history
// object, which broke history.replaceState(...) (later in this file, after
// saving) with "history.replaceState is not a function".
let deckHistory = [];
let historyIndex = -1;
let restoringHistory = false;

function snapshotDeck() {
  return { counts: [...deckCounts.entries()], thumbnail: deckThumbnailCardId };
}

function pushHistory() {
  if (restoringHistory) return;
  deckHistory = deckHistory.slice(0, historyIndex + 1);
  deckHistory.push(snapshotDeck());
  if (deckHistory.length > HISTORY_LIMIT) deckHistory.shift();
  historyIndex = deckHistory.length - 1;
  updateUndoRedoButtons();
}

function restoreSnapshot(snapshot) {
  restoringHistory = true;
  deckCounts.clear();
  for (const [cardId, count] of snapshot.counts) deckCounts.set(cardId, count);
  deckThumbnailCardId = snapshot.thumbnail;
  renderPanes();
  restoringHistory = false;
}

function undo() {
  if (historyIndex <= 0) return;
  historyIndex--;
  restoreSnapshot(deckHistory[historyIndex]);
  updateUndoRedoButtons();
}

function redo() {
  if (historyIndex >= deckHistory.length - 1) return;
  historyIndex++;
  restoreSnapshot(deckHistory[historyIndex]);
  updateUndoRedoButtons();
}

function updateUndoRedoButtons() {
  undoBtn.disabled = historyIndex <= 0;
  redoBtn.disabled = historyIndex >= deckHistory.length - 1;
}

undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);

document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  // 文字の入力欄では、入力した文字の取り消し(ブラウザ本来の動き)を優先する。
  if (e.target instanceof HTMLInputElement && e.target.type === "text") return;
  // 統計情報や拡大表示の裏で、見えないままデッキを変えない。
  if (!deckStatsModal.hidden || !cardZoomOverlay.hidden) return;
  const key = e.key.toLowerCase();
  if (key === "z" && !e.shiftKey) {
    e.preventDefault();
    undo();
  } else if (key === "y" || (key === "z" && e.shiftKey)) {
    e.preventDefault();
    redo();
  }
});

// afterRender: 再描画された直後(=最終的なDOMが確定した後)に呼びたい処理
// (入場アニメーションの起点となる要素の位置測定など)を渡せる。
function addToDeck(cardId, afterRender) {
  deckCounts.set(cardId, (deckCounts.get(cardId) || 0) + 1);
  renderCountChange(cardId);
  if (afterRender) afterRender();
  pushHistory();
}

function removeFromDeck(cardId, afterRender) {
  const current = deckCounts.get(cardId) || 0;
  if (current <= 1) {
    deckCounts.delete(cardId);
    if (deckThumbnailCardId === cardId) deckThumbnailCardId = null;
  } else {
    deckCounts.set(cardId, current - 1);
  }
  renderCountChange(cardId);
  if (afterRender) afterRender();
  pushHistory();
}

// ---- Deck pane menu (サムネイルを設定 / 統計情報を表示) ----
// A small dropdown rather than two separate buttons in the title row.

const deckMenuBtn = document.getElementById("deck-menu-btn");
const deckMenuDropdown = document.getElementById("deck-menu-dropdown");

function closeDeckMenu() {
  deckMenuDropdown.hidden = true;
}

deckMenuBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  deckMenuDropdown.hidden = !deckMenuDropdown.hidden;
});

document.addEventListener("click", (e) => {
  if (!deckMenuDropdown.hidden && !e.target.closest(".deck-menu-wrap")) closeDeckMenu();
});

// Blinking gradient-blue highlight on both the menu button (frame + the
// three lines) and the "サムネイルを設定" item inside it while the deck has
// no thumbnail set yet -- kept in sync by toggling both classes together
// here, in the same tick, using the same CSS animation.
function updateDeckMenuIndicator() {
  const needsThumbnail = !deckThumbnailCardId;
  deckMenuBtn.classList.toggle("needs-thumbnail", needsThumbnail);
  deckThumbnailModeBtn.classList.toggle("needs-thumbnail", needsThumbnail && !deckThumbnailMode);
}

// ---- Deck thumbnail selection mode ----

const deckThumbnailModeBtn = document.getElementById("deck-thumbnail-mode-btn");
const deckThumbnailModeLabel = deckThumbnailModeBtn.querySelector(".deck-menu-item-label");
let deckThumbnailMode = false;

function enterDeckThumbnailMode() {
  deckThumbnailMode = true;
  deckThumbnailModeLabel.textContent = "選択をキャンセル";
  deckThumbnailModeBtn.classList.add("active");
  deckGrid.classList.add("thumbnail-select-mode");
  closeDeckMenu();
  renderDeck();
}

function exitDeckThumbnailMode() {
  deckThumbnailMode = false;
  deckThumbnailModeLabel.textContent = "サムネイルを設定";
  deckThumbnailModeBtn.classList.remove("active");
  deckGrid.classList.remove("thumbnail-select-mode");
  renderDeck();
}

function setDeckThumbnail(cardId) {
  deckThumbnailCardId = cardId;
  exitDeckThumbnailMode();
  pushHistory();
}

deckThumbnailModeBtn.addEventListener("click", () => {
  if (deckThumbnailMode) exitDeckThumbnailMode();
  else enterDeckThumbnailMode();
});

// ---- Deck stats popup (必要エナジー分布 / トリガー内訳) ----

// Display order for the stats popup -- deliberately not the same order as
// TRIGGER_LABELS (which mirrors the type's internal/alphabetical grouping).
const TRIGGER_DISPLAY_ORDER = ["", "get", "drow", "active", "raid", "color", "special", "final"];

const deckStatsBtn = document.getElementById("deck-stats-btn");
const deckStatsModal = document.getElementById("deck-stats-modal");
const statsManaCurveEl = document.getElementById("stats-mana-curve");
const statsTriggerListEl = document.getElementById("stats-trigger-list");

// Bars start at 0 and grow to their real size on the next frame, so the
// width/height CSS transition (see .stats-mana-bar/.stats-trigger-bar,
// ease-out -- fast then decelerating) actually plays instead of snapping
// straight to the final size.
function animateGrow(el, prop, targetValue) {
  el.style[prop] = "0%";
  // A single rAF often isn't enough to guarantee the "0%" above was actually
  // painted before the target value is applied (both can land in the same
  // frame, which skips the transition entirely and just snaps to the final
  // size) -- a short timeout is a more reliable way to force that first
  // frame in before triggering the transition.
  setTimeout(() => {
    el.style[prop] = targetValue;
  }, 20);
}

function renderDeckStats() {

  const entries = [...deckCounts].map(([cardId, count]) => [cardById[cardId], count]).filter(([card]) => card);

  const triggerCounts = {};
  for (const [card, count] of entries) {
    const trigger = card.trigger || "";
    triggerCounts[trigger] = (triggerCounts[trigger] || 0) + count;
  }

  const curve = computeManaCurve(entries);
  const maxTotal = Math.max(1, ...curve.map((bar) => bar.total));
  statsManaCurveEl.innerHTML = "";

  const countsRow = document.createElement("div");
  countsRow.className = "stats-mana-row stats-mana-counts-row";
  const barsRow = document.createElement("div");
  barsRow.className = "stats-mana-row stats-mana-bars-row";
  const labelsRow = document.createElement("div");
  labelsRow.className = "stats-mana-row stats-mana-labels-row";

  const bars = [];
  for (const { label, countLabel, total, hatched } of curve) {
    const countEl = document.createElement("div");
    countEl.className = "stats-mana-count";
    countEl.textContent = countLabel;
    countsRow.appendChild(countEl);

    const barCol = document.createElement("div");
    barCol.className = "stats-mana-bar-col";
    const bar = document.createElement("div");
    if (hatched > 0) {
      // 積み上げ棒: 上がhatched枚ぶんの斜線、下が残り。
      bar.className = "stats-mana-bar-stack";
      const hatchedEl = document.createElement("div");
      hatchedEl.className = "stats-mana-bar-segment stats-mana-bar-hatched";
      hatchedEl.style.flexGrow = String(hatched);
      const solidEl = document.createElement("div");
      solidEl.className = "stats-mana-bar-segment stats-mana-bar-solid";
      solidEl.style.flexGrow = String(total - hatched);
      // 積み上げ順は上から書いた順(flex-direction:columnのデフォルト)なので、
      // 斜線を先に置けばそのまま上側に来る。
      bar.append(hatchedEl, solidEl);
    } else {
      bar.className = "stats-mana-bar";
    }
    barCol.appendChild(bar);
    bars.push([bar, total > 0 ? Math.max((total / maxTotal) * 100, 3) : 0]);
    barsRow.appendChild(barCol);

    const labelEl = document.createElement("div");
    labelEl.className = "stats-mana-label";
    labelEl.textContent = label;
    labelsRow.appendChild(labelEl);
  }

  statsManaCurveEl.appendChild(countsRow);
  statsManaCurveEl.appendChild(barsRow);
  statsManaCurveEl.appendChild(labelsRow);
  for (const [bar, pct] of bars) animateGrow(bar, "height", `${pct}%`);

  statsTriggerListEl.innerHTML = "";
  const maxTrigger = Math.max(1, ...Object.values(triggerCounts));
  const triggerBars = [];
  for (const key of TRIGGER_DISPLAY_ORDER) {
    const count = triggerCounts[key] || 0;
    const row = document.createElement("div");
    row.className = "stats-trigger-row";
    const nameEl = document.createElement("span");
    nameEl.className = "stats-trigger-name";
    nameEl.textContent = key === "" ? "トリガーなし" : TRIGGER_LABELS[key];
    const barWrap = document.createElement("div");
    barWrap.className = "stats-trigger-bar-wrap";
    const bar = document.createElement("div");
    bar.className = "stats-trigger-bar";
    const countEl = document.createElement("strong");
    countEl.className = "stats-trigger-count";
    countEl.textContent = `${count}枚`;
    barWrap.appendChild(bar);
    row.appendChild(nameEl);
    row.appendChild(barWrap);
    row.appendChild(countEl);
    statsTriggerListEl.appendChild(row);
    triggerBars.push([bar, (count / maxTrigger) * 100]);
  }
  for (const [bar, pct] of triggerBars) animateGrow(bar, "width", `${pct}%`);
}

function openDeckStats() {
  closeDeckMenu();
  renderDeckStats();
  // 前回シミュレーションを始めた時点からデッキの中身が変わっていたら、
  // 古い山札のまま引き続けないように破棄する(変わっていなければ、閉じて
  // 開き直しただけで手札が消えるのは煩わしいのでそのまま残す)。
  if (mulliganActive && deckCompositionSignature() !== mulliganDeckSignature) {
    resetMulligan();
  }
  updateMulliganUI();
  updateMulliganRates();
  // "reset"モードは現在のmulliganBoardIds(前回開いた時に引いたままなら
  // それ、まだ何も引いていなければ空)をアニメーションなしでそのまま
  // 反映するだけ -- 空の場合は青い破線のプレースホルダーだけが表示される。
  renderMulliganBoard("reset");
  deckStatsModal.hidden = false;
}

function closeDeckStats() {
  deckStatsModal.hidden = true;
}

deckStatsBtn.addEventListener("click", openDeckStats);
document.getElementById("deck-stats-close-btn").addEventListener("click", closeDeckStats);
bindModalDismissal(deckStatsModal, { onCancel: closeDeckStats });

// ---- Mulligan help popup (ホバーではなくクリックで開閉) ----

const mulliganHelpBtn = document.getElementById("mulligan-help-btn");
const mulliganHelpPopup = document.getElementById("mulligan-help-popup");

mulliganHelpBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  mulliganHelpPopup.hidden = !mulliganHelpPopup.hidden;
});

document.addEventListener("click", (e) => {
  if (!mulliganHelpPopup.hidden && !e.target.closest(".mulligan-help-wrap")) {
    mulliganHelpPopup.hidden = true;
  }
});

// ---- Mulligan simulator ----

const mulliganBoardEl = document.getElementById("mulligan-board");
const mulliganBoardExtraEl = document.getElementById("mulligan-board-extra");
const mulliganDraw7Btn = document.getElementById("mulligan-draw7-btn");
const mulliganDraw1Btn = document.getElementById("mulligan-draw1-btn");
const mulliganResetBtn = document.getElementById("mulligan-reset-btn");
const mulliganSuccessRateEl = document.getElementById("mulligan-success-rate");
const mulliganTama2RateEl = document.getElementById("mulligan-tama2-rate");

const MULLIGAN_MIN_DECK_SIZE = 20;
const MULLIGAN_SINGLE_DRAW_LIMIT = 3;
// 盤面のグリッド(.mulligan-board、style.css側)は7枚引き+1枚引く最大3回ぶん
// である10列を常に確保しており、ここではJS側で特に列数を意識する必要はない。

// マリガンシミュレーターは「今デッキから引いたら二度と山に戻らない」実際の
// 対戦のドローとは違い、都度「山札全体(mulliganFullPool) - 今盤面にあるカード」
// を対象に引き直す(以前の実装は引いた分を永久に除外していたため、マリガンを
// 繰り返すたびに対象がどんどん減っていく不具合があった)。
let mulliganFullPool = []; // 「新しく7枚引く」を押した時点のデッキ全体(cardIdを枚数分展開)
let mulliganBoardIds = []; // 現在盤面に並んでいるカード(表示順)
let mulliganSingleDrawsUsed = 0;
let mulliganActive = false; // 「新しく7枚引く」を押した後、リセットするまでtrue
let mulliganDeckSignature = ""; // シミュレーション開始時のデッキ構成(deckCompositionSignature)

function totalDeckCount() {
  let total = 0;
  for (const count of deckCounts.values()) total += count;
  return total;
}

function mulliganEnabled() {
  return totalDeckCount() >= MULLIGAN_MIN_DECK_SIZE;
}

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildFullDeckPool() {
  const pool = [];
  for (const [cardId, count] of deckCounts) {
    for (let i = 0; i < count; i++) pool.push(cardId);
  }
  return pool;
}

// mulliganFullPoolは「新しく7枚引く」を押した瞬間のデッキ内容を固定して持つ。
// 統計画面を閉じてデッキを編集し、また開いたときにその古い山札のまま引き続けて
// しまわないよう、シミュレーション開始時点の構成を控えておいて再オープン時に
// 突き合わせる。カードIDでソートしてから並べるので、デッキの並び替えだけでは
// 変わらない(=並び替えでシミュレーションが無駄にリセットされない)。
function deckCompositionSignature() {
  return [...deckCounts.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([cardId, count]) => `${cardId}:${count}`)
    .join(",");
}

function resetMulligan() {
  mulliganActive = false;
  mulliganBoardIds = [];
  mulliganFullPool = [];
  mulliganSingleDrawsUsed = 0;
  mulliganDeckSignature = "";
  updateMulliganUI();
  renderMulliganBoard("reset");
}

// 山札全体から「現在盤面にあるカード」を多重集合として差し引いた、今引ける
// 対象一覧を返す(それ以前に引いて盤面から入れ替わったカードは対象に戻る)。
function mulliganAvailablePool() {
  const counts = new Map();
  for (const id of mulliganFullPool) counts.set(id, (counts.get(id) || 0) + 1);
  for (const id of mulliganBoardIds) counts.set(id, (counts.get(id) || 0) - 1);
  const avail = [];
  for (const [id, c] of counts) {
    for (let i = 0; i < c; i++) avail.push(id);
  }
  return avail;
}

// 必要エナジー0・1と軽減2エナ(=初手にあると嬉しいカード)は枠を付けて目立たせる。
function isMulliganHighlightCard(card) {
  return Boolean(card) && (card.cost === 0 || card.cost === 1 || isCostReducerCard(card));
}

// 「新しく7枚引く」/「マリガン」で表示する7枚は、表示前にキャラ→イベント→
// フィールドの順、同種別内は必要エナジー昇順、同エナジーはカードプール内の
// 並び順(card.order)でソートしてから盤面に出す。「1枚引く」で追加される分は
// この対象外(引いた順にそのまま追加、ソートし直さない)。
const MULLIGAN_TYPE_ORDER = { character: 0, event: 1, field: 2 };
function sortMulliganHand(cardIds) {
  return cardIds.slice().sort((idA, idB) => {
    const a = cardById[idA];
    const b = cardById[idB];
    const typeA = a && a.type in MULLIGAN_TYPE_ORDER ? MULLIGAN_TYPE_ORDER[a.type] : 3;
    const typeB = b && b.type in MULLIGAN_TYPE_ORDER ? MULLIGAN_TYPE_ORDER[b.type] : 3;
    if (typeA !== typeB) return typeA - typeB;
    const costA = a && a.cost !== null && a.cost !== undefined ? a.cost : Infinity;
    const costB = b && b.cost !== null && b.cost !== undefined ? b.cost : Infinity;
    if (costA !== costB) return costA - costB;
    const orderA = a && a.order !== undefined ? a.order : 0;
    const orderB = b && b.order !== undefined ? b.order : 0;
    return orderA - orderB;
  });
}

const MULLIGAN_MAIN_SLOTS = 7;
const MULLIGAN_EXTRA_SLOTS = MULLIGAN_SINGLE_DRAW_LIMIT;

// 「まだ引かれていない枠」を表す、常時表示される青い破線のプレースホルダー。
// slotIndexで明示的にgrid位置を指定し、同じセルに(あれば)カード本体の要素も
// 重ねて置く。カード本体はこのプレースホルダーの後にDOM挿入されるので常に
// 上に描画される -- アニメーション中(半透明・スライド中)は下の破線が透けて
// 見え、めくり終わって不透明になれば自然と破線が完全に隠れる。
function buildMulliganPlaceholder(slotIndex) {
  const el = document.createElement("div");
  el.className = "mulligan-card-frame is-empty";
  el.style.gridColumn = String(slotIndex + 1);
  el.style.gridRow = "1";
  return el;
}

function buildMulliganFrame(cardId, slotIndex) {
  const card = cardById[cardId];
  const frame = document.createElement("div");
  frame.className = "mulligan-card-frame";
  frame.style.gridColumn = String(slotIndex + 1);
  frame.style.gridRow = "1";
  if (isMulliganHighlightCard(card)) frame.classList.add("is-cheap");
  if (card && card.imageExt) {
    const img = document.createElement("img");
    img.src = Api.cardImageUrl(card);
    img.alt = "";
    img.draggable = false;
    frame.appendChild(img);
  }
  return frame;
}

// container内をslotCount個ぶんの「プレースホルダー + (あれば)カード」の
// ペアで作り直す。ids[i]が無いスロットはプレースホルダーだけになる。
function buildMulliganRow(container, ids, slotCount) {
  container.innerHTML = "";
  for (let i = 0; i < slotCount; i++) {
    container.appendChild(buildMulliganPlaceholder(i));
    if (ids[i]) container.appendChild(buildMulliganFrame(ids[i], i));
  }
}

// 1行目(最大7枚、mulliganBoardEl)= 「新しく7枚引く」/「マリガン」で並ぶ手札、
// 2行目(最大3枚、mulliganBoardExtraEl)=「1枚引く」で追加された分、と行を分けて
// 表示する(カード自体を大きく見せるため、両方とも同じ列幅=同じカードサイズに
// なるようCSS側で列数を揃えている)。空いている枠は常に青い破線のプレース
// ホルダーとして描画されるので、行の数・高さ自体は常に一定。
//
// mode: "full" = 1行目を丸ごと新規表示(右からスライドイン)、2行目は空にする。
// "single" = 2行目の末尾に1枚追加(その1枚だけスライドイン、他は変化なし)。
// "reset" = 現在の状態(空なら空のまま)をアニメーションなしで反映する。
function renderMulliganBoard(mode) {
  const mainIds = mulliganBoardIds.slice(0, MULLIGAN_MAIN_SLOTS);
  const extraIds = mulliganBoardIds.slice(MULLIGAN_MAIN_SLOTS);

  if (mode === "single") {
    // 1行目は既存のまま、2行目だけ作り直す(末尾の1枚だけアニメーション対象)。
    buildMulliganRow(mulliganBoardExtraEl, extraIds, MULLIGAN_EXTRA_SLOTS);
    const extraFrames = mulliganBoardExtraEl.querySelectorAll(".mulligan-card-frame:not(.is-empty)");
    extraFrames.forEach((frame, index) => {
      if (index < extraIds.length - 1) frame.classList.add("is-dealt");
    });
    setTimeout(() => {
      const last = extraFrames[extraIds.length - 1];
      if (last) last.classList.add("is-dealt");
    }, 20);
    return;
  }

  buildMulliganRow(mulliganBoardEl, mainIds, MULLIGAN_MAIN_SLOTS);
  buildMulliganRow(mulliganBoardExtraEl, extraIds, MULLIGAN_EXTRA_SLOTS);
  if (mode === "reset") {
    // 現在の内容(リセット直後なら空)をそのまま静的に確定させるだけ。
    mulliganBoardEl.querySelectorAll(".mulligan-card-frame:not(.is-empty)").forEach((f) => f.classList.add("is-dealt"));
    return;
  }

  // mode === "full": 1行目を右から一斉に(スタガーで)スライドイン。
  const frames = mulliganBoardEl.querySelectorAll(".mulligan-card-frame:not(.is-empty)");
  // animateGrowと同じ理由でrAFではなくsetTimeoutを使う(先に0%相当の初期状態を
  // 確実に1フレーム描画させてからis-dealtへ遷移させないと、transitionが
  // 発火せず一瞬で完成形にスナップしてしまう)。
  setTimeout(() => {
    frames.forEach((frame, index) => {
      setTimeout(() => frame.classList.add("is-dealt"), index * 90);
    });
  }, 20);
}

function updateMulliganUI() {
  const enabled = mulliganEnabled();
  mulliganDraw7Btn.textContent = mulliganActive ? "マリガン" : "新しく7枚引く";
  mulliganDraw7Btn.disabled = !enabled;
  mulliganDraw7Btn.title = enabled ? "" : `デッキが${MULLIGAN_MIN_DECK_SIZE}枚未満のため利用できません`;
  // hidden属性(display:none)ではなくvisibility:hiddenにして、リセットボタンの
  // 出現/消失で「新しく7枚引く」/「マリガン」ボタンの位置がズレないようにする。
  mulliganResetBtn.classList.toggle("mulligan-btn-invisible", !mulliganActive);
  mulliganResetBtn.disabled = !mulliganActive;
  const drawsLeft = MULLIGAN_SINGLE_DRAW_LIMIT - mulliganSingleDrawsUsed;
  mulliganDraw1Btn.textContent = `1枚引く (${drawsLeft}/${MULLIGAN_SINGLE_DRAW_LIMIT})`;
  mulliganDraw1Btn.disabled = !enabled || !mulliganActive || drawsLeft <= 0 || mulliganAvailablePool().length === 0;
}

mulliganDraw7Btn.addEventListener("click", () => {
  if (!mulliganEnabled()) return;
  if (mulliganActive) {
    // マリガン: 「今盤面にあるカード以外」から新たに7枚(足りなければ残り全部)
    // 引いて盤面を丸ごと入れ替える。以前の盤面や「1枚引く」で既に入れ替わって
    // 消えたカードは、再び対象に戻る。
    const avail = shuffled(mulliganAvailablePool());
    mulliganBoardIds = avail.slice(0, Math.min(7, avail.length));
  } else {
    mulliganFullPool = buildFullDeckPool();
    mulliganDeckSignature = deckCompositionSignature();
    const avail = shuffled(mulliganFullPool);
    mulliganBoardIds = avail.slice(0, Math.min(7, avail.length));
    mulliganActive = true;
  }
  mulliganBoardIds = sortMulliganHand(mulliganBoardIds);
  mulliganSingleDrawsUsed = 0;
  updateMulliganUI();
  renderMulliganBoard("full");
});

mulliganDraw1Btn.addEventListener("click", () => {
  const avail = mulliganAvailablePool();
  if (avail.length === 0) return;
  const cardId = avail[Math.floor(Math.random() * avail.length)];
  mulliganBoardIds.push(cardId);
  mulliganSingleDrawsUsed++;
  updateMulliganUI();
  renderMulliganBoard("single");
});

mulliganResetBtn.addEventListener("click", resetMulligan);

// ---- Mulligan success rate (完全枚挙による厳密計算) ----
//
// ルール:「7枚引いて確認する。条件を満たさなければ、その7枚以外の残りデッキ
// からさらに7枚引いて確認する。この2回のうち1回でも条件を満たせばOK」。
// 2回目の手札は1回目とは独立ではない(1回目の7枚を除いた残りから引く)ため、
// P(1回目 or 2回目が成功) = Σ_{1回目の組み合わせh1} P(h1) × [ h1が成功なら1、
// でなければ P(残りのデッキから引く2回目h2が成功) ] という形で、1回目の
// 組み合わせひとつひとつについて、残りデッキを対象にした2回目の分布を
// 数え上げれば厳密に計算できる(モンテカルロは使わない)。
//
// カテゴリ(7分類)ごとの多変量超幾何分布として1回目・2回目それぞれを数え
// 上げる。1回目の分配パターンは高々13C6=1716通り、2回目も同様に高々1716通り
// なので、最悪でも1716×1716≈294万通りの評価で済む(nChooseKは同じ(n,k)の
// 組み合わせが大量に再利用されるため、事前にPascalの三角形をテーブル化して
// O(1)参照にすることで実用的な速度に収めている)。
// さらに、1回目の手札だけで成功+2玉条件まで両方満たしている場合は、2回目の
// 結果に関わらずこの1回目のパターンは丸ごと成功+2玉の側に数えられるため、
// 2回目の列挙をまるごと省略できる(実デッキではこのショートカットがよく
// 効き、体感の計算時間はかなり短くなる)。

const MULLIGAN_CATEGORY_KEYS = ["r", "z", "o", "t2e", "t2x", "t3e", "other"];

function evaluateMulliganHand(counts) {
  const [r, z, o, t2e, t2x, t3e] = counts;
  const base = z >= 2 || (z >= 1 && r >= 1) || (z >= 1 && o >= 1) || (r >= 1 && o >= 1);
  if (!base) return { success: false, tama2: false };
  // 「2エナジー以下のカードが1枚以上」= 必要エナジー0・1・2(軽減2エナ含む)の
  // いずれか1枚でも該当すればOK(2エナのカードが1枚も無いデッキでも、0/1エナが
  // 十分あれば成立しうる)。
  const cond1 = z + o + r + t2e + t2x >= 1 && t3e >= 1;
  const cond2 = t2e >= 1;
  return { success: true, tama2: cond1 || cond2 };
}

// binom[n][k] (0<=k<=7) をPascalの三角形で前計算し、nChooseKをO(1)参照にする
// (このシミュレーターではkが常に0〜7の範囲でしか使われないため、その列だけ
// 用意すれば十分)。
function buildBinomTable(maxN) {
  const table = [];
  for (let n = 0; n <= maxN; n++) {
    const row = new Array(8).fill(0);
    row[0] = 1;
    for (let k = 1; k <= Math.min(7, n); k++) {
      const prev = table[n - 1];
      row[k] = (prev ? prev[k - 1] : 0) + (prev && k <= n - 1 ? prev[k] : 0);
    }
    table.push(row);
  }
  return table;
}

// 残りデッキ(sizes)から7枚引く分配を全列挙し、各分配について成功/成功+2玉に
// 数えられる「組み合わせ数」の合計を返す(caller側でOR判定に使う)。
function enumerateHandWays(sizes, binom) {
  const counts = new Array(7).fill(0);
  let successWays = 0;
  let tama2Ways = 0;

  function recurse(idx, remaining) {
    if (idx === 6) {
      const last = remaining;
      if (last > sizes[6]) return;
      counts[6] = last;
      let ways = 1;
      for (let i = 0; i < 7; i++) {
        ways *= binom[sizes[i]][counts[i]];
        if (ways === 0) return;
      }
      const result = evaluateMulliganHand(counts);
      if (result.success) successWays += ways;
      if (result.tama2) tama2Ways += ways;
      return;
    }
    const maxC = Math.min(sizes[idx], remaining);
    for (let c = 0; c <= maxC; c++) {
      counts[idx] = c;
      recurse(idx + 1, remaining - c);
    }
  }
  recurse(0, 7);
  return { successWays, tama2Ways };
}

function updateMulliganRates() {
  // カテゴリ: r=軽減2エナ, z=必要エナジー0, o=必要エナジー1,
  // t2e=必要エナジー2かつ発生エナジー1+(軽減2エナは除く), t2x=必要エナジー2の残り,
  // t3e=必要エナジー3かつ発生エナジー1+または2, other=それ以外。
  const sizes = new Array(7).fill(0);
  let total = 0;
  for (const [cardId, count] of deckCounts) {
    const card = cardById[cardId];
    if (!card) continue;
    total += count;
    let key;
    if (isCostReducerCard(card)) key = "r";
    else if (card.cost === 0) key = "z";
    else if (card.cost === 1) key = "o";
    else if (card.cost === 2 && card.generatedEnergy === "1+") key = "t2e";
    else if (card.cost === 2) key = "t2x";
    else if (card.cost === 3 && (card.generatedEnergy === "1+" || card.generatedEnergy === "2")) key = "t3e";
    else key = "other";
    sizes[MULLIGAN_CATEGORY_KEYS.indexOf(key)] += count;
  }

  if (total < 7) {
    mulliganSuccessRateEl.textContent = "--%";
    mulliganTama2RateEl.textContent = "--%";
    return;
  }

  const binom = buildBinomTable(total);
  const canDrawSecondHand = total >= 14;
  const totalHand1Ways = binom[total][7];
  // binomはnについて0..totalまで作ってあるので、total-7の行もこの同じ
  // テーブルからそのまま参照できる(作り直す必要はない)。
  const totalHand2Ways = canDrawSecondHand ? binom[total - 7][7] : 1;
  const denom = totalHand1Ways * totalHand2Ways;

  let successWays = 0;
  let tama2Ways = 0;
  const hand1Counts = new Array(7).fill(0);

  function recurseHand1(idx, remaining) {
    if (idx === 6) {
      const last = remaining;
      if (last > sizes[6]) return;
      hand1Counts[6] = last;
      let ways1 = 1;
      for (let i = 0; i < 7; i++) {
        ways1 *= binom[sizes[i]][hand1Counts[i]];
        if (ways1 === 0) return;
      }
      const r1 = evaluateMulliganHand(hand1Counts);
      if (!canDrawSecondHand) {
        if (r1.success) successWays += ways1;
        if (r1.tama2) tama2Ways += ways1;
        return;
      }
      if (r1.success && r1.tama2) {
        // 1回目だけで両方確定するので、2回目の中身に関わらずways1×(2回目の
        // 全パターン数)をまるごと両方に加算できる(2回目の列挙を省略)。
        successWays += ways1 * totalHand2Ways;
        tama2Ways += ways1 * totalHand2Ways;
        return;
      }
      const remainingSizes = sizes.map((s, i) => s - hand1Counts[i]);
      const { successWays: sw2, tama2Ways: tw2 } = enumerateHandWays(remainingSizes, binom);
      // successは「1回目 or 2回目」、tama2も同様に「1回目 or 2回目」のOR。
      successWays += r1.success ? ways1 * totalHand2Ways : ways1 * sw2;
      tama2Ways += r1.tama2 ? ways1 * totalHand2Ways : ways1 * tw2;
      return;
    }
    const maxC = Math.min(sizes[idx], remaining);
    for (let c = 0; c <= maxC; c++) {
      hand1Counts[idx] = c;
      recurseHand1(idx + 1, remaining - c);
    }
  }
  recurseHand1(0, 7);

  const successRate = denom > 0 ? (successWays / denom) * 100 : 0;
  const tama2Rate = denom > 0 ? (tama2Ways / denom) * 100 : 0;
  mulliganSuccessRateEl.textContent = `${successRate.toFixed(2)}%`;
  mulliganTama2RateEl.textContent = `${tama2Rate.toFixed(2)}%`;
}

// ---- Deck export/import as a .dvdeck zip file ----

const deckExportZipBtn = document.getElementById("deck-export-zip-btn");
const deckImportZipBtn = document.getElementById("deck-import-zip-btn");
const deckImportZipInput = document.getElementById("deck-import-zip-input");

deckExportZipBtn.addEventListener("click", () => {
  closeDeckMenu();
  if (!deckId) {
    setSaveStatus("エクスポートする前に一度保存してください", "error");
    return;
  }
  const a = document.createElement("a");
  a.href = Api.exportDeckZipUrl(deckId);
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
});

deckImportZipBtn.addEventListener("click", () => {
  closeDeckMenu();
  deckImportZipInput.click();
});

deckImportZipInput.addEventListener("change", async () => {
  const file = deckImportZipInput.files[0];
  deckImportZipInput.value = "";
  if (!file) return;
  const confirmed = await showConfirm("現在の変更は破棄されますがよろしいですか？", { confirmText: "インポート" });
  if (!confirmed) return;
  try {
    const { deck } = await Api.importDeckZip(file);
    location.href = `builder.html?id=${encodeURIComponent(deck.id)}`;
  } catch (err) {
    setSaveStatus(err.message, "error");
  }
});

document.getElementById("deck-sort-cost-btn").addEventListener("click", () => {
  const entries = [...deckCounts.entries()].sort(([idA], [idB]) => {
    const costA = cardById[idA] ? cardById[idA].cost : null;
    const costB = cardById[idB] ? cardById[idB].cost : null;
    const hasA = costA !== null && costA !== undefined;
    const hasB = costB !== null && costB !== undefined;
    if (!hasA && !hasB) return 0;
    if (!hasA) return 1;
    if (!hasB) return -1;
    return costA - costB;
  });
  deckCounts.clear();
  for (const [cardId, count] of entries) deckCounts.set(cardId, count);
  renderDeck();
  pushHistory();
});

// ---- 絞り込み(カードプール側のペインだけが対象) ----

const filter = createCardFilter({ onChange: renderCollection });

// 絞り込みの選択肢は「参照中のカードプールにあるカード」から作るので、
// 参照するプールを変えたら作り直す。
function onPoolSelectionChanged() {
  poolCards = allCards.filter((c) => selectedPoolIds.has(c.poolId));
  filter.setCards(poolCards);
  renderCollection();
}

const POOL_PICKER_FAVORITES_ONLY_KEY = "deck-viewer-pool-picker-favorites-only";
let poolPickerFavoritesOnly = localStorage.getItem(POOL_PICKER_FAVORITES_ONLY_KEY) === "true";
const poolPickerFavoritesOnlyBtn = document.getElementById("pool-picker-favorites-only-btn");

function updatePoolPickerFavoritesOnlyUI() {
  poolPickerFavoritesOnlyBtn.classList.toggle("active", poolPickerFavoritesOnly);
  poolPickerFavoritesOnlyBtn.setAttribute("aria-pressed", String(poolPickerFavoritesOnly));
}

poolPickerFavoritesOnlyBtn.addEventListener("click", () => {
  poolPickerFavoritesOnly = !poolPickerFavoritesOnly;
  localStorage.setItem(POOL_PICKER_FAVORITES_ONLY_KEY, String(poolPickerFavoritesOnly));
  updatePoolPickerFavoritesOnlyUI();
  renderPoolPicker();
});

function renderPoolPicker() {
  updatePoolPickerFavoritesOnlyUI();
  poolCheckboxList.innerHTML = "";
  if (allPools.length === 0) {
    poolCheckboxList.innerHTML = '<div class="empty-state">カードプールがありません。ホーム画面の「カードプール」から作成してください。</div>';
    return;
  }
  // 絞り込みは選択肢の表示/非表示だけに影響する(既に選択中のプールがお気に入りで
  // なくなっても選択状態自体は保持される、他の絞り込み機能と同じ挙動)。
  const visiblePools = poolPickerFavoritesOnly ? allPools.filter((p) => p.favorite) : allPools;
  if (visiblePools.length === 0) {
    poolCheckboxList.innerHTML = '<div class="empty-state">お気に入りのカードプールがありません。</div>';
    return;
  }
  for (const pool of visiblePools) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "pool-toggle";
    const isSelected = selectedPoolIds.has(pool.id);
    toggle.setAttribute("aria-pressed", String(isSelected));
    toggle.textContent = `${pool.name} (${pool.cardCount}枚)`;
    toggle.addEventListener("click", () => {
      if (selectedPoolIds.has(pool.id)) selectedPoolIds.delete(pool.id);
      else selectedPoolIds.add(pool.id);
      toggle.setAttribute("aria-pressed", String(selectedPoolIds.has(pool.id)));
      onPoolSelectionChanged();
    });
    poolCheckboxList.appendChild(toggle);
  }
}

// 拡大表示(⤢)ボタンをカードのフレームに追加する(デッキ側・カードプール側の
// 両方の一覧で共有)。attachCardClicks()はel自身が受けるpointerdown/pointerupの
// 座標差分でタップ判定しているため、click単体のstopPropagationだけでは間に合わない
// (pointerup自体が先にelまでバブリングしてタップ扱いされてしまう) --
// ポインター段階で止める。
function addZoomButton(frame, card) {
  const zoomBtn = document.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "grid-zoom-btn";
  zoomBtn.title = "拡大表示";
  zoomBtn.textContent = "⤢";
  zoomBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  zoomBtn.addEventListener("pointerup", (e) => e.stopPropagation());
  // 右クリックがそのままバブリングすると、カード側のcontextmenuハンドラ
  // (デッキから1枚削除)まで届いてしまうため、ここで止める。
  zoomBtn.addEventListener("contextmenu", (e) => e.stopPropagation());
  zoomBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openCardZoom(card);
  });
  frame.appendChild(zoomBtn);
}

// renderDeck()は毎回グリッドの中身を丸ごと作り直すため、再描画後に同じ
// カードのタイルを指し直すにはIDで探し直す必要がある(古い要素の参照は
// renderDeck()の時点でDOMから外れてしまっている)。
function findCardTile(container, cardId) {
  return container.querySelector(`[data-id="${cardId}"]`);
}

function renderPanes() {
  renderDeck();
  renderCollection();
}

function renderDeck() {
  document.getElementById("deck-total-count").textContent = `${totalDeckCount()}枚`;
  updateDeckMenuIndicator();

  const tiles = [];
  for (const [cardId, count] of deckCounts) {
    const card = cardById[cardId] || null;
    const el = createCardElement(card, cardId, count, {
      isThumbnail: deckThumbnailCardId === cardId,
    });
    if (deckThumbnailMode) {
      el.addEventListener("click", () => setDeckThumbnail(cardId));
    } else {
      attachCardClicks(el, {
        onAdd: () => addToDeck(cardId, () => prepareCardEnter(findCardTile(deckGrid, cardId), "right")),
        onRemove: () => {
          const spawnGhost = prepareCardExit(el, "right");
          removeFromDeck(cardId);
          if (spawnGhost) spawnGhost();
        },
      });
    }
    if (card) addZoomButton(el.querySelector(".card-frame"), card);
    tiles.push(el);
  }
  deckGrid.replaceChildren(...tiles);
}

function renderCollection() {
  const visibleCards = poolCards.filter(filter.matches);
  let emptyMessage = "";
  if (selectedPoolIds.size === 0) {
    emptyMessage = "上で参照するカードプールを選択してください";
  } else if (poolCards.length === 0) {
    emptyMessage = "選択したカードプールにカードがありません。カードプールの画面でカードを追加してください。";
  } else if (visibleCards.length === 0) {
    emptyMessage = "絞り込み条件に一致するカードがありません。";
  }
  if (emptyMessage) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = emptyMessage;
    collectionGrid.replaceChildren(empty);
    return;
  }

  collectionGrid.replaceChildren(
    ...visibleCards.map((card) => {
      const el = createCardElement(card, card.id, deckCounts.get(card.id) || null);
      attachCardClicks(el, {
        onAdd: () => {
          const spawnGhost = prepareCardExit(el, "left");
          addToDeck(card.id);
          if (spawnGhost) spawnGhost();
        },
        onRemove: () => {
          if (!deckCounts.has(card.id)) return;
          removeFromDeck(card.id, () => prepareCardEnter(el, "left"));
        },
      });
      addZoomButton(el.querySelector(".card-frame"), card);
      return el;
    })
  );
}

// 1枚増減したときの再描画。カードプール側は数百枚あることが多いので、作り直さずに
// そのカードの枚数バッジだけを書き換える。
function renderCountChange(cardId) {
  renderDeck();
  const tile = findCardTile(collectionGrid, cardId);
  if (tile) setCountBadge(tile.querySelector(".card-frame"), deckCounts.get(cardId) || null);
}

makeSortable(deckGrid, {
  itemSelector: ".card-item",
  handleSelector: ".card-frame",
  axis: "grid",
  onReorder: (order) => {
    const reordered = new Map();
    for (const cardId of order) {
      reordered.set(cardId, deckCounts.get(cardId));
    }
    deckCounts.clear();
    for (const [cardId, count] of reordered) deckCounts.set(cardId, count);
    renderDeck();
    pushHistory();
  },
});

// ---- Card zoom lightbox (collection pane only, see pool-detail.js for the
// original of this pattern) ----

const cardZoomOverlay = document.getElementById("card-zoom-overlay");
const cardZoomImg = document.getElementById("card-zoom-img");

function openImageZoom(src, alt) {
  cardZoomImg.src = src;
  cardZoomImg.alt = alt || "";
  cardZoomOverlay.hidden = false;
}

function openCardZoom(card) {
  openImageZoom(Api.cardImageUrl(card), card.name || "");
}

function closeCardZoom() {
  cardZoomOverlay.hidden = true;
}

document.getElementById("card-zoom-close").addEventListener("click", closeCardZoom);
bindModalDismissal(cardZoomOverlay, { onCancel: closeCardZoom });

// ---- 読み込み・保存 ----

function setSaveStatus(message, kind) {
  saveStatus.textContent = message;
  saveStatus.className = `status-message ${kind}`;
}

// 編集中の内容(未保存の変更を含む)。サーバーへの保存・画像出力への受け渡し・
// 「前回の保存から変わったか」の比較に、同じものを使う。
function currentDeckState() {
  return {
    name: nameInput.value.trim(),
    cards: [...deckCounts].map(([cardId, count]) => ({ cardId, count })),
    poolIds: [...selectedPoolIds],
    thumbnailCardId: deckThumbnailCardId,
  };
}

function applyDeckState(state) {
  nameInput.value = state.name;
  deckCounts.clear();
  for (const { cardId, count } of state.cards) deckCounts.set(cardId, count);
  selectedPoolIds.clear();
  for (const poolId of state.poolIds || []) selectedPoolIds.add(poolId);
  deckThumbnailCardId = state.thumbnailCardId || null;
}

function deckStateKey() {
  const state = currentDeckState();
  state.poolIds.sort();
  return JSON.stringify(state);
}

// "保存せずに戻る" の警告は、前回保存時点(または新規デッキならページを開いた
// 時点)から実際に何か変わっている場合だけ表示する。
let savedStateKey = "";

// 画像出力の画面とは、未保存の編集内容をsessionStorage経由で受け渡しする。
// 向こうで並び替えた結果もここに入って戻ってくる(読んだら消す)。
function takeExportDraft() {
  if (!deckId) return null;
  const key = `${EXPORT_DRAFT_PREFIX}${deckId}`;
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  return raw ? JSON.parse(raw) : null;
}

async function init() {
  deckId = new URLSearchParams(location.search).get("id");

  let deck;
  [allCards, allPools, deck] = await Promise.all([
    Api.getCards(),
    Api.getPools(),
    deckId ? Api.getDeck(deckId) : null,
  ]);
  cardById = Object.fromEntries(allCards.map((c) => [c.id, c]));

  if (deck) {
    applyDeckState(deck);
  } else if (deckId) {
    deckId = null;
    setSaveStatus("デッキが見つかりません。保存すると新しいデッキになります", "error");
  }
  savedStateKey = deckStateKey();

  const draft = takeExportDraft();
  if (draft) applyDeckState(draft);

  renderPoolPicker();
  renderDeck();
  onPoolSelectionChanged();

  // Baseline snapshot -- undoing all the way back lands on the deck as it
  // was when the page loaded, not an empty deck.
  deckHistory = [snapshotDeck()];
  historyIndex = 0;
  updateUndoRedoButtons();
}

// 画像出力の画面から「戻る」で、編集していたときの状態のまま復元された場合。
// 向こうで並び順を変えていたら、それだけを取り込む。
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  const draft = takeExportDraft();
  if (!draft) return;
  const before = deckStateKey();
  applyDeckState(draft);
  if (deckStateKey() === before) return;
  renderDeck();
  pushHistory();
});

let savingDeck = null; // 保存中のPromise(連打で二重に保存しない)

function saveDeck() {
  if (!savingDeck) savingDeck = sendDeck().finally(() => (savingDeck = null));
  return savingDeck;
}

async function sendDeck() {
  const state = currentDeckState();
  if (!state.name) {
    setSaveStatus("デッキ名を入力してください", "error");
    return false;
  }
  try {
    const deck = await Api.saveDeck({ id: deckId, ...state });
    deckId = deck.id;
    history.replaceState(null, "", `builder.html?id=${encodeURIComponent(deckId)}`);
    nameInput.value = deck.name; // 同じ名前のデッキがあると「(1)」等が付く
    savedStateKey = deckStateKey();
    setSaveStatus("保存しました", "success");
    return true;
  } catch (err) {
    setSaveStatus(err.message, "error");
    return false;
  }
}

document.getElementById("save-back-btn").addEventListener("click", async () => {
  if (await saveDeck()) location.href = "index.html";
});

document.getElementById("discard-back-btn").addEventListener("click", async () => {
  if (deckStateKey() !== savedStateKey) {
    const confirmed = await showConfirm("作業内容が失われますが大丈夫ですか?", { confirmText: "戻る" });
    if (!confirmed) return;
  }
  location.href = "index.html";
});

document.getElementById("export-image-btn").addEventListener("click", () => {
  if (!deckId) {
    setSaveStatus("画像を出力する前に一度保存してください", "error");
    return;
  }
  // Export should reflect what's currently on screen, not the last-saved
  // version — stash the in-memory state for deck-view.js to pick up instead
  // of fetching the (possibly stale) saved deck.
  sessionStorage.setItem(`${EXPORT_DRAFT_PREFIX}${deckId}`, JSON.stringify(currentDeckState()));
  location.href = `deck-view.html?id=${encodeURIComponent(deckId)}`;
});

// ---- Dismissible hint bar (左クリックで追加、右クリックで削除できます) ----
// 一度✕で閉じたら、別のデッキを開いた時も含めて二度と出さない
// (デッキ単位ではなくアプリ全体で1回だけの案内という位置づけ)。

const BUILDER_HINT_DISMISSED_KEY = "deck-viewer-builder-hint-dismissed";
const builderHintBar = document.getElementById("builder-hint-bar");

if (localStorage.getItem(BUILDER_HINT_DISMISSED_KEY) !== "true") {
  builderHintBar.hidden = false;
}

document.getElementById("builder-hint-close-btn").addEventListener("click", () => {
  localStorage.setItem(BUILDER_HINT_DISMISSED_KEY, "true");
  builderHintBar.hidden = true;
});

init().catch((err) => {
  // 読み込めていない空の状態で保存すると、元のデッキを空で上書きしてしまう。
  document.getElementById("save-back-btn").disabled = true;
  document.getElementById("export-image-btn").disabled = true;
  setSaveStatus(err.message, "error");
});
