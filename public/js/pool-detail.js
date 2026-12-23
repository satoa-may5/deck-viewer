const params = new URLSearchParams(location.search);
const poolId = params.get("id");

const nameInput = document.getElementById("pool-name-input");
const cardCountEl = document.getElementById("pool-card-count");
const cardListEl = document.getElementById("card-list");
const viewToggle = document.getElementById("view-toggle");

const VIEW_MODE_KEY = "deck-viewer-pool-view-mode";
let viewMode = localStorage.getItem(VIEW_MODE_KEY) || "grid";
let latestCards = [];
let currentPool = null;

async function setThumbnail(card) {
  currentPool = await Api.updatePool(poolId, { thumbnailCardId: card.id });
  exitThumbnailMode();
}

function updateViewToggleUI() {
  for (const btn of viewToggle.querySelectorAll(".view-toggle-btn")) {
    btn.classList.toggle("active", btn.dataset.view === viewMode);
  }
}

function setViewMode(mode) {
  viewMode = mode;
  localStorage.setItem(VIEW_MODE_KEY, mode);
  updateViewToggleUI();
  renderCards();
}

viewToggle.addEventListener("click", (e) => {
  const btn = e.target.closest(".view-toggle-btn");
  if (!btn) return;
  setViewMode(btn.dataset.view);
});

function dragHandle() {
  const span = document.createElement("span");
  span.className = "drag-handle";
  span.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none"><path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  return span;
}

function displayName(card) {
  return card.name || "(名称未設定)";
}

// ---- Auto card naming (CARD-001, CARD-002, ...) ----

function computeNextCardNumber(cards) {
  let max = 0;
  for (const c of cards) {
    const m = /^CARD-(\d+)$/.exec(c.name || "");
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max + 1;
}

function formatCardName(n) {
  return `CARD-${String(n).padStart(3, "0")}`;
}

// ---- Bulk selection ----

const selectModeBtn = document.getElementById("select-mode-btn");
const selectionBar = document.getElementById("selection-bar");
const selectionCountEl = document.getElementById("selection-count");
const selectionDeleteBtn = document.getElementById("selection-delete-btn");
const selectionCancelBtn = document.getElementById("selection-cancel-btn");

let selectMode = false;
let selectedIds = new Set();

function updateSelectionUI() {
  selectionCountEl.textContent = selectedIds.size > 0 ? `${selectedIds.size}件選択中` : "選択してください";
  selectionDeleteBtn.disabled = selectedIds.size === 0;
}

function toggleSelect(id) {
  if (selectedIds.has(id)) selectedIds.delete(id);
  else selectedIds.add(id);
  updateSelectionUI();
}

function enterSelectMode() {
  if (thumbnailMode) return;
  selectMode = true;
  selectedIds.clear();
  selectModeBtn.hidden = true;
  selectionBar.hidden = false;
  thumbnailModeBtn.hidden = true;
  updateSelectionUI();
  renderCards();
}

function leaveSelectMode() {
  selectMode = false;
  selectedIds.clear();
  selectModeBtn.hidden = false;
  selectionBar.hidden = true;
  thumbnailModeBtn.hidden = false;
}

selectModeBtn.addEventListener("click", enterSelectMode);
selectionCancelBtn.addEventListener("click", () => {
  leaveSelectMode();
  renderCards();
});

selectionDeleteBtn.addEventListener("click", async () => {
  if (selectedIds.size === 0) return;
  if (!(await showConfirm(`選択した${selectedIds.size}件のカードを削除します。よろしいですか?`))) return;
  selectionDeleteBtn.disabled = true;
  try {
    for (const id of selectedIds) await Api.deleteCard(id);
  } finally {
    // 途中で失敗しても、そこまでに消えた分は画面に反映する。
    leaveSelectMode();
    await reloadCards();
  }
});

// ---- Thumbnail selection mode ----

const thumbnailModeBtn = document.getElementById("thumbnail-mode-btn");
let thumbnailMode = false;

function enterThumbnailMode() {
  if (selectMode) return;
  thumbnailMode = true;
  thumbnailModeBtn.textContent = "サムネイルにするカードを選択(キャンセル)";
  thumbnailModeBtn.classList.add("active");
  selectModeBtn.hidden = true;
  renderCards();
}

function exitThumbnailMode() {
  thumbnailMode = false;
  thumbnailModeBtn.textContent = "サムネイルを設定";
  thumbnailModeBtn.classList.remove("active");
  selectModeBtn.hidden = false;
  renderCards();
}

thumbnailModeBtn.addEventListener("click", () => {
  if (thumbnailMode) exitThumbnailMode();
  else enterThumbnailMode();
});

const filter = createCardFilter({ onChange: renderCards });

// サーバーからカードを取り直して表示する(追加・編集・削除・並び替えの後)。
async function reloadCards() {
  latestCards = await Api.getCards(poolId);
  cardCountEl.textContent = `${latestCards.length}枚`;
  filter.setCards(latestCards);
  renderCards();
}

// 手元にあるカードで表示だけ作り直す(絞り込み・表示の切り替え・選択モード)。
function renderCards() {
  const visibleCards = latestCards.filter(filter.matches);
  if (visibleCards.length === 0) {
    cardListEl.className = "";
    cardListEl.innerHTML =
      latestCards.length === 0
        ? '<div class="empty-state">まだカードがありません。右下の＋ボタンから追加してください。</div>'
        : '<div class="empty-state">絞り込み条件に一致するカードがありません。</div>';
    return;
  }
  const isGrid = viewMode === "grid";
  cardListEl.className = isGrid ? "grid" : "deck-list";
  cardListEl.replaceChildren(...visibleCards.map(isGrid ? createCardGridItem : createCardRow));
}

// ---- List view ----

// 一覧表示・グリッド表示の両方で共有する、カード右上のステータスバッジ。
// 「複数枚追加」で登録されたまま一度も編集されていないカードに出す。
function appendCardStatusBadge(container, card) {
  if (!card.unedited) return;
  const badge = document.createElement("span");
  badge.className = "unedited-badge";
  badge.title = "画像だけ登録されていて、まだ情報が入力されていません";
  badge.textContent = "未編集";
  container.appendChild(badge);
}

function cardCaption(card) {
  const parts = [];
  if (card.type && CARD_TYPE_LABELS[card.type]) parts.push(CARD_TYPE_LABELS[card.type]);
  if (card.rarity) parts.push(card.rarity);
  if (card.cost !== null && card.cost !== undefined) parts.push(`必要エナジー ${card.cost}`);
  if (card.ap !== null && card.ap !== undefined) parts.push(`AP ${card.ap}`);
  if (card.bp) parts.push(`BP ${card.bp}`);
  if (card.color) parts.push(card.color);
  if (card.generatedEnergy) parts.push(`発生エナジー ${card.generatedEnergy}`);
  if (card.attribute && card.attribute.length > 0) parts.push(card.attribute.join("/"));
  if (card.trigger && TRIGGER_LABELS[card.trigger]) parts.push(`トリガー: ${TRIGGER_LABELS[card.trigger]}`);
  if (card.parallel) parts.push("パラレル");
  return parts.join(" ・ ");
}

function createCardRow(card) {
  const row = document.createElement("div");
  row.className = "card-row";
  row.dataset.id = card.id;
  if (selectMode && selectedIds.has(card.id)) row.classList.add("selected");
  const isThumbnail = currentPool && currentPool.thumbnailCardId === card.id;

  const thumb = document.createElement("div");
  thumb.className = "card-row-thumb";
  if (isThumbnail) {
    thumb.classList.add("is-thumbnail");
    thumb.title = "カードプールのサムネイル";
  }
  const img = document.createElement("img");
  img.src = Api.cardImageUrl(card);
  img.alt = displayName(card);
  img.draggable = false;
  thumb.appendChild(img);
  appendCardStatusBadge(thumb, card);

  if (thumbnailMode) {
    row.classList.add("selectable-row");
    row.addEventListener("click", (e) => {
      if (e.target.closest(".drag-handle")) return;
      setThumbnail(card);
    });
  } else if (selectMode) {
    row.classList.add("selectable-row");
    row.addEventListener("click", (e) => {
      if (e.target.closest(".drag-handle")) return;
      toggleSelect(card.id);
      row.classList.toggle("selected", selectedIds.has(card.id));
    });
  } else {
    row.classList.add("editable-row");
    row.addEventListener("click", (e) => {
      if (e.target.closest(".drag-handle")) return;
      openCardModal(card);
    });
  }

  const info = document.createElement("div");
  info.className = "card-row-info";
  const title = document.createElement("strong");
  title.textContent = displayName(card);
  const small = document.createElement("small");
  small.textContent = cardCaption(card);
  info.appendChild(title);
  info.appendChild(small);

  row.appendChild(dragHandle());
  row.appendChild(thumb);
  row.appendChild(info);
  return row;
}

// ---- Grid view ----

function createCardGridItem(card) {
  const item = document.createElement("div");
  item.className = "card-item";
  item.dataset.id = card.id;

  const frame = document.createElement("div");
  frame.className = "card-frame";
  const img = document.createElement("img");
  img.src = Api.cardImageUrl(card);
  img.alt = displayName(card);
  img.draggable = false;
  frame.appendChild(img);

  if (thumbnailMode) {
    frame.classList.add("selectable-frame");
    frame.addEventListener("click", () => setThumbnail(card));
  } else if (selectMode) {
    frame.classList.add("selectable-frame");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "grid-select-checkbox";
    checkbox.checked = selectedIds.has(card.id);
    checkbox.addEventListener("click", (e) => e.stopPropagation());
    checkbox.addEventListener("change", () => toggleSelect(card.id));
    frame.appendChild(checkbox);
    frame.addEventListener("click", (e) => {
      if (e.target === checkbox) return;
      checkbox.checked = !checkbox.checked;
      toggleSelect(card.id);
    });
  } else {
    frame.classList.add("editable-frame");
    frame.addEventListener("click", () => openCardModal(card));
  }

  if (currentPool && currentPool.thumbnailCardId === card.id) {
    // The flush border lives on the frame (tight fit around the card
    // image); the small protruding banner lives on the item instead, since
    // the frame clips to its own rounded corners for the card image, which
    // would also clip the banner where it's meant to peek out above the
    // card's own top edge.
    frame.classList.add("is-thumbnail");
    item.classList.add("is-thumbnail");
    item.title = "カードプールのサムネイル";
  }
  appendCardStatusBadge(frame, card);

  if (!thumbnailMode && !selectMode) {
    const zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = "grid-zoom-btn";
    zoomBtn.title = "拡大表示";
    zoomBtn.textContent = "⤢";
    zoomBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCardZoom(card);
    });
    frame.appendChild(zoomBtn);
  }

  item.appendChild(frame);

  const caption = document.createElement("div");
  caption.className = "card-caption";
  caption.textContent = displayName(card);
  item.appendChild(caption);

  return item;
}

