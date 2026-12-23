const tabs = document.getElementById("tabs");
const panels = {
  decks: document.getElementById("panel-decks"),
  pools: document.getElementById("panel-pools"),
};

const ACTIVE_TAB_KEY = "deck-viewer-active-tab";

function setActiveTab(tab) {
  if (!panels[tab]) tab = "decks";
  localStorage.setItem(ACTIVE_TAB_KEY, tab);
  for (const btn of tabs.querySelectorAll(".tab-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  }
  for (const [name, panel] of Object.entries(panels)) panel.hidden = name !== tab;
}

tabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".tab-btn");
  if (btn) setActiveTab(btn.dataset.tab);
});

// ---- 小さい部品 ----

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onClick, title) {
  const btn = el("button", className, text);
  btn.type = "button";
  if (title) btn.title = title;
  btn.addEventListener("click", onClick);
  return btn;
}

function link(className, text, href, title) {
  const a = el("a", className, text);
  a.href = href;
  if (title) a.title = title;
  return a;
}

function emptyState(html) {
  const div = el("div", "empty-state");
  div.innerHTML = html; // 固定文だけを渡すこと(ユーザーの入力は入れない)
  return div;
}

function dragHandle() {
  const span = el("span", "drag-handle");
  span.innerHTML =
    '<svg viewBox="0 0 16 16" fill="none"><path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  return span;
}

// 名前 + 補足1行。一覧の行・インポート/エクスポートの行で共通。
function createInfo(name, note, className = "deck-info") {
  const info = el("div", className);
  info.appendChild(el("strong", "", name));
  info.appendChild(el("small", "", note));
  return info;
}

function createMenu(actionDefs) {
  const menu = el("details", "deck-menu");
  menu.appendChild(el("summary", "icon-btn", "⋮"));
  const menuBody = el("div", "deck-menu-body");
  for (const { label, danger, onClick } of actionDefs) {
    menuBody.appendChild(
      button(danger ? "danger" : "", label, async (e) => {
        e.stopPropagation();
        menu.open = false;
        await onClick();
      })
    );
  }
  menu.appendChild(menuBody);
  return menu;
}

// サムネイル画像。未設定なら🂠を出す(グリッドの.card-frame・一覧の.card-row-thumb共通)。
function createThumb(className, thumbnailUrl, name) {
  const thumb = el("div", className);
  if (thumbnailUrl) {
    const img = document.createElement("img");
    img.src = thumbnailUrl;
    img.alt = name;
    img.draggable = false;
    thumb.appendChild(img);
  } else {
    thumb.classList.add("missing");
    thumb.textContent = "🂠";
  }
  return thumb;
}

