// Shared popup behavior for the whole app: every modal/dialog follows the same
// interaction contract — Enter triggers the primary action, Escape cancels,
// and clicking the dimmed backdrop outside the card cancels. This file provides
// two things:
//
// 1. showConfirm(message, opts) — a custom replacement for the browser's
//    native confirm(), built from the same .modal-overlay/.modal-card markup
//    used elsewhere so it looks consistent with the rest of the app.
// 2. bindModalDismissal(overlay, { onCancel, onConfirm }) — wires the same
//    Enter/Escape/click-outside contract onto an existing modal overlay
//    element that's already in the page's HTML (add-card modal, crop popup,
//    import modal, etc).
//
// Only the topmost currently-visible bound modal reacts to a given keypress,
// so a nested popup (e.g. the crop popup opened on top of the add-card modal)
// doesn't also close the one underneath it. 「一番上」は画面上の実際の重なり順
// (z-index、同じなら後に書かれた要素)で決めるので、登録する順番は問わない。

// showConfirm / showChoice の共通部分。ボタンの並び(左から右)と、Escape/枠外クリックで
// 返す値を受け取り、選ばれたボタンの value で解決する。一番右のボタンが主操作で、
// 開いた直後のフォーカスとEnterの対象になる。
function openDialog({ message, warning, wide = false, extra, buttons, cancelValue }) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay confirm-overlay";
    const card = document.createElement("div");
    card.className = `modal-card confirm-card${wide ? " wide" : ""}`;

    const messageEl = document.createElement("p");
    messageEl.className = "confirm-message";
    messageEl.textContent = message;
    card.appendChild(messageEl);

    // 押した結果が広範囲に及ぶ場合の注意書き(赤字)
    if (warning) {
      const warningEl = document.createElement("p");
      warningEl.className = "confirm-warning";
      warningEl.textContent = warning;
      card.appendChild(warningEl);
    }
    if (extra) card.appendChild(extra);

    const actions = document.createElement("div");
    actions.className = "nav-links confirm-actions";
    for (const { label, value, variant } of buttons) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = variant ? `btn ${variant}` : "btn";
      btn.textContent = label;
      btn.addEventListener("click", () => finish(value));
      actions.appendChild(btn);
    }
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    function finish(value) {
      document.removeEventListener("keydown", onKeydown, true);
      overlay.remove();
      resolve(value);
    }

    function onKeydown(e) {
      // 下にあるモーダルやページ側のキー操作(Escで閉じる・Ctrl+Z等)まで届くと、
      // 確認ダイアログと一緒にそちらも動いてしまうため、ここで止める。
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        finish(cancelValue);
      } else if (e.key === "Enter") {
        // 押しっぱなしのEnterで、開いた瞬間に確定してしまうのを防ぐ。
        if (e.repeat) {
          e.preventDefault();
          return;
        }
        // Tabで別のボタン(キャンセル等)に移っているときは、そのボタンが押される
        // ブラウザ本来の動きに任せる。
        if (actions.contains(document.activeElement)) return;
        e.preventDefault();
        actions.lastElementChild.click();
      }
    }

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish(cancelValue);
    });
    // capture: true なのは、bindModalDismissal()側より先にキーを受け取るため。
    document.addEventListener("keydown", onKeydown, true);
    actions.lastElementChild.focus();
  });
}

// showChoice(message, buttons, opts) — 選択肢が3つ以上ある場合の確認ダイアログ。
// buttons は [{ label, value, variant }] の配列(variant: "primary" | "danger" | 省略)。
// Escape/枠外クリックは最初のボタン(＝最も無害な選択肢)の value を返す。
function showChoice(message, buttons, { wide = false, warning } = {}) {
  return openDialog({ message, warning, wide, buttons, cancelValue: buttons[0].value });
}

// 戻り値は真偽値。checkboxLabel を渡したときだけ { confirmed, checked } になる。
async function showConfirm(
  message,
  { confirmText = "削除する", cancelText = "キャンセル", danger = true, checkboxLabel, checkboxDefault = false } = {}
) {
  let checkbox = null;
  let checkboxWrap = null;
  if (checkboxLabel) {
    checkboxWrap = document.createElement("label");
    checkboxWrap.className = "filter-checkbox confirm-checkbox";
    checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = checkboxDefault;
    checkboxWrap.appendChild(checkbox);
    checkboxWrap.appendChild(document.createTextNode(checkboxLabel));
  }
  const confirmed = await openDialog({
    message,
    extra: checkboxWrap,
    buttons: [
      { label: cancelText, value: false },
      { label: confirmText, value: true, variant: danger ? "danger" : "primary" },
    ],
    cancelValue: false,
  });
  return checkbox ? { confirmed, checked: checkbox.checked } : confirmed;
}

// showToast(message, opts) — 画面右下に数秒だけ出る通知。
// モーダル内に出すと閉じた瞬間に見えなくなる類の「〜しました」を、画面側で伝える用。
function showToast(message, { type = "success", duration = 3200 } = {}) {
  let container = document.querySelector(".toast-container");
  if (!container) {
    container = document.createElement("div");
    container.className = "toast-container";
    document.body.appendChild(container);
  }
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  const remove = () => {
    toast.classList.add("leaving");
    // フェードアウトの分だけ待ってから消す(transitionendは無視されうるので時間で)
    setTimeout(() => {
      toast.remove();
      if (!container.childElementCount) container.remove();
    }, 200);
  };
  const timer = setTimeout(remove, duration);
  toast.addEventListener("click", () => {
    clearTimeout(timer);
    remove();
  });
  return toast;
}

// 日本語入力の変換中のキー操作か。変換を確定するEnterや取り消すEscを、
// 「保存」「閉じる」と取り違えないために使う(Safariは確定のEnterだけ
// isComposingがfalseになるので、keyCode 229も見る)。
function isImeKeydown(e) {
  return e.isComposing || e.keyCode === 229;
}

const _modalRegistry = [];

function isStackedAbove(a, b) {
  const zA = Number(getComputedStyle(a).zIndex) || 0;
  const zB = Number(getComputedStyle(b).zIndex) || 0;
  if (zA !== zB) return zA > zB;
  return Boolean(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function bindModalDismissal(overlay, { onCancel, onConfirm } = {}) {
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay && onCancel) onCancel();
  });
  _modalRegistry.push({ overlay, onCancel, onConfirm });
}

document.addEventListener("keydown", (e) => {
  if (isImeKeydown(e)) return;
  let top = null;
  for (const entry of _modalRegistry) {
    if (entry.overlay.hidden) continue;
    if (!top || isStackedAbove(entry.overlay, top.overlay)) top = entry;
  }
  if (!top) return;

  if (e.key === "Escape" && top.onCancel) {
    e.preventDefault();
    top.onCancel();
  } else if (e.key === "Enter" && top.onConfirm) {
    const tag = e.target.tagName;
    if (tag === "TEXTAREA" || tag === "BUTTON") return;
    e.preventDefault();
    if (e.repeat) return; // 押しっぱなしで二重に確定しない
    top.onConfirm();
  }
});