// ---- Card zoom lightbox ----

const cardZoomOverlay = document.getElementById("card-zoom-overlay");
const cardZoomImg = document.getElementById("card-zoom-img");

function openImageZoom(src, alt) {
  cardZoomImg.src = src;
  cardZoomImg.alt = alt || "";
  cardZoomOverlay.hidden = false;
}

function openCardZoom(card) {
  openImageZoom(Api.cardImageUrl(card), displayName(card));
}

function closeCardZoom() {
  cardZoomOverlay.hidden = true;
}

document.getElementById("card-zoom-close").addEventListener("click", closeCardZoom);
bindModalDismissal(cardZoomOverlay, { onCancel: closeCardZoom });

// 絞り込み中は見えているカードの中だけで並び替わる(隠れているカードの位置は
// 変わらない。サーバー側のmergeOrder()参照)。
async function saveCardOrder(order) {
  try {
    await Api.reorderCards(order);
  } finally {
    await reloadCards();
  }
}
makeSortable(cardListEl, { itemSelector: ".card-row", onReorder: saveCardOrder });
makeSortable(cardListEl, {
  itemSelector: ".card-item",
  handleSelector: ".card-frame",
  axis: "grid",
  onReorder: saveCardOrder,
});

nameInput.addEventListener("change", async () => {
  if (!currentPool) return;
  const name = nameInput.value.trim();
  try {
    if (name && name !== currentPool.name) currentPool = await Api.renamePool(poolId, name);
  } finally {
    // 空欄なら元の名前に戻す。同じ名前が既にあれば「(1)」等が付くので、実際の名前を出す。
    nameInput.value = currentPool.name;
  }
});

nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !isImeKeydown(e)) nameInput.blur();
});

// ---- Add/edit-card modal ----

const OUTPUT_W = 630;
const OUTPUT_H = 880;

const modal = document.getElementById("add-card-modal");
const modalTitle = document.getElementById("modal-title");
const modalImageArea = document.getElementById("modal-image-area");
const modalFileInput = document.getElementById("modal-file-input");
const modalNameInput = document.getElementById("modal-card-name");
const modalCardNameInput = document.getElementById("modal-card-cardname");
const modalTypeInput = document.getElementById("modal-card-type");
const modalCostInput = document.getElementById("modal-card-cost");
const modalColorInput = document.getElementById("modal-card-color");
const modalTriggerInput = document.getElementById("modal-card-trigger");
const modalParallelInput = document.getElementById("modal-card-parallel");
const modalRarityInput = document.getElementById("modal-card-rarity");
const modalApInput = document.getElementById("modal-card-ap");
const modalBpInput = document.getElementById("modal-card-bp");
const modalAttributeInput = document.getElementById("modal-card-attribute");
const modalGeneratedEnergyInput = document.getElementById("modal-card-generated-energy");
const modalEffectInput = document.getElementById("modal-card-effect");

