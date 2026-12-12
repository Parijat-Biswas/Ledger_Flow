// Tiny inline-SVG chart helpers. No libraries, no network: works offline in the WebView.
// Each function returns an SVG string; callers set it with innerHTML. Pure (no DOM), so Node can test it.
(function (root) {
  "use strict";

  // First slice uses the theme's text colour (white on dark, near-black on light), like Home's ring.
  const PALETTE = ["var(--hm-text, #fff)", "#60a5fa", "#f59e0b", "#a78bfa", "#f472b6", "#2dd4bf", "#fb923c", "#94a3b8", "#facc15"];

  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /**
   * Vertical bar chart. values: number[]; labels: string[] (same length).
   * Bars are real <rect data-i="n"> so the app can make them tappable (no hover needed).
   * Only every `labelEvery`-th label is drawn, to stay readable at 360px.
   */
  function barChart(values, labels, opts = {}) {
    const W = opts.width || 320, H = opts.height || 150;
    const padL = 4, padR = 4, padT = 8, padB = 22;
    const n = values.length;
    const ref = opts.refLine && opts.refLine.value > 0 ? opts.refLine : null;
    const over = new Set(opts.overIndex || []);
    const max = Math.max(...values, ref ? ref.value : 0, 0); // the target line always fits in the chart
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const slot = innerW / Math.max(n, 1);
    const barW = Math.max(2, slot * 0.68);
    const every = opts.labelEvery || 1;
    let out = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(opts.title || "Bar chart")}" preserveAspectRatio="xMidYMid meet">`;
    out += `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="currentColor" stroke-opacity=".2"/>`;
    values.forEach((v, i) => {
      const h = max > 0 ? Math.round((v / max) * innerH * 10) / 10 : 0;
      const x = padL + i * slot + (slot - barW) / 2;
      const y = H - padB - h;
      const active = opts.highlight === i;
      const isOver = over.has(i);
      const fill = isOver ? "var(--hm-red, #ef4444)" : active ? "var(--hm-text, #fff)" : "var(--hm-muted, #8e8e93)";
      const stroke = active ? ` stroke="var(--hm-text, #fff)" stroke-width="1.5"` : "";
      // Transparent full-height hit area (wide enough to tap) + the visible bar
      out += `<rect data-i="${i}" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${innerH}" fill="transparent" class="bar-hit"/>`;
      out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(h, v > 0 ? 2 : 0)}" rx="2" fill="${fill}"${stroke} pointer-events="none"/>`;
      if (i % every === 0) {
        out += `<text x="${(padL + i * slot + slot / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="9" fill="currentColor" fill-opacity=".6">${esc(labels[i])}</text>`;
      }
    });
    if (ref) {
      const y = H - padB - (ref.value / max) * innerH;
      out += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity=".55" stroke-width="1" stroke-dasharray="4 3" pointer-events="none" class="ref-line"/>`;
      if (ref.label) out += `<text x="${W - padR}" y="${Math.max(9, y - 3).toFixed(1)}" text-anchor="end" font-size="9" fill="currentColor" fill-opacity=".7" pointer-events="none">${esc(ref.label)}</text>`;
    }
    return out + "</svg>";
  }

  /** Donut chart. items: [{label, amount}]. Returns {svg, colors} where colors[i] matches items[i]. */
  function donut(items, opts = {}) {
    const S = opts.size || 160, r = S / 2 - 14, cx = S / 2, cy = S / 2, sw = 22;
    const total = items.reduce((a, b) => a + b.amount, 0);
    const colors = items.map((_, i) => PALETTE[i % PALETTE.length]);
    let svg = `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" role="img" aria-label="${esc(opts.title || "Spending by category")}">`;
    if (total <= 0) {
      svg += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="currentColor" stroke-opacity=".15" stroke-width="${sw}"/>`;
    } else if (items.length === 1) {
      svg += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colors[0]}" stroke-width="${sw}"/>`;
    } else {
      let angle = -Math.PI / 2;
      items.forEach((it, i) => {
        const frac = it.amount / total;
        const a2 = angle + frac * Math.PI * 2;
        const large = frac > 0.5 ? 1 : 0;
        const p = (a) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
        const dim = opts.active !== undefined && opts.active !== null && opts.active !== i ? ' stroke-opacity=".28"' : "";
        svg += `<path d="M ${p(angle)} A ${r} ${r} 0 ${large} 1 ${p(a2)}" fill="none" stroke="${colors[i]}" stroke-width="${sw}"${dim}/>`;
        angle = a2;
      });
    }
    return { svg: svg + "</svg>", colors };
  }

  /** Horizontal progress bar (used by budgets). pct may exceed 100; the fill is capped. */
  function progressBar(pct) {
    const w = Math.max(0, Math.min(100, pct));
    const cls = pct >= 100 ? "over" : pct >= 80 ? "warn" : "ok";
    return `<div class="progress-track"><div class="progress-fill ${cls}" style="width:${w}%"></div></div>`;
  }

  const api = { PALETTE, barChart, donut, progressBar };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Charts = api;
})(typeof window !== "undefined" ? window : globalThis);
