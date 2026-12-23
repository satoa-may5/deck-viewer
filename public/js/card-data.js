// 複数の画面で同じでないといけない、カード・デッキのデータの扱い方。

// デッキ編集 → 画像出力 の画面へ、未保存の編集内容を渡すsessionStorageのキー
// (この後ろにデッキIDが付く)。
const EXPORT_DRAFT_PREFIX = "deck-export-draft:";

const CARD_TYPE_LABELS = { character: "キャラクター", event: "イベント", field: "フィールド" };

const TRIGGER_LABELS = {
  active: "アクティブ",
  drow: "ドロー",
  final: "ファイナル",
  get: "ゲット",
  raid: "レイド",
  special: "スペシャル",
  color: "カラー",
};

// "軽減2エナ": 必要エナジー2のカードで、盤面に自分のカードが1枚もなければ
// 手札にある間だけ必要エナジー-2(=実質0)になる効果を持つもの。データ上に
// 専用フラグは無いため、効果テキストの特徴的な一文で判定する。
function isCostReducerCard(card) {
  return card.cost === 2 && typeof card.effect === "string" && card.effect.includes("必要エナジーを2減らす");
}

// マナカーブ(必要エナジーごとの枚数)。統計情報のグラフと画像出力の両方で使う。
// entriesは [card, count] の並び。戻り値の各要素は棒1本ぶんで、
//   label: 軸の表示("0"〜"7"、"8+") / countLabel: 棒の上の表示
//   total: 棒の高さになる枚数 / hatched: そのうち上側に斜線で描く枚数
// 軽減2エナは実質0エナとしても使えるので、0エナの棒には斜線で積み増す。2エナの棒は
// もともと軽減2エナを含んだ数なので、高さは変えずにその分を斜線にする。
function computeManaCurve(entries) {
  const counts = new Array(9).fill(0); // 最後は「8以上」
  let reducers = 0;
  for (const [card, count] of entries) {
    if (!card || card.cost === null || card.cost === undefined) continue;
    counts[Math.min(card.cost, 8)] += count;
    if (isCostReducerCard(card)) reducers += count;
  }
  return counts.map((count, cost) => {
    const sign = reducers === 0 ? "" : cost === 0 ? "+" : cost === 2 ? "-" : "";
    return {
      label: cost === 8 ? "8+" : String(cost),
      countLabel: sign ? `${count} ${sign}${reducers}` : count > 0 ? String(count) : "",
      total: cost === 0 ? count + reducers : count,
      hatched: sign ? reducers : 0,
    };
  });
}