// 特徴(attribute)はカンマ区切りのテキスト欄で入力する(タグピッカー等は今回作らず、
// マニュアル入力時は簡易さを優先)。
function parseAttributeInput(value) {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
const modalSaveBtn = document.getElementById("modal-save-btn");
const modalDeleteBtn = document.getElementById("modal-delete-btn");
const modalOricardEditBtn = document.getElementById("modal-oricard-edit-btn");
const modalStatus = document.getElementById("modal-status");
const modalActionsNormal = document.getElementById("modal-actions-normal");

let croppedBlob = null;
let editingCard = null; // null = adding a new card, otherwise the card being edited

function setModalStatus(message, kind) {
  modalStatus.textContent = message;
  modalStatus.className = `status-message ${kind || ""}`;
}

function showImagePlaceholder() {
  modalImageArea.innerHTML = "";
  const placeholder = document.createElement("div");
  placeholder.className = "image-placeholder";
  placeholder.textContent = "＋ 画像を選択";
  placeholder.addEventListener("click", () => modalFileInput.click());
  modalImageArea.appendChild(placeholder);
}

function showImagePreview(src) {
  modalImageArea.innerHTML = "";
  const preview = document.createElement("div");
  preview.className = "image-preview";
  const img = document.createElement("img");
  img.src = src;
  img.draggable = false;
  preview.appendChild(img);
  preview.addEventListener("click", () => modalFileInput.click());

  const zoomBtn = document.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "grid-zoom-btn";
  zoomBtn.title = "拡大表示";
  zoomBtn.textContent = "⤢";
  zoomBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openImageZoom(src, modalNameInput.value || "");
  });
  preview.appendChild(zoomBtn);

  modalImageArea.appendChild(preview);
}

// トリミングし直した画像(未保存)があればそれを、無ければ登録済みの画像を出す。
let previewObjectUrl = null;
function refreshImageArea() {
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = croppedBlob ? URL.createObjectURL(croppedBlob) : null;
  if (previewObjectUrl) showImagePreview(previewObjectUrl);
  else if (editingCard) showImagePreview(Api.cardImageUrl(editingCard));
  else showImagePlaceholder();
}

// ---- トリミングのポップアップ ----
//
// 「1枚追加/編集」と「複数枚追加」の両方から使う。OKを押すと、切り抜いた画像を
// openCropPopup()に渡したonDone(blob)で返す。キャンセルなら何も呼ばれない。

const cropPopup = document.getElementById("crop-popup");
const cropOkBtn = document.getElementById("crop-popup-ok");
const cropTool = new CropTool(document.getElementById("crop-popup-stage"));
let onCropDone = null;

async function openCropPopup(file, onDone) {
  onCropDone = onDone;
  cropPopup.hidden = false;
  cropOkBtn.disabled = true; // 読み込めるまでは切り抜けない
  try {
    await cropTool.loadFile(file);
    cropOkBtn.disabled = false;
  } catch (err) {
    closeCropPopup();
    showToast(err.message, { type: "error", duration: 6000 });
  }
}

function closeCropPopup() {
  cropPopup.hidden = true;
  modalFileInput.value = ""; // 同じファイルを選び直してもchangeが起きるように
}

cropOkBtn.addEventListener("click", async () => {
  cropOkBtn.disabled = true;
  try {
    const blob = await cropTool.toBlob(OUTPUT_W, OUTPUT_H);
    closeCropPopup();
    onCropDone(blob);
  } catch (err) {
    cropOkBtn.disabled = false;
    showToast(err.message, { type: "error" });
  }
});
document.getElementById("crop-popup-cancel").addEventListener("click", closeCropPopup);
document.getElementById("crop-popup-close").addEventListener("click", closeCropPopup);

modalFileInput.addEventListener("change", () => {
  const file = modalFileInput.files[0];
  if (!file) return;
  openCropPopup(file, (blob) => {
    croppedBlob = blob;
    refreshImageArea();
  });
});

// ---- 入力欄とカードの項目の対応 ----

function fillModalFields(card = {}) {
  modalNameInput.value = card.name || "";
  modalNameInput.placeholder = formatCardName(computeNextCardNumber(latestCards));
  modalCardNameInput.value = card.cardName || "";
  modalTypeInput.value = card.type || "";
  modalCostInput.value = card.cost ?? "";
  modalColorInput.value = card.color || "";
  modalTriggerInput.value = card.trigger || "";
  modalParallelInput.checked = Boolean(card.parallel);
  modalRarityInput.value = card.rarity || "";
  modalApInput.value = card.ap ?? "";
  modalBpInput.value = card.bp || "";
  modalAttributeInput.value = (card.attribute || []).join(", ");
  modalGeneratedEnergyInput.value = card.generatedEnergy || "";
  modalEffectInput.value = card.effect || "";
}

function readModalFields() {
  return {
    // 空欄なら、プレースホルダーに出している次の連番(CARD-001形式)をそのまま使う。
    name: modalNameInput.value.trim() || modalNameInput.placeholder,
    cardName: modalCardNameInput.value.trim(),
    type: modalTypeInput.value,
    cost: modalCostInput.value,
    color: modalColorInput.value.trim(),
    trigger: modalTriggerInput.value,
    parallel: modalParallelInput.checked,
    rarity: modalRarityInput.value.trim(),
    ap: modalApInput.value,
    bp: modalBpInput.value.trim(),
    attribute: parseAttributeInput(modalAttributeInput.value),
    generatedEnergy: modalGeneratedEnergyInput.value.trim(),
    effect: modalEffectInput.value.trim(),
  };
}

// card を渡すと編集、省略すると新規追加。
function openCardModal(card = null) {
  editingCard = card;
  croppedBlob = null;
  fillModalFields(card || {});
  refreshImageArea();
  setModalStatus("", "");
  modalTitle.textContent = card ? "カードを編集" : "カードを追加";
  modalDeleteBtn.hidden = !card;
  // オリカメーカーで作ったカード(作成時の設定が残っている)だけ再編集できる。
  modalOricardEditBtn.hidden = !(card && card.hasOricardState);
  modal.hidden = false;
}

modalOricardEditBtn.addEventListener("click", () => {
  const card = editingCard;
  if (!card) return;
  closeAddCardModal();
  openOricardModal(card);
});

modalDeleteBtn.addEventListener("click", async () => {
  if (!editingCard) return;
  if (!(await showConfirm(`「${displayName(editingCard)}」を削除します。よろしいですか?`))) return;
  await Api.deleteCard(editingCard.id);
  closeAddCardModal();
  await reloadCards();
});

function closeAddCardModal() {
  modal.hidden = true;
  modalFileInput.value = "";
}

document.getElementById("close-modal-btn").addEventListener("click", closeAddCardModal);

bindModalDismissal(modal, {
  onCancel: closeAddCardModal,
  onConfirm: () => modalSaveBtn.click(),
});
bindModalDismissal(cropPopup, {
  onCancel: closeCropPopup,
  onConfirm: () => cropOkBtn.click(),
});

// ---- Add-card entry point: choice between 1枚 / 複数枚 ----

const addChoiceModal = document.getElementById("add-choice-modal");

function openAddChoiceModal() {
  addChoiceModal.hidden = false;
}

function closeAddChoiceModal() {
  addChoiceModal.hidden = true;
}

document.getElementById("open-add-card-btn").addEventListener("click", openAddChoiceModal);
document.getElementById("close-add-choice-modal-btn").addEventListener("click", closeAddChoiceModal);
bindModalDismissal(addChoiceModal, { onCancel: closeAddChoiceModal });