// その場で名前を書き換える入力欄。hostの中身を入力欄に差し替える。
//   withButtons: true なら「保存」「キャンセル」も並べる(一覧の行用)。
//                false なら入力欄だけで、外をクリックしても確定する(グリッドの見出し用)。
// onDone(name | null) は1回だけ呼ばれる。取り消し・空欄・変更なしのときはnull。
function startRename(host, currentName, { withButtons, onDone }) {
  host.innerHTML = "";
  const input = el("input", withButtons ? "rename-input" : "grid-rename-input");
  input.type = "text";
  input.value = currentName;

  let done = false; // Enter連打や、確定後のblurで二重に保存しない
  const finish = (commit) => {
    if (done) return;
    const name = input.value.trim();
    if (commit && !name && withButtons) return; // 空欄のまま「保存」では閉じない
    done = true;
    onDone(commit && name && name !== currentName ? name : null);
  };

  input.addEventListener("keydown", (e) => {
    if (isImeKeydown(e)) return;
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  host.appendChild(input);
  if (withButtons) {
    host.appendChild(button("btn primary", "保存", () => finish(true)));
    host.appendChild(button("btn", "キャンセル", () => finish(false)));
  } else {
    input.addEventListener("blur", () => finish(true));
  }
  input.focus();
  input.select();
}

// ---- デッキ一覧 / カードプール一覧 ----
//
// 2つの一覧は、表示の切り替え(一覧/グリッド)・お気に入り・並び替え・リネーム・削除の
// 動きが全く同じなので、違う部分だけを設定として受け取る1つの部品にしてある。
//
//   ids:        各要素のid(list / viewToggle / favoritesBtn / createBtn)
//   keys:       localStorageのキー(view / favoritesOnly)
//   api:        { getAll, create, update, remove, reorder }
//   countText:  (item) => 補足の1行
//   openUrl:    (item) => グリッドの画像(とopenOnRowClickなら行)を押したときの行き先
//   rowActions / tileActions: (item, actions) => 並べるボタンの配列
//   deleteMessage: (item) => 削除の確認文(Promiseでもよい)
function createItemList({
  ids,
  keys,
  api,
  countText,
  openUrl,
  openOnRowClick,
  rowActions,
  tileActions,
  deleteMessage,
  emptyHtml,
  emptyFavoritesHtml,
}) {
  const listEl = document.getElementById(ids.list);
  const viewToggle = document.getElementById(ids.viewToggle);
  const favoritesBtn = document.getElementById(ids.favoritesBtn);
  let items = [];
  let viewMode = localStorage.getItem(keys.view) === "list" ? "list" : "grid";
  let favoritesOnly = localStorage.getItem(keys.favoritesOnly) === "true";

  async function refresh() {
    items = await api.getAll();
    render();
  }

  function render() {
    for (const btn of viewToggle.querySelectorAll(".view-toggle-btn")) {
      btn.classList.toggle("active", btn.dataset.view === viewMode);
    }
    favoritesBtn.classList.toggle("active", favoritesOnly);
    favoritesBtn.setAttribute("aria-pressed", String(favoritesOnly));

    const visible = favoritesOnly ? items.filter((item) => item.favorite) : items;
    listEl.innerHTML = "";
    if (visible.length === 0) {
      listEl.className = "";
      listEl.appendChild(emptyState(favoritesOnly ? emptyFavoritesHtml : emptyHtml));
      return;
    }
    listEl.className = viewMode === "grid" ? "grid" : "deck-list";
    for (const item of visible) listEl.appendChild(viewMode === "grid" ? createTile(item) : createRow(item));
  }

  function setFavoritesOnly(value) {
    favoritesOnly = value;
    localStorage.setItem(keys.favoritesOnly, String(value));
  }

  // 保存に失敗しても、入力欄を出したままにせず一覧は必ず描き直す。
  async function changeAndRefresh(change) {
    try {
      await change();
    } finally {
      await refresh();
    }
  }

  function actionsFor(item) {
    return {
      rename: () => beginRename(item),
      copy: () => changeAndRefresh(() => api.copy(item)),
      remove: async () => {
        if (!(await showConfirm(await deleteMessage(item)))) return;
        await changeAndRefresh(() => api.remove(item.id));
      },
    };
  }

  function beginRename(item) {
    const node = listEl.querySelector(`[data-id="${item.id}"]`);
    if (!node) return;
    const isGrid = node.classList.contains("card-item");
    startRename(isGrid ? node.querySelector(".card-caption") : node, item.name, {
      withButtons: !isGrid,
      onDone: (name) => (name ? changeAndRefresh(() => api.update(item.id, { name })) : render()),
    });
  }

  function createFavoriteBtn(item, className) {
    const btn = button(
      `icon-btn favorite${className}`,
      item.favorite ? "★" : "☆",
      async (e) => {
        e.stopPropagation();
        await changeAndRefresh(() => api.update(item.id, { favorite: !item.favorite }));
      },
      item.favorite ? "お気に入りから外す" : "お気に入りに追加"
    );
    btn.classList.toggle("active", Boolean(item.favorite));
    return btn;
  }

  function createRow(item) {
    const row = el("div", "deck-row");
    row.dataset.id = item.id;

    const info = createInfo(item.name, countText(item));
    if (openOnRowClick) {
      info.classList.add("clickable");
      info.addEventListener("click", () => (location.href = openUrl(item)));
    }
    const main = el("div", "deck-row-main");
    main.append(dragHandle(), createThumb("card-row-thumb", item.thumbnailUrl, item.name), info);

    const actions = el("div", "nav-links");
    actions.append(createFavoriteBtn(item, ""), ...rowActions(item, actionsFor(item)));

    row.append(main, actions);
    return row;
  }

  function createTile(item) {
    const tile = el("div", "card-item");
    tile.dataset.id = item.id;

    const frame = createThumb("card-frame editable-frame", item.thumbnailUrl, item.name);
    frame.addEventListener("click", () => (location.href = openUrl(item)));
    frame.appendChild(createFavoriteBtn(item, " card-frame-favorite-btn"));

    const actions = el("div", "grid-tile-actions");
    actions.append(...tileActions(item, actionsFor(item)));

    tile.append(
      frame,
      el("div", "card-caption", item.name),
      el("div", "card-caption cost", countText(item)),
      actions
    );
    return tile;
  }

  viewToggle.addEventListener("click", (e) => {
    const btn = e.target.closest(".view-toggle-btn");
    if (!btn) return;
    viewMode = btn.dataset.view;
    localStorage.setItem(keys.view, viewMode);
    render();
  });

  favoritesBtn.addEventListener("click", () => {
    setFavoritesOnly(!favoritesOnly);
    render();
  });

  // 作った直後にそのまま名前を入力できるようにする。「お気に入りのみ表示」のままだと
  // 新しいもの(★なし)が一覧に出てこないので、絞り込みは解除する。
  document.getElementById(ids.createBtn).addEventListener("click", async () => {
    const created = await api.create();
    setFavoritesOnly(false);
    await refresh();
    beginRename(created);
  });

  // お気に入りで絞り込んでいるときは、見えているものの中だけで並び替わる
  // (隠れているものの位置は変わらない。サーバー側のmergeOrder()参照)。
  const onReorder = (order) => changeAndRefresh(() => api.reorder(order));
  makeSortable(listEl, { itemSelector: ".deck-row", onReorder });
  makeSortable(listEl, { itemSelector: ".card-item", handleSelector: ".card-frame", axis: "grid", onReorder });

  return { refresh };
}

const deckEditUrl = (deck) => `builder.html?id=${encodeURIComponent(deck.id)}`;
const deckViewUrl = (deck) => `deck-view.html?id=${encodeURIComponent(deck.id)}`;

const deckList = createItemList({
  ids: {
    list: "deck-list",
    viewToggle: "deck-view-toggle",
    favoritesBtn: "deck-favorites-only-btn",
    createBtn: "create-deck-row",
  },
  keys: { view: "deck-viewer-home-deck-view", favoritesOnly: "deck-viewer-deck-favorites-only" },
  api: {
    getAll: Api.getDecks,
    create: () => Api.saveDeck({ name: "新しいデッキ", cards: [], poolIds: [] }),
    update: Api.updateDeck,
    remove: Api.deleteDeck,
    reorder: Api.reorderDecks,
    copy: async (deck) => {
      const full = await Api.getDeck(deck.id);
      if (!full) throw new ApiError("デッキが見つかりません", 404);
      const { cards, poolIds, thumbnailCardId } = full;
      await Api.saveDeck({ name: `${deck.name} のコピー`, cards, poolIds, thumbnailCardId });
    },
  },
  countText: (deck) => `合計 ${deck.totalCount}枚`,
  openUrl: deckEditUrl,
  openOnRowClick: false, // 行には「編集」ボタンがある
  rowActions: (deck, { rename, copy, remove }) => [
    link("btn", "画像出力", deckViewUrl(deck)),
    link("btn", "編集", deckEditUrl(deck)),
    createMenu([
      { label: "リネーム", onClick: rename },
      { label: "複製", onClick: copy },
      { label: "削除", danger: true, onClick: remove },
    ]),
  ],
  tileActions: (deck, { rename, copy, remove }) => [
    link("icon-btn", "⬇", deckViewUrl(deck), "画像出力"),
    button("icon-btn", "✎", rename, "リネーム"),
    button("icon-btn", "⧉", copy, "複製"),
    button("icon-btn danger", "🗑", remove, "削除"),
  ],
  deleteMessage: (deck) => `「${deck.name}」を削除します。よろしいですか?`,
  emptyHtml:
    "まだデッキがありません。上の「＋ デッキを作る」から作成するか、<br>「デッキをインポート」からインポートしてください。",
  emptyFavoritesHtml: "お気に入りのデッキがありません。",
});

// Deleting a pool cascades to delete its cards too, so any deck that has one
// of those cards in its own card list (not just decks referencing the pool)
// would end up with dangling card references. Look that up so the delete
// confirmation can warn about which decks are affected before it happens.
async function findDecksUsingPool(poolId) {
  // GET /api/decks only returns list-view summaries (no `cards` array), so
  // each deck's full record has to be fetched individually to check its
  // actual card references.
  const [poolCards, deckSummaries] = await Promise.all([Api.getCards(poolId), Api.getDecks()]);
  const poolCardIds = new Set(poolCards.map((c) => c.id));
  const fullDecks = await Promise.all(deckSummaries.map((d) => Api.getDeck(d.id)));
  return fullDecks
    .filter((deck) => deck && deck.cards.some((entry) => poolCardIds.has(entry.cardId)))
    .map((deck) => deck.name);
}

async function buildPoolDeleteWarning(pool) {
  const lines = [
    pool.cardCount > 0
      ? `「${pool.name}」を削除します。プール内の${pool.cardCount}枚のカードも一緒に削除されます。`
      : `「${pool.name}」を削除します。`,
  ];
  const affectedDeckNames = await findDecksUsingPool(pool.id);
  if (affectedDeckNames.length > 0) {
    lines.push(
      "",
      "このカードプールを削除すると、以下のデッキからカードの情報が失われます。よろしいですか?"
    );
    for (const name of affectedDeckNames) lines.push(`・${name}`);
  } else {
    lines.push("よろしいですか?");
  }
  return lines.join("\n");
}

const poolActionButtons = (pool, { rename, remove }) => [
  button("icon-btn", "✎", rename, "リネーム"),
  button("icon-btn danger", "🗑", remove, "削除"),
];

const poolList = createItemList({
  ids: {
    list: "pool-list",
    viewToggle: "pool-view-toggle",
    favoritesBtn: "pool-favorites-only-btn",
    createBtn: "create-pool-row",
  },
  keys: { view: "deck-viewer-home-pool-view", favoritesOnly: "deck-viewer-pool-favorites-only" },
  api: {
    getAll: Api.getPools,
    create: () => Api.createPool("新しいカードプール"),
    update: Api.updatePool,
    remove: Api.deletePool,
    reorder: Api.reorderPools,
  },
  countText: (pool) => `${pool.cardCount}枚のカード`,
  openUrl: (pool) => `pool-detail.html?id=${encodeURIComponent(pool.id)}`,
  openOnRowClick: true,
  rowActions: poolActionButtons,
  tileActions: poolActionButtons,
  deleteMessage: buildPoolDeleteWarning,
  emptyHtml:
    "まだカードプールがありません。上の「＋ カードプールを作る」から作成するか、<br>「カードプールをインポート」からインポートしてください。",
  emptyFavoritesHtml: "お気に入りのカードプールがありません。",
});

// ---- Import a pre-made card pool from GitHub (pool-exports/*.dvpool) ----

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

// manifest.releaseは"2026-07-31"のようなISO日付文字列。
function formatReleaseDate(release) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(release || "");
  if (!m) return "";
  const [, y, mo, d] = m;
  return `${y}年${Number(mo)}月${Number(d)}日`;
}

const importPoolBtn = document.getElementById("import-pool-btn");
const importModal = document.getElementById("import-pool-modal");
const importListEl = document.getElementById("import-pool-list");
const importPoolSearchInput = document.getElementById("import-pool-search-input");
const importPoolYearMenu = document.getElementById("import-pool-year-menu");
const importPoolYearBtnLabel = document.getElementById("import-pool-year-btn-label");
const importPoolYearBody = document.getElementById("import-pool-year-body");

let latestGithubPools = [];
let selectedImportYear = "";
const IMPORT_LIST_VISIBLE_ROWS = 6.5;
let importListRowHeightLocked = false;

function closeImportModal() {
  importModal.hidden = true;
}

function updateImportYearMenu() {
  const years = [...new Set(latestGithubPools.map((p) => (p.release || "").slice(0, 4)).filter(Boolean))].sort(
    (a, b) => b.localeCompare(a)
  );
  if (!years.includes(selectedImportYear)) selectedImportYear = "";

  importPoolYearBody.innerHTML = "";
  for (const year of ["", ...years]) {
    importPoolYearBody.appendChild(
      button(year === selectedImportYear ? "active" : "", year ? `${year}年` : "すべての年", () => {
        selectedImportYear = year;
        importPoolYearMenu.open = false;
        updateImportYearMenu();
        renderImportList();
      })
    );
  }

  importPoolYearBtnLabel.textContent = selectedImportYear ? `${selectedImportYear}年` : "年";
  importPoolYearMenu.classList.toggle("has-selection", Boolean(selectedImportYear));
}

document.addEventListener("click", (e) => {
  if (importPoolYearMenu.open && !e.target.closest("#import-pool-year-menu")) {
    importPoolYearMenu.open = false;
  }
});

async function openImportModal() {
  importModal.hidden = false;
  importPoolSearchInput.value = "";
  selectedImportYear = "";
  importListRowHeightLocked = false;
  importListEl.style.height = "auto";
  importListEl.innerHTML = "読み込み中...";

  try {
    latestGithubPools = await Api.getGithubPools();
  } catch (err) {
    latestGithubPools = [];
    importListEl.innerHTML = "";
    importListEl.appendChild(el("div", "empty-state", err.message));
    return;
  }
  // リリース日が新しい順(同じ場合の順序は問わない)。releaseが無いものは末尾に回す。
  latestGithubPools.sort((a, b) => (b.release || "").localeCompare(a.release || ""));
  updateImportYearMenu();
  renderImportList();
}

// インポート/エクスポート画面の1行(名前 + 補足 + 右端のボタン)。
function createModalRow(name, note, actionBtn) {
  const row = el("div", "deck-row");
  const main = el("div", "deck-row-main");
  main.appendChild(createInfo(name, note));
  row.append(main, actionBtn);
  return row;
}

function renderImportList() {
  if (latestGithubPools.length === 0) {
    importListEl.innerHTML = '<div class="empty-state">インポートできるカードプールがありません。</div>';
    return;
  }
  const query = importPoolSearchInput.value.trim().toLowerCase();
  const githubPools = latestGithubPools.filter((item) => {
    if (query && !item.poolName.toLowerCase().includes(query)) return false;
    if (selectedImportYear && (item.release || "").slice(0, 4) !== selectedImportYear) return false;
    return true;
  });
  if (githubPools.length === 0) {
    importListEl.innerHTML = '<div class="empty-state">該当するカードプールが見つかりません。</div>';
    return;
  }

  importListEl.innerHTML = "";
  for (const item of githubPools) {
    const note = [formatReleaseDate(item.release), formatFileSize(item.size)].filter(Boolean).join(" ・ ");
    const importBtn = button("btn primary", "インポート", async () => {
      importBtn.disabled = true;
      importBtn.textContent = "ダウンロード中...";
      try {
        await Api.importGithubPool(item.name);
        closeImportModal();
        await poolList.refresh();
      } catch (err) {
        showToast(err.message, { type: "error", duration: 6000 });
        importBtn.disabled = false;
        importBtn.textContent = "インポート";
      }
    });
    importListEl.appendChild(createModalRow(item.poolName, note, importBtn));
  }

  lockImportListHeight();
}

// 表示件数に関わらず常に同じ縦幅(IMPORT_LIST_VISIBLE_ROWS行分)になるよう、実測した
// 1行分の高さ(+行間)を元に固定する。行の見た目自体は内容によらず一定なので、最初にリストへ実際の
// 行が描画されたときに一度だけ測れば十分(検索や年の絞り込みで件数が変わっても
// 測り直す必要はない)。
function lockImportListHeight() {
  if (importListRowHeightLocked) return;
  const firstRow = importListEl.querySelector(".deck-row");
  if (!firstRow) return;
  importListRowHeightLocked = true;
  const rowHeight = firstRow.getBoundingClientRect().height;
  const gap = parseFloat(getComputedStyle(importListEl).rowGap || "0") || 0;
  const height = rowHeight * IMPORT_LIST_VISIBLE_ROWS + gap * (IMPORT_LIST_VISIBLE_ROWS - 1);
  importListEl.style.height = `${height}px`;
}

// IME変換中(例:「ア」を打とうとしている途中の「あ」)にも"input"イベントは
// 発火するため、変換確定前に検索が走って毎打鍵ちらつくのを避ける。変換中かどうかは
// isComposingで判定し、変換確定時(compositionend)に改めて検索をかける。
importPoolSearchInput.addEventListener("input", (e) => {
  if (e.isComposing) return;
  renderImportList();
});
importPoolSearchInput.addEventListener("compositionend", renderImportList);

importPoolBtn.addEventListener("click", openImportModal);
document.getElementById("close-import-modal-btn").addEventListener("click", closeImportModal);

// ---- Import a .dvpool file from the user's own device ----

const importPoolLocalRow = document.getElementById("import-pool-local-row");
const importPoolFileInput = document.getElementById("import-pool-file-input");

importPoolLocalRow.addEventListener("click", () => importPoolFileInput.click());

importPoolFileInput.addEventListener("change", async () => {
  const file = importPoolFileInput.files[0];
  importPoolFileInput.value = "";
  if (!file) return;
  await Api.importPoolZip(file);
  closeImportModal();
  await poolList.refresh();
});

// ---- Export a card pool as a downloadable .dvpool file ----

const exportPoolBtn = document.getElementById("export-pool-btn");
const exportModal = document.getElementById("export-pool-modal");
const exportListEl = document.getElementById("export-pool-list");

function closeExportModal() {
  exportModal.hidden = true;
}

async function openExportModal() {
  exportModal.hidden = false;
  exportListEl.innerHTML = "読み込み中...";

  let pools;
  try {
    pools = await Api.getPools();
  } catch (err) {
    exportListEl.innerHTML = "";
    exportListEl.appendChild(el("div", "empty-state", err.message));
    return;
  }

  exportListEl.innerHTML = "";
  if (pools.length === 0) {
    exportListEl.appendChild(emptyState("カードプールがありません。"));
    return;
  }
  for (const pool of pools) {
    // The endpoint responds with Content-Disposition: attachment, so following
    // this link downloads the file without leaving the page.
    const exportLink = link("btn primary", "エクスポート", Api.exportPoolZipUrl(pool.id));
    exportLink.download = ""; // ファイル名はサーバーが付ける
    exportListEl.appendChild(createModalRow(pool.name, `${pool.cardCount}枚`, exportLink));
  }
}

exportPoolBtn.addEventListener("click", openExportModal);
document.getElementById("close-export-modal-btn").addEventListener("click", closeExportModal);
bindModalDismissal(exportModal, { onCancel: closeExportModal });
bindModalDismissal(importModal, { onCancel: closeImportModal });

// ---- Import a .dvdeck file from the user's own device ----

const importDeckBtn = document.getElementById("import-deck-btn");
const importDeckFileInput = document.getElementById("import-deck-file-input");

importDeckBtn.addEventListener("click", () => importDeckFileInput.click());

importDeckFileInput.addEventListener("change", async () => {
  const file = importDeckFileInput.files[0];
  importDeckFileInput.value = "";
  if (!file) return;
  await Api.importDeckZip(file);
  // 中のカードは専用の新しいカードプールとして取り込まれるので、両方の一覧を更新する。
  await Promise.all([deckList.refresh(), poolList.refresh()]);
});

// デッキ編集と画像出力の間で受け渡し中だった未保存の内容は、ホームまで戻った時点で
// 破棄されたものとして消す(残すと、次に同じデッキを開いたとき古い内容が出てくる)。
function clearExportDrafts() {
  for (const key of Object.keys(sessionStorage)) {
    if (key.startsWith(EXPORT_DRAFT_PREFIX)) sessionStorage.removeItem(key);
  }
}

setActiveTab(localStorage.getItem(ACTIVE_TAB_KEY));
clearExportDrafts();
deckList.refresh();
poolList.refresh();

// ブラウザの「戻る」で、前に開いたままの状態から復元された場合は、一覧が古いので取り直す。
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  clearExportDrafts();
  deckList.refresh();
  poolList.refresh();
});

