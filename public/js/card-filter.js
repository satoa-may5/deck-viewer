// カード一覧の絞り込みサイドバー(カードプール個別ページとデッキ編集の両方で使う)。
//
// 使う側のHTMLには、同じidの絞り込みサイドバー(#filter-bar以下)が必要。
//   const filter = createCardFilter({ onChange });  // 条件が変わるたびにonChange()
//   filter.setCards(cards);   // 絞り込む対象が変わったときに呼ぶ(選択肢を作り直す)
//   cards.filter(filter.matches);

// 消費APと発生エナジーは選択肢を固定で並べ、対象のカードに無い値は選べない状態で出す。
const FILTER_AP_VALUES = [1, 2, 3];
const FILTER_GENERATED_ENERGY_VALUES = ["1", "1+", "2", "2+", "3"];

// UAのカードは5色のみ。常にこの5色を表示する(データに存在するかは問わない)。
const FILTER_COLORS = {
  "赤": { bg: "#e53e3e", text: "#fff" },
  "青": { bg: "#3182ce", text: "#fff" },
  "緑": { bg: "#38a169", text: "#fff" },
  "黄": { bg: "#d69e2e", text: "#1a202c" },
  "紫": { bg: "#805ad5", text: "#fff" },
};

// レアリティの並び順。ここに無いものは末尾に五十音順で足す。
const FILTER_RARITY_ORDER = ["SR", "R", "U", "C", "PcSR", "PcR", "PcC", "UR", "SP", "PR"];

const FILTER_BP_STEP = 500;

// ★の有無は統合して扱う(例: "R"と"R★"は同じ"R"として絞り込む)。
function baseRarity(rarity) {
  return (rarity || "").replace(/★+$/, "");
}

// カード番号の「_」より前が商品名（例: EX07BT_BLC-2-004 → EX07BT）。
// オリカは CARD-001 のような採番で「_」を持たないので、商品名は付かない。
function productCode(card) {
  const name = card.name || "";
  const i = name.indexOf("_");
  return i > 0 ? name.slice(0, i) : "";
}

// BPは"2000"のような普通の数値のほか"4000+"/"4000-"(以上/以下を表す接尾辞)、
// カードによっては値自体が無い"-"も入りうる自由入力の文字列。絞り込みのスライダーは
// 先頭の数値部分だけを見る。
function parseBpValue(bp) {
  const m = /^\s*(\d+)/.exec(bp || "");
  return m ? parseInt(m[1], 10) : null;
}

// 全角・半角や大文字・小文字の違いを無視して検索できる形にする
// (カードの効果は「［インパクト（1）］」のように全角の括弧で書かれている)。
function normalizeSearchText(text) {
  return text.normalize("NFKC").toLowerCase();
}

function uniqueSorted(values) {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b, "ja"));
}