document.getElementById("add-choice-single-btn").addEventListener("click", () => {
  closeAddChoiceModal();
  openCardModal();
});
document.getElementById("add-choice-bulk-btn").addEventListener("click", () => {
  closeAddChoiceModal();
  openBulkAddModal();
});
document.getElementById("add-choice-oricard-btn").addEventListener("click", () => {
  closeAddChoiceModal();
  openOricardModal();
});

// ---- オリカを追加(UA-makerを別ファイルのiframeとして埋め込む) ----
//
// public/oricard/(index.html + materials.js)はgit管理対象で、配布用exeにも
// 同梱される(pkg.assetsの"public/**/*"配下)。ただし念のため、ファイルが
// 存在しない環境でも壊れないよう、開く前にHEADで存在確認し、無ければ
// 「利用不可」のメッセージだけ出して静かに機能を諦める。

const oricardModal = document.getElementById("oricard-modal");
const oricardFrame = document.getElementById("oricard-frame");
const oricardUnavailable = document.getElementById("oricard-unavailable");
const oricardStatus = document.getElementById("oricard-status");
const oricardAddBtn = document.getElementById("oricard-add-btn");
const oricardPngBtn = document.getElementById("oricard-png-btn");
const oricardJsonSaveBtn = document.getElementById("oricard-json-save-btn");
const oricardJsonLoadBtn = document.getElementById("oricard-json-load-btn");
const oricardJsonFile = document.getElementById("oricard-json-file");
const oricardModalTitle = document.getElementById("oricard-modal-title");
let oricardOpenToken = 0;
let oricardEditingCard = null; // null = 新規追加、カード = そのカードの編集

// card を渡すと、そのオリカを作成時の設定で開き直す「編集モード」になる
// (保存すると新規追加ではなく、そのカードを更新する)。
async function openOricardModal(card = null) {
  oricardEditingCard = card;
  oricardModalTitle.textContent = card ? "オリカを編集" : "オリカを追加";
  oricardAddBtn.textContent = card ? "このカードを更新する" : "このカードを追加する";
  oricardStatus.textContent = "";
  oricardStatus.className = "status-message";
  oricardUnavailable.hidden = true;
  oricardFrame.hidden = false;
  oricardAddBtn.disabled = false;
  let available = true;
  try {
    const res = await fetch("oricard/index.html", { method: "HEAD" });
    available = res.ok;
  } catch (err) {
    available = false;
  }
  if (available) {
    // 前回開いた時の入力を残さない、毎回まっさらな状態で開く。
    // closeOricardModal()のsrc="about:blank"でもonloadは発火するので、この回の
    // オープンを表すトークンを持たせ、閉じた後のポーリングが走り続けないようにする。
    const openToken = ++oricardOpenToken;
    oricardFrame.onload = () => {
      const win = oricardFrame.contentWindow;
      if (!win || openToken !== oricardOpenToken) return;
      // oricard/index.html側は素材(200枚超)を非同期で読み込んでおり、iframeの
      // load イベント自体はその完了を待たない。読み込み完了前にスタイルを
      // 適用すると、後から終わる非同期処理(initForm→render)に上書きされて
      // 何も反映されないことがあったため、window.oricardReady が立つまで待つ。
      const applyWhenReady = () => {
        if (openToken !== oricardOpenToken) return; // 閉じられた/開き直された
        if (!win.oricardReady) {
          setTimeout(applyWhenReady, 50);
          return;
        }
        // 同じカードプール内の既存カードの「特徴」を、オリカメーカー側の
        // 特徴欄の入力候補として渡す(setTraitSuggestionsはoricard/index.html側で
        // 公開しているフック)。
        if (typeof win.setTraitSuggestions === "function") {
          const traits = new Set();
          for (const card of latestCards) {
            for (const a of card.attribute || []) traits.add(a);
          }
          win.setTraitSuggestions([...traits].sort());
        }
        // このカードプールに保存済みの「スタイル」(カード名イラスト・枠の色/明度・
        // 背景イラスト・テキストエリアイラスト)があれば自動的に適用する。
        // 「カードプールにこのスタイルを保存」ボタン(oricard側のUI)からの
        // 呼び出しを受け取るフック。実際の保存処理はpoolIdを知っているこちら側で行う。
        win.onSaveStyleClick = saveOricardStyleToPool;

        // ここまでの内容を「まだ何も編集していない」基準点として記録する。
        // X閉じるときの確認要否はここからの差分だけで判定する。
        const captureBaseline = () => {
          if (typeof win.exportOricard === "function") {
            oricardBaselineSnapshot = snapshotOricardState(win.exportOricard().state);
          }
        };

        if (oricardEditingCard) {
          // 編集モード: そのカードを作ったときの設定をそのまま読み込む
          // (スタイルもその中に入っているので、プールのスタイルは被せない)。
          // 読み込めないまま「更新する」を押すと、まっさらな状態で上書きしてしまうので
          // ボタンを押せなくする。
          Api.getOricardState(oricardEditingCard.id)
            .then((state) => {
              if (openToken !== oricardOpenToken) return;
              if (!state) throw new Error("このカードの作成時の設定が見つかりませんでした");
              win.oricardLoadJsonText(JSON.stringify(state));
              captureBaseline(); // 読み込み後の状態を基準にする
            })
            .catch((err) => {
              if (openToken !== oricardOpenToken) return;
              oricardStatus.textContent = err.message;
              oricardStatus.className = "status-message error";
              oricardAddBtn.disabled = true;
            });
          return;
        }
        // 保存済みスタイルは常に反映する。以前は「自動適用オフ」で読み込まない
        // 設定にしていたが、その状態だと編集を始めた時点で画面が素の状態になり、
        // そのまま保存すると保存済みスタイルを空で上書きしてしまっていた。
        if (currentPool && currentPool.oricardStyle && typeof win.applyOricardStyle === "function") {
          win.applyOricardStyle(currentPool.oricardStyle);
        }
        captureBaseline();
      };
      applyWhenReady();
    };
    oricardFrame.src = `oricard/index.html?_=${Date.now()}`;
  } else {
    oricardFrame.hidden = true;
    oricardUnavailable.hidden = false;
    oricardAddBtn.disabled = true;
  }
  oricardModal.hidden = false;
  document.body.style.overflow = "hidden"; // 背後のカード一覧のスクロールを禁止
}

function closeOricardModal() {
  oricardOpenToken++; // 実行中のapplyWhenReadyポーリングを打ち切る
  oricardEditingCard = null;
  oricardModal.hidden = true;
  oricardFrame.src = "about:blank"; // 4.5MBのmaterials.jsをメモリに残さない
  document.body.style.overflow = "";
  oricardBaselineSnapshot = null;
}

// モーダルを開いた直後(カードプールのスタイル自動適用が終わった時点)の状態を
// 記録しておき、「編集内容あり」の判定はそこからの差分だけで行う。スタイルが
// 自動適用されただけの状態(name/illustが埋まっている)を「編集済み」と誤判定して
// 毎回確認ダイアログを出してしまう不具合があったための対応。
// state全体(BP・レイド・トリガー・色なども含む)を比較対象にする -- 一部の
// フィールドだけを抜き出していたところ、そこに含まれていないフィールド
// (BP・レイドなど)を変更しても「編集なし」と誤判定される不具合があった。
let oricardBaselineSnapshot = null;
function snapshotOricardState(state) {
  return JSON.stringify(state);
}
function oricardModalHasEdits() {
  const win = oricardFrame.contentWindow;
  const exportFn = win && win.exportOricard;
  if (!exportFn) return false;
  if (oricardBaselineSnapshot === null) return false; // まだ読み込み中(=何も編集できていない)
  return snapshotOricardState(exportFn().state) !== oricardBaselineSnapshot;
}