// ホーム画面右下のクレジット表記のバージョンは、package.jsonの内部バージョンと
// ズレないようサーバーから取得して埋め込む(index.html側に手書きしない)。
Api.getVersion()
  .then(({ version }) => {
    document.getElementById("app-credit-version").textContent = `ver ${version}`;
    checkForUpdate(version);
  })
  .catch(() => {});

// 「新しいバージョンがあります」の簡易案内(自動ダウンロード/自動差し替えは
// しない、GitHubのReleaseページへのリンクを出すだけ)。x.y.zの数値比較のみで
// 十分なので、フルのsemver対応(プレリリース等)はしていない。
function parseVersionParts(v) {
  return (v || "")
    .replace(/^v/, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(candidate, current) {
  const a = parseVersionParts(candidate);
  const b = parseVersionParts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

function checkForUpdate(currentVersion) {
  Api.getLatestRelease()
    .then(({ tagName, url }) => {
      if (!tagName || !url || !isNewerVersion(tagName, currentVersion)) return;
      document.getElementById("update-banner-version").textContent = tagName;
      const banner = document.getElementById("update-banner");
      banner.href = url;
      banner.hidden = false;
    })
    .catch(() => {}); // オフライン/GitHub側の問題は無視してよい(単なる案内機能のため)
}