// 下限・上限の2つのつまみを持つスライダー。getRange/setRangeは[下限, 上限]を読み書きする。
//
// Two overlapping native <input type="range"> elements can only ever hand a
// click/drag to whichever one paint order currently favors -- when both
// thumbs land on the same value, that's a single fixed choice, so the other
// thumb becomes ungrabbable at that position no matter which side of it you
// grab. Rather than fight the browser's own thumb-drag hit-testing (which
// resolves at the moment of the native pointerdown, too early to react to),
// the wrapper drives the whole interaction itself. When the thumbs aren't
// tied, pointerdown can commit to the closer one immediately. When they ARE
// tied, though, committing immediately backfires: picking by which side of
// the tied value the down-point falls on means grabbing *exactly on* the
// tied pixel always resolves to the same thumb regardless of which way you
// then drag, since no movement has happened yet to reveal intent -- so
// dragging right from dead center could still only ever pull min (which
// immediately re-clamps to max and looks like nothing moved). Instead, a
// down on a tied pair stays undecided until the first move that actually
// goes to a different value, and *that* direction picks the thumb -- so
// grabbing the exact overlap point and dragging either way works.
function createRangeSlider({ idPrefix, step, getLimit, getRange, setRange, onChange }) {
  const minInput = document.getElementById(`${idPrefix}-min`);
  const maxInput = document.getElementById(`${idPrefix}-max`);
  const fillEl = document.getElementById(`${idPrefix}-fill`);
  const minLabel = document.getElementById(`${idPrefix}-min-label`);
  const maxLabel = document.getElementById(`${idPrefix}-max-label`);
  const wrap = minInput.closest(".range-slider-wrap");
  let draggingThumb = null; // "min" | "max" | null
  let dragTiedValue = null; // set while a down-on-tied-thumbs drag hasn't picked a direction yet

  function valueFromClientX(clientX) {
    const rect = wrap.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round((pct * getLimit()) / step) * step;
  }

  function pickThumb(value) {
    const [min, max] = getRange();
    if (min === max) return value <= min ? "min" : "max";
    return Math.abs(value - min) < Math.abs(value - max) ? "min" : "max";
  }

  function updateUI() {
    const limit = getLimit();
    const [min, max] = getRange();
    for (const input of [minInput, maxInput]) {
      input.min = 0;
      input.max = limit;
    }
    minInput.value = min;
    maxInput.value = max;
    minLabel.textContent = min;
    maxLabel.textContent = max;
    fillEl.style.left = `${(min / limit) * 100}%`;
    fillEl.style.width = `${((max - min) / limit) * 100}%`;
  }

  // もう片方のつまみは追い越さない。値が実際に変わったときだけ通知する。
  function moveThumb(thumb, value) {
    const [min, max] = getRange();
    const next = thumb === "min" ? [Math.min(value, max), max] : [min, Math.max(value, min)];
    const changed = next[0] !== min || next[1] !== max;
    if (changed) setRange(next);
    updateUI();
    if (changed) onChange();
  }

  wrap.addEventListener("pointerdown", (e) => {
    const [min, max] = getRange();
    if (min === max) {
      draggingThumb = null;
      dragTiedValue = min;
    } else {
      const value = valueFromClientX(e.clientX);
      draggingThumb = pickThumb(value);
      dragTiedValue = null;
      moveThumb(draggingThumb, value);
    }
    wrap.setPointerCapture(e.pointerId);
  });
  wrap.addEventListener("pointermove", (e) => {
    const value = valueFromClientX(e.clientX);
    if (!draggingThumb && dragTiedValue !== null && value !== dragTiedValue) {
      draggingThumb = value < dragTiedValue ? "min" : "max";
    }
    if (draggingThumb) moveThumb(draggingThumb, value);
  });
  const endDrag = () => {
    draggingThumb = null;
    dragTiedValue = null;
  };
  wrap.addEventListener("pointerup", (e) => {
    // A plain click (no drag) on a tied pair never resolved a direction above
    // -- fall back to the down-position tie-break so a simple click-to-jump
    // still does something.
    if (!draggingThumb && dragTiedValue !== null) {
      const value = valueFromClientX(e.clientX);
      moveThumb(pickThumb(value), value);
    }
    endDrag();
  });
  wrap.addEventListener("pointercancel", endDrag);

  // キーボード操作(つまみにフォーカスして矢印キー)用
  minInput.addEventListener("input", () => moveThumb("min", Number(minInput.value)));
  maxInput.addEventListener("input", () => moveThumb("max", Number(maxInput.value)));

  return { updateUI };
}