async function attemptCloseOricardModal() {
  if (oricardModalHasEdits()) {
    const ok = await showConfirm("編集内容が消えますが、閉じてよろしいですか？", {
      confirmText: "閉じる",
      cancelText: "キャンセル",
    });
    if (!ok) return;
  }
  closeOricardModal();
}

document.getElementById("close-oricard-modal-btn").addEventListener("click", attemptCloseOricardModal);
// 枠外クリックでは閉じない(bindModalDismissalを使わない)。誤操作で
// 編集内容を失わないようにするための明示的な仕様。

oricardAddBtn.addEventListener("click", async () => {
  const win = oricardFrame.contentWindow;
  const exportFn = win && win.exportOricard;
  if (!exportFn) {
    oricardStatus.textContent = "オリカメーカーの読み込みが完了していません";
    oricardStatus.className = "status-message error";
    return;
  }
  // state/canvasはUA-maker側のトップレベルconst/letなのでwindowのプロパティ
  // としては見えない(iframe.contentWindow.state は常にundefined) -- 唯一
  // window直下に生やしたexportOricard()経由でだけ読み出せる(oricard/index.html
  // 末尾のコメント参照)。
  const { state, canvas, COLORS } = exportFn();
  // UA-maker側の色キー(B/G/P/R/Y)→このアプリの色表記(赤/青/緑/黄/紫)は、
  // ハードコードせずUA-maker自身のCOLORS定義(jpラベル)から引く。
  const colorEntry = COLORS.find((c) => c.k === state.color);
  const bpSuffix = { plus: "+", minus: "-", plusminus: "±" }[state.bpMod] || "";

  // カードスタイル(イラスト3種+枠の色/明度)がこのプールの保存済みスタイルと
  // 違っていたら、ついでに保存するか聞く。答えが何であれカードの追加自体は行う。
  // "apply" は保存した上で、以降このプールでオリカを開いたとき自動適用する。
  let styleChoice = "no";
  if (typeof win.getOricardStyle === "function") {
    const current = oricardStyleSignature(win.getOricardStyle());
    const saved = oricardStyleSignature(currentPool && currentPool.oricardStyle);
    if (current !== saved) {
      styleChoice = await showChoice(
        "このカードスタイルを保存しますか？",
        [
          // 先頭＝枠外クリック/Escapeで選ばれる選択肢。カードの追加自体をやめる。
          { label: "キャンセル", value: "cancel" },
          { label: "保存しない", value: "no" },
          { label: "保存する", value: "save", variant: "primary" },
        ],
        { wide: true, warning: styleSaveWarning() }
      );
      if (styleChoice === "cancel") return; // カードも追加しない
    }
  }

  // 進行中であることはボタンのラベルで示す(モーダル内に別途メッセージは出さない)。
  const editing = oricardEditingCard;
  const addBtnLabel = oricardAddBtn.textContent;
  oricardAddBtn.textContent = editing ? "更新中..." : "追加中...";
  oricardStatus.textContent = "";
  oricardStatus.className = "status-message";
  oricardAddBtn.disabled = true;
  try {
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("画像の生成に失敗しました"))), "image/png");
    });
    // オリカメーカーの入力内容 → このアプリのカード項目への対応(新規/更新で共通)。
    const fields = {
      cardName: state.name || "",
      type: state.type,
      cost: state.req,
      color: colorEntry ? colorEntry.jp : "",
      trigger: state.trigger === "none" ? "" : state.trigger,
      ap: state.ap,
      // BPはUA-maker側もキャラクター以外は非表示・無視しているのに合わせる。
      bp: state.type === "character" && state.bp ? `${state.bp}${bpSuffix}` : "",
      attribute: state.hasTraits && state.traits ? [state.traits] : [],
      generatedEnergy: `${state.gen}${state.addEnergy ? "+" : ""}`,
      // [[トークン]]は他の.dvpoolと同じ表記([登場時]等)に変換して保存する。
      // オリカメーカー側の入力欄は[[ ]]のままで、変換はここ(登録時)だけ。
      effect: oricardEffectToText(state.effect),
    };
    let card;
    if (editing) {
      await Api.replaceCardImage(editing.id, blob);
      card = await Api.updateCard(editing.id, fields);
    } else {
      card = await Api.addCard({
        name: formatCardName(computeNextCardNumber(latestCards)),
        ...fields,
        poolId,
        imageBlob: blob,
      });
    }
    // 作成時の設定を控えておく(後でスタイルを変えたときに描き直せるように)。
    // 失敗しても登録自体は成功しているので、握りつぶして先へ進む。
    try {
      await Api.saveOricardState(card.id, state);
    } catch (err) {
      console.warn("作成時の設定を保存できませんでした", err);
    }
    if (styleChoice === "save") {
      // 上書き確認は既に「保存しますか？」で取ってあるので、ここでは出さない。
      // 既存のオリカも描き直すかどうかはカードプールの設定に従う。
      await saveOricardStyleToPool(oricardFrame, {
        confirmOverwrite: false,
        applyToAll: applyStyleToExisting(),
      });
    }
    await reloadCards();
    // 登録結果はモーダル内ではなく画面右下のトーストで知らせる(モーダルは閉じる)。
    closeOricardModal();
    showToast(`「${displayName(card)}」を${editing ? "更新" : "登録"}しました。`);
  } catch (err) {
    oricardStatus.textContent = err.message;
    oricardStatus.className = "status-message error";
  } finally {
    oricardAddBtn.disabled = false;
    oricardAddBtn.textContent = addBtnLabel;
  }
});

