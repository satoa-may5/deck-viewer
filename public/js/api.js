// サーバーAPIの呼び出しで起きた失敗。messageはそのまま画面に出せる日本語にする。
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status; // サーバーに繋がらなかった場合は0
  }
}

// どこからも受け止められなかった失敗(保存・削除・並び替えなど)を黙って捨てない。
// 画面が何も反応しないと「成功した」と誤解されるため、必ず通知を出す。
// ただし、別のページへ移る途中で打ち切られた通信は失敗ではないので出さない。
let leavingPage = false;
window.addEventListener("pagehide", () => (leavingPage = true));
window.addEventListener("pageshow", () => (leavingPage = false));
window.addEventListener("unhandledrejection", (e) => {
  if (!(e.reason instanceof ApiError)) return;
  e.preventDefault();
  if (!leavingPage) showToast(e.reason.message, { type: "error", duration: 6000 });
});

// 全てのAPI呼び出しの共通処理。成功ならJSONを返し、失敗(通信できない・エラー応答)は
// 必ずApiErrorを投げる。サーバーが返したerrorメッセージを優先し、無ければfallbackを使う。
async function apiRequest(url, { method = "GET", json, form, fallback = "通信に失敗しました" } = {}) {
  const options = { method };
  if (json !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(json);
  } else if (form) {
    options.body = form;
  }

  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    throw new ApiError("サーバーに接続できません。アプリが起動しているか確認してください。", 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError((data && data.error) || fallback, res.status);
  return data;
}

function fileForm(file) {
  const form = new FormData();
  form.append("file", file);
  return form;
}

const Api = {
  getVersion() {
    return apiRequest("/api/version");
  },

  getLatestRelease() {
    return apiRequest("/api/latest-release", { fallback: "最新バージョンの確認に失敗しました" });
  },

  // ---- カード ----

  getCards(poolId) {
    const qs = poolId ? `?poolId=${encodeURIComponent(poolId)}` : "";
    return apiRequest(`/api/cards${qs}`, { fallback: "カードの読み込みに失敗しました" });
  },

  // fieldsはカードの項目(server.jsのカードレコードと同じキー)。空の項目は送らない。
  addCard({ poolId, imageBlob, attribute, ...fields }) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      if (value === null || value === undefined || value === "" || value === false) continue;
      form.append(key, String(value));
    }
    if (attribute && attribute.length > 0) form.append("attribute", JSON.stringify(attribute));
    form.append("poolId", poolId);
    form.append("image", imageBlob, "card");
    return apiRequest("/api/cards", { method: "POST", form, fallback: "登録に失敗しました" });
  },

  replaceCardImage(id, imageBlob) {
    const form = new FormData();
    form.append("image", imageBlob, "card");
    return apiRequest(`/api/cards/${encodeURIComponent(id)}/image`, {
      method: "POST",
      form,
      fallback: "画像の更新に失敗しました",
    });
  },

  // オリカメーカーで作ったカードの「作成時の設定」。カードプールのスタイルを
  // 変えたときに、この設定を読み直して描き直すのに使う。
  saveOricardState(id, state) {
    return apiRequest(`/api/cards/${encodeURIComponent(id)}/oricard-state`, {
      method: "PUT",
      json: state,
      fallback: "作成時の設定の保存に失敗しました",
    });
  },

  // 設定が保存されていないカード(この機能より前に作られたもの)ではnullを返す。
  getOricardState(id) {
    return nullIfNotFound(apiRequest(`/api/cards/${encodeURIComponent(id)}/oricard-state`));
  },

  updateCard(id, patch) {
    return apiRequest(`/api/cards/${encodeURIComponent(id)}`, {
      method: "PATCH",
      json: patch,
      fallback: "カードの更新に失敗しました",
    });
  },

  // 既に消えているもの(別のタブで消した等)の削除は、目的を達しているので成功扱い。
  deleteCard(id) {
    return nullIfNotFound(
      apiRequest(`/api/cards/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: "カードの削除に失敗しました",
      })
    );
  },

  reorderCards(order) {
    return apiRequest("/api/cards/reorder", { method: "POST", json: { order }, fallback: "並び替えに失敗しました" });
  },

  // ---- カードプール ----

  getPools() {
    return apiRequest("/api/pools", { fallback: "カードプールの読み込みに失敗しました" });
  },

  createPool(name) {
    return apiRequest("/api/pools", {
      method: "POST",
      json: { name },
      fallback: "カードプールの作成に失敗しました",
    });
  },

  updatePool(id, patch) {
    return apiRequest(`/api/pools/${encodeURIComponent(id)}`, {
      method: "PATCH",
      json: patch,
      fallback: "カードプールの更新に失敗しました",
    });
  },

  renamePool(id, name) {
    return Api.updatePool(id, { name });
  },

  deletePool(id) {
    return nullIfNotFound(
      apiRequest(`/api/pools/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: "カードプールの削除に失敗しました",
      })
    );
  },

  reorderPools(order) {
    return apiRequest("/api/pools/reorder", { method: "POST", json: { order }, fallback: "並び替えに失敗しました" });
  },

  getGithubPools() {
    return apiRequest("/api/github-pools", { fallback: "GitHubからの取得に失敗しました" });
  },

  importGithubPool(fileName) {
    return apiRequest("/api/github-pools/import", {
      method: "POST",
      json: { fileName },
      fallback: "インポートに失敗しました",
    });
  },

  exportPoolZipUrl(poolId) {
    return `/api/pools/${encodeURIComponent(poolId)}/export-zip`;
  },

  importPoolZip(file) {
    return apiRequest("/api/pools/import-zip", {
      method: "POST",
      form: fileForm(file),
      fallback: "インポートに失敗しました",
    });
  },

  // ---- デッキ ----

  getDecks() {
    return apiRequest("/api/decks", { fallback: "デッキの読み込みに失敗しました" });
  },

  // 存在しないデッキではnullを返す。
  getDeck(id) {
    return nullIfNotFound(
      apiRequest(`/api/decks/${encodeURIComponent(id)}`, { fallback: "デッキの読み込みに失敗しました" })
    );
  },

  saveDeck(deck) {
    return apiRequest("/api/decks", { method: "POST", json: deck, fallback: "保存に失敗しました" });
  },

  updateDeck(id, patch) {
    return apiRequest(`/api/decks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      json: patch,
      fallback: "デッキの更新に失敗しました",
    });
  },

  deleteDeck(id) {
    return nullIfNotFound(
      apiRequest(`/api/decks/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: "デッキの削除に失敗しました",
      })
    );
  },

  reorderDecks(order) {
    return apiRequest("/api/decks/reorder", { method: "POST", json: { order }, fallback: "並び替えに失敗しました" });
  },

  exportDeckZipUrl(deckId) {
    return `/api/decks/${encodeURIComponent(deckId)}/export-zip`;
  },

  importDeckZip(file) {
    return apiRequest("/api/decks/import-zip", {
      method: "POST",
      form: fileForm(file),
      fallback: "インポートに失敗しました",
    });
  },

  // 画像を差し替えてもファイル名は変わらないので、そのままだとブラウザが
  // キャッシュした古い画像を表示し続ける。差し替え時刻をクエリに付けて、
  // 変わったときだけキャッシュが外れるようにする(server.js側と同じ規則)。
  cardImageUrl(card) {
    const base = `/images/${card.id}.${card.imageExt}`;
    return card.imageUpdatedAt ? `${base}?v=${card.imageUpdatedAt}` : base;
  },
};

// 「無い」ことが正常にありうる呼び出しで、404だけをnullとして扱う。
// (通信エラーまでnullにすると「存在しない」と区別できなくなる)
async function nullIfNotFound(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