function createCardFilter({ onChange }) {
  const byId = (id) => document.getElementById(id);
  const scrollEl = byId("filter-accordion-scroll");
  const searchInput = byId("filter-search-input");
  const parallelCheckbox = byId("filter-parallel-checkbox");
  const allColorWrap = byId("filter-all-color-wrap");
  const allColorCheckbox = byId("filter-all-color-checkbox");
  const productAccordion = byId("filter-product-accordion");

  // 複数選べる条件。同じ条件の中ではOR、条件どうしはANDで絞り込む。
  const selected = {
    types: new Set(),
    colors: new Set(),
    triggers: new Set(),
    rarities: new Set(),
    products: new Set(),
    aps: new Set(),
    attributes: new Set(),
    generatedEnergies: new Set(),
  };
  // 必要エナジーとBPの範囲。上限(limit)は対象のカードの最大値に合わせて変わる。
  const cost = { min: 0, max: 0, limit: 0 };
  const bp = { min: 0, max: 0, limit: 0 };
  let searchQuery = "";
  let excludeParallel = false;
  let excludeAllColor = true; // 「プロモファイナルを除外」だけは初期値がON

  let cards = [];
  const searchTexts = new WeakMap(); // card -> 検索用に正規化した文字列

  const rangeSlider = (idPrefix, range, step) =>
    createRangeSlider({
      idPrefix,
      step,
      getLimit: () => range.limit,
      getRange: () => [range.min, range.max],
      setRange: ([min, max]) => Object.assign(range, { min, max }),
      onChange,
    });
  const costSlider = rangeSlider("filter-cost", cost, 1);
  const bpSlider = rangeSlider("filter-bp", bp, FILTER_BP_STEP);

  // ---- 選択肢の表示 ----

  function toggle(set, value) {
    if (set.has(value)) set.delete(value);
    else set.add(value);
    onChange();
  }

  // options: [値, 表示名] の並び
  function renderCheckboxes(groupId, set, options) {
    const items = options.map(([value, label]) => {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = set.has(value);
      input.addEventListener("change", () => toggle(set, value));
      const wrapper = document.createElement("label");
      wrapper.className = "filter-checkbox-item";
      wrapper.append(input, label);
      return wrapper;
    });
    byId(groupId).replaceChildren(...items);
  }

  // present: 実際に対象のカードにある値(省略時は全部あるものとして扱う)
  function renderPills(groupId, set, values, { present, swatches } = {}) {
    const pills = values.map((value) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "filter-pill";
      pill.textContent = value;
      pill.disabled = Boolean(present) && !present.has(value);
      const refresh = () => {
        const active = set.has(value);
        pill.setAttribute("aria-pressed", String(active));
        if (!swatches) return;
        const { bg, text } = swatches[value];
        pill.style.borderColor = bg;
        pill.style.background = active ? bg : "";
        pill.style.color = active ? text : "";
      };
      refresh();
      pill.addEventListener("click", () => {
        toggle(set, value);
        refresh();
      });
      return pill;
    });
    byId(groupId).replaceChildren(...pills);
  }

  function renderOptions() {
    renderCheckboxes("filter-type-group", selected.types, Object.entries(CARD_TYPE_LABELS));
    renderCheckboxes("filter-trigger-group", selected.triggers, [
      ["", "トリガーなし"],
      ...Object.entries(TRIGGER_LABELS),
    ]);
    renderPills("filter-color-group", selected.colors, Object.keys(FILTER_COLORS), { swatches: FILTER_COLORS });

    const rarities = uniqueSorted(cards.map((c) => baseRarity(c.rarity)).filter(Boolean));
    const products = uniqueSorted(cards.map(productCode).filter(Boolean));
    const attributes = uniqueSorted(cards.flatMap((c) => c.attribute || []));
    const aps = new Set(cards.map((c) => c.ap));
    const energies = new Set(cards.map((c) => c.generatedEnergy));

    // 選択肢から消えた値が選ばれたままだと、理由が見えないまま0件になり、
    // 解除することもできない。対象のカードに無い値の選択は外す。
    if (cards.length > 0) {
      for (const [set, present] of [
        [selected.rarities, new Set(rarities)],
        [selected.products, new Set(products)],
        [selected.attributes, new Set(attributes)],
        [selected.aps, aps],
        [selected.generatedEnergies, energies],
      ]) {
        for (const value of set) if (!present.has(value)) set.delete(value);
      }
    }

    renderPills("filter-rarity-group", selected.rarities, [
      ...FILTER_RARITY_ORDER.filter((r) => rarities.includes(r)),
      ...rarities.filter((r) => !FILTER_RARITY_ORDER.includes(r)),
    ]);
    renderPills("filter-product-group", selected.products, products);
    renderPills("filter-attribute-group", selected.attributes, attributes);
    renderPills("filter-ap-group", selected.aps, FILTER_AP_VALUES, { present: aps });
    // 発生エナジー0のカードはごく一部の作品にしか無いので、あるときだけ出す。
    renderPills(
      "filter-generated-energy-group",
      selected.generatedEnergies,
      energies.has("0") ? ["0", ...FILTER_GENERATED_ENERGY_VALUES] : FILTER_GENERATED_ENERGY_VALUES,
      { present: energies }
    );
    productAccordion.hidden = products.length === 0; // オリカだけのプールには商品名が無い
    allColorWrap.hidden = !cards.some((c) => c.color === "全て");

    parallelCheckbox.checked = excludeParallel;
    allColorCheckbox.checked = excludeAllColor;
    costSlider.updateUI();
    bpSlider.updateUI();
    for (const accordion of shrinkAccordions) if (accordion.open) shrinkPillTextToFit(accordion);
    lockAccordionHeight();
  }

  // 範囲の上限を対象のカードの最大値に合わせる。つまみが上限にあった(=上限なし)場合は
  // 新しい上限に追従させ、それより低い値に絞ってあった場合はそのまま維持する。
  function updateLimit(range, values, step) {
    const max = values.reduce((acc, v) => Math.max(acc, v || 0), 0);
    const limit = Math.max(step, Math.ceil(max / step) * step);
    const unrestricted = range.max >= range.limit;
    range.limit = limit;
    range.max = unrestricted ? limit : Math.min(range.max, limit);
    range.min = Math.min(range.min, range.max);
  }

  // レアリティ/商品名/特徴のボタンは横幅いっぱいで縦に並ぶため、長い文字列(特に特徴)が
  // 入りきらないことがある。はみ出していれば収まるまでフォントサイズを下げる。
  // 閉じている間は幅を測れないので、開いた瞬間に測る。
  function shrinkPillTextToFit(accordion) {
    const minPx = 10;
    for (const pill of accordion.querySelectorAll(".filter-pill")) {
      pill.style.fontSize = "";
      let fontSize = parseFloat(getComputedStyle(pill).fontSize);
      while (pill.scrollWidth > pill.clientWidth && fontSize > minPx) {
        fontSize -= 1;
        pill.style.fontSize = `${fontSize}px`;
      }
    }
  }
  const shrinkAccordions = [byId("filter-rarity-accordion"), productAccordion, byId("filter-attribute-accordion")];
  for (const accordion of shrinkAccordions) {
    accordion.addEventListener("toggle", () => {
      if (accordion.open) shrinkPillTextToFit(accordion);
    });
  }

  // 折りたたみ一覧を「全部閉じた状態でちょうど収まる高さ」に固定し、それ以上は
  // スクロールで見せる(スクロールバー自体はCSSで非表示)。この高さは項目の数だけで
  // 決まるので、出たり消えたりする項目(商品名・プロモファイナル)が変わったときだけ測り直す。
  let lockedFor = null;
  function lockAccordionHeight() {
    const key = `${productAccordion.hidden}/${allColorWrap.hidden}`;
    if (key === lockedFor) return;
    lockedFor = key;
    const opened = scrollEl.querySelectorAll("details[open]");
    const scrollTop = scrollEl.scrollTop;
    for (const details of opened) details.open = false;
    scrollEl.style.height = "auto";
    scrollEl.style.height = `${scrollEl.scrollHeight}px`;
    for (const details of opened) details.open = true;
    scrollEl.scrollTop = scrollTop;
  }

  // ---- 操作 ----

  const updateSearch = () => {
    searchQuery = normalizeSearchText(searchInput.value.trim());
    onChange();
  };
  // 日本語入力の変換中は、確定するまで検索しない。
  searchInput.addEventListener("input", (e) => {
    if (!e.isComposing) updateSearch();
  });
  searchInput.addEventListener("compositionend", updateSearch);

  parallelCheckbox.addEventListener("change", () => {
    excludeParallel = parallelCheckbox.checked;
    onChange();
  });
  allColorCheckbox.addEventListener("change", () => {
    excludeAllColor = allColorCheckbox.checked;
    onChange();
  });

  // 「ページを開いた直後の状態に戻す」。プロモファイナルの除外も初期値のONに戻す。
  byId("filter-clear-btn").addEventListener("click", () => {
    for (const set of Object.values(selected)) set.clear();
    for (const range of [cost, bp]) {
      range.min = 0;
      range.max = range.limit;
    }
    searchInput.value = "";
    searchQuery = "";
    excludeParallel = false;
    excludeAllColor = true;
    renderOptions();
    onChange();
  });

  // ---- 判定 ----

  const allows = (set, value) => set.size === 0 || set.has(value);

  function inRange(range, value) {
    if (range.min === 0 && range.max >= range.limit) return true; // 絞り込んでいない
    if (value === null || value === undefined) return false;
    return value >= range.min && value <= range.max;
  }

  function searchTextOf(card) {
    let text = searchTexts.get(card);
    if (text === undefined) {
      text = normalizeSearchText([card.cardName, card.name, card.effect].filter(Boolean).join("\n"));
      searchTexts.set(card, text);
    }
    return text;
  }

  function matches(card) {
    const { types, colors, triggers, rarities, products, aps, attributes, generatedEnergies } = selected;
    if (excludeParallel && card.parallel) return false;
    if (excludeAllColor && card.color === "全て") return false;
    if (!allows(types, card.type)) return false;
    // "全て"のカードは、どの色で絞り込んでも該当する。
    if (card.color !== "全て" && !allows(colors, card.color)) return false;
    if (!allows(triggers, card.trigger || "")) return false;
    if (!allows(rarities, baseRarity(card.rarity))) return false;
    if (!allows(products, productCode(card))) return false;
    if (!allows(aps, card.ap)) return false;
    if (!allows(generatedEnergies, card.generatedEnergy)) return false;
    if (attributes.size > 0 && !(card.attribute || []).some((a) => attributes.has(a))) return false;
    if (!inRange(cost, card.cost)) return false;
    if (!inRange(bp, parseBpValue(card.bp))) return false;
    return !searchQuery || searchTextOf(card).includes(searchQuery);
  }

  return {
    matches,
    setCards(nextCards) {
      cards = nextCards;
      updateLimit(cost, cards.map((c) => c.cost), 1);
      updateLimit(bp, cards.map((c) => parseBpValue(c.bp)), FILTER_BP_STEP);
      renderOptions();
    },
  };
}