// オリカメーカーの効果テキストは、アイコン素材を [[トークン]] という独自記法で
// 埋め込んでいる(オリカメーカー内ではそのまま画像に描画される)。カードプールに
// 登録するときは、他の .dvpool のカードと同じ書き方に揃えたいので、ここで実際の
// 文字列へ置き換える。対応表は pool-exports/*.dvpool の効果テキスト実データ
// (約9000件)から拾った表記に合わせてある(丸括弧は全角、数字と+は半角)。
const ORICARD_EFFECT_TOKEN_TEXT = {
  // 黄色テキスト
  "impact-1": "[インパクト（1）]",
  "damage-2": "[ダメージ（2）]",
  "impact-mukou": "[インパクト無効]",
  "nerai-uchi": "[狙い撃ち]",
  "2-attack": "[2回アタック]",
  "2-block": "[2回ブロック]",
  step: "[ステップ]",
  "impact-plus-1": "[インパクト（+1）]",
  "damage-plus-1": "[ダメージ（+1）]",
  // ボタンは無いが、テンプレート文([[impact-mukou]]の説明など)の中で使われる
  impact: "[インパクト]",
  // 青色テキスト
  touzyouzi: "[登場時]",
  taizyouzi: "[退場時]",
  attack: "[アタック時]",
  block: "[ブロック時]",
  "zibunno-turn-tyu": "[自分のターン中]",
  "aiteno-turn-tyu": "[相手のターン中]",
  "kido-main": "[起動メイン]",
  // 白色テキスト
  "rest-ni-suru": "[レストにする]",
  "front-L": "[フロントLにある場合]",
  "energy-L": "[エナジーLにある場合]",
  "kono-cardo-wo-taizyo": "[このカードを退場させる]",
  "AP-1-harau": "[APを1支払う]",
  "tehuda-1": "[手札を1枚場外に置く]",
  "tehuda-2": "[手札を2枚場外に置く]",
  zyougai: "[場外にある場合]",
  // トリガー種別
  trigger: "[トリガー]",
  get: "[ゲット]",
  drow: "[ドロートリガー]",
  active: "[アクティブ]",
  color: "[カラートリガー]",
  special: "[スペシャルトリガー]",
  final: "[ファイナルトリガー]",
  raid_trigger: "[レイドトリガー]",
  // その他
  "turn-1": "[ターン1]",
  raid: "[レイド]",
  "character-2-energy": "2",
};

// [[energy]] はエナジー玉1個 = 数字の1。連続して置くと個数を表すので、
// 連なっている分をまとめて個数の数字にする([[energy]][[energy]] -> 2)。
const ORICARD_ENERGY_TOKEN = "[[energy]]";
function oricardEffectToText(effect) {
  return String(effect || "")
    .replace(/(?:\[\[energy\]\])+/g, (run) => String(run.length / ORICARD_ENERGY_TOKEN.length))
    .replace(/\[\[([^\]]+)\]\]/g, (whole, token) => {
      const text = ORICARD_EFFECT_TOKEN_TEXT[token];
      return text !== undefined ? text : whole; // 未知のトークンはそのまま残す
    });
}

// カード名イラスト・枠の色/明度・背景イラスト・テキストエリアイラストをこの
// カードプールに保存し、次回オリカメーカーを開いたときに自動適用されるようにする。
// oricard側の「カードプールにこのスタイルを保存」ボタン(window.onSaveStyleClick)
// から呼ばれる。戻り値の文字列がそのままoricard側のステータス表示に使われる。
// スタイルが「変わったか」を比べるための正規化。オリカメーカーが返す形と
// カードプールに保存されている形は同じキーなので、両方これに通して文字列比較する。
// enabled や previewImage は見た目そのものではないので比較対象に入れない。
// 未設定(null)は「イラスト無し・枠は既定色」と同じ扱いにする。
function oricardStyleSignature(style) {
  const slot = (s) => (s && s.data ? { data: s.data, zoom: s.zoom, panx: s.panx, pany: s.pany } : null);
  return JSON.stringify({
    name: slot(style && style.nameIllust),
    bg: slot(style && style.bgIllust),
    textarea: slot(style && style.textareaIllust),
    color: (style && style.nameFrameColor) || "#ffffff",
    brightness: style && style.nameFrameBrightness !== undefined ? style.nameFrameBrightness : 100,
  });
}

// 保存済みスタイルを、既に登録されているオリカにも反映する(画像を作り直す)。
// 作成時の設定(state)を残しているカードだけが対象で、それ以前に作られたカードや
// オリカ以外のカードは元データが無いので描き直せない。
// 描き直しにはオリカメーカーが要るので、画面外に一時的なiframeを立てて使う。
async function reRenderPoolOricards(style, onProgress) {
  const targets = latestCards.filter((c) => c.hasOricardState);
  if (targets.length === 0) return { done: 0, total: 0 };

  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0;";
  document.body.appendChild(frame);
  try {
    const win = await new Promise((resolve, reject) => {
      frame.onload = () => {
        const w = frame.contentWindow;
        const startedAt = Date.now();
        const wait = () => {
          if (w.oricardReady) return resolve(w);
          if (Date.now() - startedAt > 20000) return reject(new Error("オリカメーカーを読み込めませんでした"));
          setTimeout(wait, 50);
        };
        wait();
      };
      frame.src = `oricard/index.html?_=${Date.now()}`;
    });

    let done = 0;
    for (const card of targets) {
      const state = await Api.getOricardState(card.id);
      if (!state) continue; // 印はあるがファイルが無い(手で消した等) — 飛ばす
      const dataUrl = await win.renderOricardWithStyle(state, style);
      const blob = await (await fetch(dataUrl)).blob();
      await Api.replaceCardImage(card.id, blob);
      done++;
      if (onProgress) onProgress(done, targets.length);
    }
    return { done, total: targets.length };
  } finally {
    frame.remove();
  }
}

// applyToAll: true なら、保存した上で既存のオリカも同じスタイルで描き直す。
async function saveOricardStyleToPool(frame = oricardFrame, { confirmOverwrite = true, applyToAll = false } = {}) {
  const win = frame.contentWindow;
  if (!win || typeof win.getOricardStyle !== "function") {
    throw new Error("読み込みが完了していません");
  }
  if (confirmOverwrite && currentPool.oricardStyle) {
    const ok = await showConfirm("現在保存されているスタイルは消えますが、よろしいですか？", {
      confirmText: "保存する",
      cancelText: "キャンセル",
      danger: false,
    });
    if (!ok) return "";
  }
  const style = win.getOricardStyle();
  // 一覧に小さく出すためのプレビュー画像を一緒に保存しておく(表示のたびに
  // 4.6MBのオリカメーカーを読み込み直さずに済ませるため)。
  if (typeof win.getStylePreviewDataUrl === "function") {
    // 表示は130px幅なので、高DPI環境でぼやけないよう2倍の解像度で持っておく。
    style.previewImage = win.getStylePreviewDataUrl(260);
  }
  currentPool = await Api.updatePool(poolId, { oricardStyle: style });
  renderCardStyleSummary();
  // 結果はモーダル/iframe内ではなく画面右下のトーストで知らせる。
  showToast("カードプールにスタイルを保存しました");

  if (applyToAll) {
    const progress = showToast("既存のオリカを描き直しています...", { duration: 600000 });
    try {
      const { done, total } = await reRenderPoolOricards(style, (d, t) => {
        progress.textContent = `既存のオリカを描き直しています... (${d}/${t})`;
      });
      progress.remove();
      await reloadCards();
      if (total === 0) {
        showToast("描き直せる既存のオリカはありませんでした");
      } else {
        showToast(`既存のオリカ${done}枚を描き直しました`);
      }
    } catch (err) {
      progress.remove();
      showToast(`描き直しに失敗しました: ${err.message}`, { type: "error", duration: 6000 });
    }
  }
  return "";
}

