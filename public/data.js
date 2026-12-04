// すごろくタウン — 盤面・職業・計算式(ブラウザとサーバーで同じものを使う)
(function (root, factory) {
  const d = factory();
  if (typeof module === "object" && module.exports) module.exports = d;
  else root.SG = d;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // 土地のグループ(3つそろうとレンタル料1.5倍)
  const GROUPS = [
    { name: "下町", color: "#4caf68" },
    { name: "商店街", color: "#26a9b8" },
    { name: "学園通り", color: "#e2b321" },
    { name: "港", color: "#3f7be0" },
    { name: "駅前", color: "#ec5b4b" },
    { name: "丘の上", color: "#9a62e3" },
  ];

  const P = (name, icon, g, price) => ({ k: "prop", name, icon, g, price });

  // 32マス。0 が左上で、時計まわりにすすむ
  const BOARD = [
    { k: "start", name: "スタート", icon: "🏁" },
    P("だがし屋", "🍬", 0, 100),
    { k: "chance", name: "ハプニング", icon: "❓" },
    P("たいやき", "🐟", 0, 120),
    P("銭湯", "♨️", 0, 140),
    { k: "life", name: "ライフ", icon: "💖" },
    P("本屋", "📚", 1, 160),
    P("パン屋", "🥐", 1, 180),
    { k: "job", name: "ジョブセンター", icon: "💼" },
    P("花屋", "💐", 1, 200),
    { k: "shop", name: "ショッピング", icon: "🛍️" },
    P("文具店", "✏️", 2, 220),
    P("カフェ", "☕", 2, 240),
    { k: "chance", name: "ハプニング", icon: "❓" },
    P("ゲーセン", "🕹️", 2, 260),
    { k: "lottery", name: "宝くじ", icon: "🎫" },
    { k: "park", name: "公園", icon: "⛲" },
    P("魚市場", "🦐", 3, 280),
    { k: "life", name: "ライフ", icon: "💖" },
    P("すし処", "🍣", 3, 300),
    P("遊覧船", "🚢", 3, 320),
    { k: "bonus", name: "臨時収入", icon: "💰" },
    P("映画館", "🎬", 4, 340),
    { k: "chance", name: "ハプニング", icon: "❓" },
    { k: "hospital", name: "病院", icon: "🏥" },
    P("デパート", "🏬", 4, 360),
    P("ホテル", "🏨", 4, 380),
    { k: "life", name: "ライフ", icon: "💖" },
    P("天文台", "🔭", 5, 420),
    { k: "tax", name: "固定資産税", icon: "🧾" },
    P("美術館", "🖼️", 5, 460),
    P("リゾート", "🏝️", 5, 500),
  ];

  // マスの説明(ルール画面・マスをタップしたとき)
  const SQUARE_HELP = {
    start: "通るたびに給料がもらえる。ぴったり止まると +200G",
    chance: "ハプニングカードを1枚ひく",
    life: "ライフカードを1枚ひく。結婚や赤ちゃんで家族がふえる",
    job: "3つの職業から転職できる(今のままでもOK)",
    shop: "お買い物で 200G 払う(募金箱へ)",
    lottery: "100G で宝くじ。1等 1500G・2等 300G",
    park: "募金箱にたまったお金を全部もらえる",
    bonus: "サイコロの目 × 30G もらえる",
    hospital: "治療費 100G を払って1回休み。医者がいれば医者がもらう",
    tax: "持っている土地の価値の10%を払う(募金箱へ)",
  };

  const JOBS = {
    freeter: { name: "フリーター", icon: "🧢", salary: 200, desc: "まだ職業がない" },
    office: { name: "会社員", icon: "💼", salary: 500, desc: "給料が高めで安定している" },
    doctor: { name: "医者", icon: "🩺", salary: 600, desc: "病院で休まない。病院に止まった人の治療費をもらう" },
    realtor: { name: "不動産屋", icon: "🏠", salary: 350, desc: "土地と買収が2割引" },
    architect: { name: "建築家", icon: "📐", salary: 350, desc: "増築の費用が半額" },
    lawyer: { name: "弁護士", icon: "⚖️", salary: 500, desc: "税金・お買い物・罰金が半額" },
    idol: { name: "芸能人", icon: "🎤", salary: 0, desc: "給料は毎回 0〜1200G のどれか", random: true },
    banker: { name: "銀行員", icon: "🏦", salary: 400, desc: "給料日に所持金の5%の利息(最大300G)" },
    traveler: { name: "旅人", icon: "🎒", salary: 250, desc: "すすんだマス1つにつき 10G もらう" },
    owner: { name: "店長", icon: "🧁", salary: 400, desc: "自分の土地のレンタル料が1.2倍" },
  };

  const START_MONEY = 2000;
  const RENT = [0.25, 0.8, 1.4, 2.2, 3.2]; // 価格に対するレンタル料の倍率(星0〜4)
  const MONO = 1.5;                         // 3つそろったとき
  const MAX_LV = 4;
  const FAMILY_BONUS = 300;                 // 最後に家族1人あたり
  const LOTTERY = { cost: 100, first: 1500, second: 300 };

  const r10 = (x) => Math.round(x / 10) * 10;
  const upBase = (price) => price / 2;                       // 星1つぶんの増築費(定価)
  const value = (price, lv) => price + lv * upBase(price);   // 土地の価値(土地代+増築費)
  const rentOf = (price, lv, mono, shop) => r10(price * RENT[lv] * (mono ? MONO : 1) * (shop ? 1.2 : 1));
  const groupSquares = (g) => BOARD.map((s, i) => (s.k === "prop" && s.g === g ? i : -1)).filter((i) => i >= 0);

  return { GROUPS, BOARD, SQUARE_HELP, JOBS, START_MONEY, RENT, MONO, MAX_LV, FAMILY_BONUS, LOTTERY,
    r10, upBase, value, rentOf, groupSquares };
});
