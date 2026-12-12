const assert = require("assert");
const Charts = require("../www/js/charts.js");
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("  ok  " + name); };

t("barChart draws one visible bar and one hit area per value, with tappable data-i", () => {
  const svg = Charts.barChart([0, 10, 20], ["1", "2", "3"]);
  assert.strictEqual((svg.match(/data-i=/g) || []).length, 3);
  assert.ok(svg.startsWith("<svg") && svg.endsWith("</svg>"));
});
t("barChart handles all-zero and empty input", () => {
  assert.ok(Charts.barChart([0, 0], ["a", "b"]).includes("<svg"));
  assert.ok(Charts.barChart([], []).includes("<svg"));
});
t("barChart escapes labels", () => {
  const svg = Charts.barChart([1], ["<script>"], {});
  assert.ok(!svg.includes("<script>"));
});
t("donut: empty, single and multi-slice", () => {
  assert.ok(Charts.donut([]).svg.includes("<circle"));
  assert.ok(Charts.donut([{ label: "A", amount: 5 }]).svg.includes("<circle"));
  const d = Charts.donut([{ label: "A", amount: 3 }, { label: "B", amount: 1 }]);
  assert.strictEqual((d.svg.match(/<path/g) || []).length, 2);
  assert.strictEqual(d.colors.length, 2);
});
t("progressBar thresholds", () => {
  assert.ok(Charts.progressBar(50).includes("ok"));
  assert.ok(Charts.progressBar(85).includes("warn"));
  assert.ok(Charts.progressBar(120).includes("over") && Charts.progressBar(120).includes("width:100%"));
});
t("barChart: dashed target line, scale includes it, over-target bars red", () => {
  const svg = Charts.barChart([100, 600, 300], ["1", "2", "3"], { refLine: { value: 500, label: "₹500/day" }, overIndex: [1] });
  assert.ok(svg.includes("stroke-dasharray") && svg.includes("ref-line") && svg.includes("₹500/day"));
  assert.strictEqual((svg.split("var(--hm-red").length - 1), 1, "exactly one red bar");
  assert.strictEqual((svg.match(/data-i=/g) || []).length, 3, "still tappable");
  const hi = Charts.barChart([10, 20], ["a", "b"], { refLine: { value: 1000 } });
  const y = Number(hi.slice(hi.indexOf('<line x1="4" y1="') + 17).split('"')[0]);
  assert.ok(y >= 8 && y <= 128, "line inside the plot, y=" + y);
  assert.ok(!Charts.barChart([1], ["a"], { refLine: { value: 0 } }).includes("ref-line"), "no line without a target");
});
t("donut: active slice keeps full colour, others are dimmed", () => {
  const d = Charts.donut([{ label: "A", amount: 3 }, { label: "B", amount: 1 }, { label: "C", amount: 1 }], { active: 1 });
  assert.strictEqual((d.svg.split('stroke-opacity=".28"').length - 1), 2);
  assert.strictEqual((Charts.donut([{ label: "A", amount: 3 }, { label: "B", amount: 1 }]).svg.split('stroke-opacity=".28"').length - 1), 0);
});
console.log(`\n${n} passed`);