oricardPngBtn.addEventListener("click", () => {
  const win = oricardFrame.contentWindow;
  if (win && typeof win.oricardDownloadPng === "function") win.oricardDownloadPng();
});
oricardJsonSaveBtn.addEventListener("click", () => {
  const win = oricardFrame.contentWindow;
  if (win && typeof win.oricardSaveJson === "function") win.oricardSaveJson();
});
oricardJsonLoadBtn.addEventListener("click", () => oricardJsonFile.click());
oricardJsonFile.addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const win = oricardFrame.contentWindow;
    if (!win || typeof win.oricardLoadJsonText !== "function") return;
    try {
      win.oricardLoadJsonText(ev.target.result);
    } catch (err) {
      oricardStatus.textContent = "JSON読込に失敗しました: " + err.message;
      oricardStatus.className = "status-message error";
    }
  };
  reader.readAsText(file);
});

// ---- カードスタイル(カード一覧の下の行 + 専用の編集モーダル) ----
//
// 「オリカを追加」画面はカード1枚を作る画面なので、スタイルだけを直したいときに
// 使うには余計な入力欄が多い。ここでは同じオリカメーカーをstyleOnlyモードで開き、
// スタイルに含まれる4項目(カード名イラスト・枠の色/明度・背景イラスト・
// テキストエリアイラスト)だけを編集できるようにしている。

const cardStyleSummary = document.getElementById("card-style-summary");
const cardStylePreview = document.getElementById("card-style-preview");
const cardStyleState = document.getElementById("card-style-state");
const cardStyleModal = document.getElementById("card-style-modal");
const cardStyleFrame = document.getElementById("card-style-frame");
const cardStyleUnavailable = document.getElementById("card-style-unavailable");
const cardStyleStatus = document.getElementById("card-style-status");
const cardStyleSaveBtn = document.getElementById("card-style-save-btn");
const cardStyleClearBtn = document.getElementById("card-style-clear-btn");
const cardStyleApplyExisting = document.getElementById("card-style-apply-existing");
let cardStyleOpenToken = 0;

// スタイルを保存したとき、登録済みのオリカも描き直すかどうか(カードプールごとの設定)。
// 既定はオン(未設定のプールも含む)。
function applyStyleToExisting() {
  return !currentPool || currentPool.oricardApplyToExisting !== false;
}
// このフラグがオンのときだけ、保存ダイアログに赤字の注意書きを出す。
function styleSaveWarning() {
  return applyStyleToExisting() ? "「保存する」を押した場合、既存のオリカ全てに変更が適用されます" : undefined;
}

cardStyleApplyExisting.addEventListener("change", async () => {
  const value = cardStyleApplyExisting.checked;
  try {
    currentPool = await Api.updatePool(poolId, { oricardApplyToExisting: value });
  } catch (err) {
    cardStyleApplyExisting.checked = !value; // 保存できなければ表示を戻す
    showToast(err.message, { type: "error" });
  }
});

function renderCardStyleSummary() {
  const style = currentPool && currentPool.oricardStyle;
  cardStyleApplyExisting.checked = applyStyleToExisting();
  if (!style) {
    cardStylePreview.style.backgroundImage = "";
    cardStyleState.textContent = "未設定";
    return;
  }
  // previewImageはこの機能を入れる前に保存されたスタイルには無いので、
  // その場合は背景イラストで代用する(次に保存し直せば正式なプレビューになる)。
  const src = style.previewImage || (style.bgIllust && style.bgIllust.data);
  cardStylePreview.style.backgroundImage = src ? `url("${src}")` : "";
  cardStyleState.textContent = "設定済み";
}

async function openCardStyleModal() {
  cardStyleStatus.textContent = "";
  cardStyleStatus.className = "status-message";
  cardStyleUnavailable.hidden = true;
  cardStyleFrame.hidden = false;
  cardStyleSaveBtn.disabled = false;
  cardStyleClearBtn.hidden = !(currentPool && currentPool.oricardStyle);

  let available = true;
  try {
    const res = await fetch("oricard/index.html", { method: "HEAD" });
    available = res.ok;
  } catch (err) {
    available = false;
  }
  if (!available) {
    cardStyleFrame.hidden = true;
    cardStyleUnavailable.hidden = false;
    cardStyleSaveBtn.disabled = true;
    cardStyleModal.hidden = false;
    document.body.style.overflow = "hidden";
    return;
  }

  const openToken = ++cardStyleOpenToken;
  cardStyleFrame.onload = () => {
    const win = cardStyleFrame.contentWindow;
    if (!win || openToken !== cardStyleOpenToken) return;
    const applyWhenReady = () => {
      if (openToken !== cardStyleOpenToken) return;
      if (!win.oricardReady) {
        setTimeout(applyWhenReady, 50);
        return;
      }
      if (typeof win.setStyleOnlyMode === "function") win.setStyleOnlyMode(true);
      if (currentPool && currentPool.oricardStyle && typeof win.applyOricardStyle === "function") {
        win.applyOricardStyle(currentPool.oricardStyle);
      }
      // ここまでを「まだ編集していない」基準として控える(Xで閉じるときの判定用)。
      if (typeof win.getOricardStyle === "function") {
        cardStyleBaseline = oricardStyleSignature(win.getOricardStyle());
      }
    };
    applyWhenReady();
  };
  cardStyleFrame.src = `oricard/index.html?_=${Date.now()}`;
  cardStyleModal.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeCardStyleModal() {
  cardStyleOpenToken++;
  cardStyleModal.hidden = true;
  cardStyleFrame.src = "about:blank";
  document.body.style.overflow = "";
  cardStyleBaseline = null;
}

// 開いた直後(保存済みスタイルを読み込み終えた時点)のスタイルを控えておき、
// Xで閉じるときはそこからの差分があるときだけ確認する。
let cardStyleBaseline = null;

function cardStyleHasEdits() {
  const win = cardStyleFrame.contentWindow;
  if (!win || typeof win.getOricardStyle !== "function") return false;
  if (cardStyleBaseline === null) return false; // まだ読み込み中
  return oricardStyleSignature(win.getOricardStyle()) !== cardStyleBaseline;
}

async function attemptCloseCardStyleModal() {
  if (cardStyleHasEdits()) {
    const ok = await showConfirm("編集内容が消えますが、閉じてよろしいですか？", {
      confirmText: "閉じる",
      cancelText: "キャンセル",
    });
    if (!ok) return;
  }
  closeCardStyleModal();
}

cardStyleSummary.addEventListener("click", openCardStyleModal);
document.getElementById("close-card-style-modal-btn").addEventListener("click", attemptCloseCardStyleModal);

cardStyleSaveBtn.addEventListener("click", async () => {
  // 進行中はボタンのラベルで示す(モーダル内に別途メッセージは出さない)。
  const label = cardStyleSaveBtn.textContent;
  cardStyleSaveBtn.textContent = "保存中...";
  cardStyleStatus.textContent = "";
  cardStyleStatus.className = "status-message";
  cardStyleSaveBtn.disabled = true;
  try {
    // このモーダルはスタイルを編集するためだけの画面なので、上書き確認は出さない
    // (「オリカを追加」画面からの保存と違い、上書きこそがこの画面の目的のため)。
    // 代わりに、既存のオリカも作り直すかどうかだけ聞く。
    const choice = await showChoice(
      "このスタイルを保存しますか？",
      [
        { label: "キャンセル", value: "cancel" },
        { label: "保存する", value: "save", variant: "primary" },
      ],
      { wide: true, warning: styleSaveWarning() }
    );
    if (choice === "cancel") return;
    // 先に保存する。closeCardStyleModal()はiframeをabout:blankにしてしまうので、
    // スタイルを読み終える前に閉じてはいけない。完了の知らせはトーストで出る。
    await saveOricardStyleToPool(cardStyleFrame, {
      confirmOverwrite: false,
      applyToAll: applyStyleToExisting(),
    });
    closeCardStyleModal();
  } catch (err) {
    cardStyleStatus.textContent = err.message;
    cardStyleStatus.className = "status-message error";
  } finally {
    cardStyleSaveBtn.disabled = false;
    cardStyleSaveBtn.textContent = label;
  }
});

cardStyleClearBtn.addEventListener("click", async () => {
  if (!(await showConfirm("このカードプールのカードスタイルを解除します。よろしいですか?"))) return;
  currentPool = await Api.updatePool(poolId, { oricardStyle: null });
  renderCardStyleSummary();
  closeCardStyleModal();
});

// ---- Bulk add: stage several images, no per-card metadata up front ----
//
// 各画像は選んだ時点では一切加工されない(そのまま一覧に追加される)。個別に
// トリミングしたい場合だけ、タイル右上のハサミアイコンから既存のcrop-popupを
// 開く。「完了」を押すと、画像だけを持つカード(名前はCARD-XXXの自動採番のみ、
// それ以外の情報は空)をまとめて登録する -- 個別の情報入力は登録後にカード
// 一覧から編集してもらう想定なので、この画面には情報入力欄を一切置いていない。

const bulkAddModal = document.getElementById("bulk-add-modal");
const bulkAddGrid = document.getElementById("bulk-add-grid");
const bulkAddStatus = document.getElementById("bulk-add-status");
const bulkAddFileInput = document.getElementById("bulk-add-file-input");
const bulkAddDoneBtn = document.getElementById("bulk-add-done-btn");

let bulkAddItems = []; // [{ blob, url }] urlはblobを表示するためのobject URL

function setBulkItemBlob(item, blob) {
  if (item.url) URL.revokeObjectURL(item.url);
  item.blob = blob;
  item.url = blob ? URL.createObjectURL(blob) : null;
}

function openBulkAddModal() {
  bulkAddStatus.textContent = "";
  bulkAddStatus.className = "status-message";
  renderBulkAddGrid();
  bulkAddModal.hidden = false;
}

function closeBulkAddModal() {
  if (bulkAddDoneBtn.disabled) return; // 登録中は閉じない
  bulkAddModal.hidden = true;
  for (const item of bulkAddItems) setBulkItemBlob(item, null);
  bulkAddItems = [];
}

function renderBulkAddGrid() {
  bulkAddGrid.innerHTML = "";
  for (const item of bulkAddItems) {
    const tile = document.createElement("div");
    tile.className = "bulk-add-tile";

    const img = document.createElement("img");
    img.src = item.url;
    img.draggable = false;
    tile.appendChild(img);

    const cropBtn = document.createElement("button");
    cropBtn.type = "button";
    cropBtn.className = "grid-zoom-btn bulk-add-crop-btn";
    cropBtn.title = "トリミング";
    cropBtn.textContent = "✂";
    cropBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCropPopup(item.blob, (blob) => {
        setBulkItemBlob(item, blob);
        renderBulkAddGrid();
      });
    });
    tile.appendChild(cropBtn);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "bulk-add-remove-btn";
    removeBtn.title = "この画像を取り消す";
    removeBtn.textContent = "✕";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setBulkItemBlob(item, null);
      bulkAddItems = bulkAddItems.filter((other) => other !== item);
      renderBulkAddGrid();
    });
    tile.appendChild(removeBtn);

    bulkAddGrid.appendChild(tile);
  }
}

document.getElementById("bulk-add-plus-btn").addEventListener("click", () => bulkAddFileInput.click());

bulkAddFileInput.addEventListener("change", () => {
  for (const file of bulkAddFileInput.files) {
    const item = {};
    setBulkItemBlob(item, file);
    bulkAddItems.push(item);
  }
  bulkAddFileInput.value = "";
  renderBulkAddGrid();
});

bulkAddDoneBtn.addEventListener("click", async () => {
  if (bulkAddItems.length === 0) {
    closeBulkAddModal();
    return;
  }
  bulkAddDoneBtn.disabled = true;
  bulkAddStatus.className = "status-message";
  const items = bulkAddItems;
  const firstNumber = computeNextCardNumber(latestCards);
  let done = 0;
  let error = null;
  try {
    for (const item of items) {
      bulkAddStatus.textContent = `登録中... (${done}/${items.length})`;
      await Api.addCard({
        name: formatCardName(firstNumber + done),
        poolId,
        imageBlob: item.blob,
        unedited: true,
      });
      done++;
    }
  } catch (err) {
    error = err;
  }
  bulkAddDoneBtn.disabled = false;

  if (error) {
    // 登録できた分は一覧から外し、もう一度「完了」を押しても二重に登録されないようにする。
    for (const item of items.slice(0, done)) setBulkItemBlob(item, null);
    bulkAddItems = items.slice(done);
    renderBulkAddGrid();
    bulkAddStatus.textContent =
      (done > 0 ? `${done}枚は登録しましたが、残りの${bulkAddItems.length}枚で止まりました: ` : "") + error.message;
    bulkAddStatus.className = "status-message error";
  } else {
    closeBulkAddModal();
  }
  if (done > 0) await reloadCards();
});

document.getElementById("close-bulk-add-modal-btn").addEventListener("click", closeBulkAddModal);
bindModalDismissal(bulkAddModal, { onCancel: closeBulkAddModal });

modalSaveBtn.addEventListener("click", async () => {
  if (!editingCard && !croppedBlob) {
    setModalStatus("画像を選択してください", "error");
    return;
  }
  setModalStatus("保存中...", "");
  modalSaveBtn.disabled = true; // 連打・Enterの押しっぱなしで二重に登録しない
  try {
    if (editingCard) {
      if (croppedBlob) await Api.replaceCardImage(editingCard.id, croppedBlob);
      await Api.updateCard(editingCard.id, readModalFields());
      closeAddCardModal();
      await reloadCards();
    } else {
      const card = await Api.addCard({ ...readModalFields(), poolId, imageBlob: croppedBlob });
      await reloadCards();
      croppedBlob = null;
      fillModalFields();
      refreshImageArea();
      setModalStatus(`「${displayName(card)}」を登録しました。続けて追加できます。`, "success");
    }
  } catch (err) {
    setModalStatus(err.message, "error");
  } finally {
    modalSaveBtn.disabled = false;
  }
});

async function init() {
  updateViewToggleUI();

  if (!poolId) {
    nameInput.disabled = true;
    cardListEl.innerHTML = '<div class="empty-state">カードプールが指定されていません</div>';
    return;
  }
  const pools = await Api.getPools();
  const pool = pools.find((p) => p.id === poolId);
  if (!pool) {
    nameInput.disabled = true;
    cardListEl.innerHTML = '<div class="empty-state">カードプールが見つかりません</div>';
    return;
  }
  currentPool = pool;
  nameInput.value = pool.name;
  renderCardStyleSummary();
  await reloadCards();
}

init();
