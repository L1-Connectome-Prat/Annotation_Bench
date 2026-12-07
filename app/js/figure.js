// The annotated dendrogram as a figure: the whole tree, its colours, branch
// labels, strips, leaf labels, distance axis and a legend, laid out once as
// plain shapes and written as SVG or PDF (vector, Helvetica).

import { niceTicks, formatTick } from "./treeview.js";

//------------------------------------------------------------------------------
const FONT      = "Helvetica, Arial, sans-serif";
const MARGIN    = 28;
const ROW       = 10;
const TEXT      = 7;
const TREE_W    = 380;
const STRIP     = 8;
const STRIP_GAP = 2;

const INK   = "#222222";
const INK_2 = "#555555";
const INK_3 = "#8a8a8a";
const TREE  = "#6e6e6e";
const MIXED = "#c8c8c8";
const EMPTY = "#eeeeee";
const CUT   = "#4363d8";


//------------------------------------------------------------------------------
let measureCtx = null;

function measure(text, size, bold = false) {
    if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
    measureCtx.font = `${bold ? "bold " : ""}${size}px ${FONT}`;
    return measureCtx.measureText(String(text)).width;
}


//------------------------------------------------------------------------------
/**
 * Shapes of the figure.
 *
 * spec: {title, subtitle, tree, range:[lo, hi], rowLabel(u), labelTitle,
 *        strips:[{title, color(u)}], branchColor(node), armLabels,
 *        refCut, cut, axisTitle, legends:[{title, entries:[{name, color}]}]}
 */
export function buildFigure(spec) {
    const items = [];
    const line  = (x1, y1, x2, y2, color, width = 0.9, dash = null) => items.push({ t : "line", x1, y1, x2, y2, color, width, dash });
    const rect  = (x, y, w, h, fill) => items.push({ t : "rect", x, y, w, h, fill });
    const text  = (x, y, value, size, color, opts = {}) => items.push({ t : "text", x, y, value : String(value), size, color, ...opts });

    const tree     = spec.tree;
    const m        = tree.m;
    const [lo, hi] = spec.range;
    const strips   = spec.strips || [];

    // Columns
    const treeX0  = MARGIN;
    const treeX1  = MARGIN + TREE_W;
    const stripX  = treeX1 + 10;
    const stripsW = strips.length ? strips.length * (STRIP + STRIP_GAP) + 6 : 0;
    const labelX  = stripX + stripsW;
    let labelW    = measure(spec.labelTitle || "", TEXT, true);
    for (let u = 0; u < m; u++) labelW = Math.max(labelW, measure(spec.rowLabel(u), TEXT));

    // Rows
    const titleH  = spec.subtitle ? 34 : 20;
    const headH   = Math.max(14, ...strips.map(s => measure(s.title, TEXT) + 6));
    const rowsTop = MARGIN + titleH + headH;
    const rowsBot = rowsTop + m * ROW;
    const rowY    = (row) => rowsTop + row * ROW + ROW / 2;
    const X       = (h) => treeX1 - TREE_W * (h - lo) / (hi - lo);
    const clampX  = (x) => Math.max(treeX0, Math.min(treeX1, x));
    const height  = (node) => node < m ? 0 : tree.height[node];

    // Title
    text(MARGIN, MARGIN + 11, spec.title || "", 12, INK, { bold : true });
    if (spec.subtitle) text(MARGIN, MARGIN + 24, spec.subtitle, TEXT + 0.5, INK_2);

    // Branches
    for (let node = m; node < 2 * m - 1; node++) {
        const x = X(tree.height[node]);
        if (x > treeX1 + 1) continue;
        const kids = [tree.left[node], tree.right[node]];
        if (x >= treeX0 - 1) {
            line(x, rowY(tree.y[kids[0]]), x, rowY(tree.y[kids[1]]), spec.branchColor(node) || TREE);
        }
        for (const kid of kids) {
            line(clampX(x), rowY(tree.y[kid]), clampX(X(height(kid))), rowY(tree.y[kid]), spec.branchColor(kid) || TREE);
        }
    }

    // Branch labels
    const sep = measure("  ·  ", TEXT, true);
    for (const { node, parent, parts } of spec.armLabels || []) {
        const widths = parts.map(p => measure(p.text, TEXT, true));
        const w      = widths.reduce((a, b) => a + b, 0) + sep * (parts.length - 1) + 4;
        const xa     = clampX(parent === null ? treeX0 : X(tree.height[parent]));
        const xb     = clampX(X(height(node)));
        const y      = rowY(tree.y[node]);
        let x        = Math.max(treeX0, Math.min(xa + 2, xb - w));
        rect(x - 1, y - 9, w + 1, 8, "#ffffff");
        x += 2;
        parts.forEach((part, k) => {
            if (k) { text(x, y - 2.5, "  ·  ", TEXT, INK_3, { bold : true }); x += sep; }
            text(x, y - 2.5, part.text, TEXT, part.color, { bold : true });
            x += widths[k];
        });
    }

    // Cuts
    const vline = (h, color, dash, label) => {
        const x = X(h);
        if (x < treeX0 || x > treeX1) return;
        line(x, rowsTop - 2, x, rowsBot, color, 0.8, dash);
        if (label) text(x, rowsTop - 5, label, TEXT - 0.5, color, { anchor : "middle" });
    };
    if (spec.refCut) vline(spec.refCut.height, INK_3, [2, 2], spec.refCut.label);
    if (Number.isFinite(spec.cut)) vline(spec.cut, CUT, [4, 3], `cut ${formatTick(spec.cut)}`);

    // Strips and leaf labels
    strips.forEach((strip, s) => {
        const x = stripX + s * (STRIP + STRIP_GAP);
        for (let row = 0; row < m; row++) {
            const color = strip.color(tree.order[row]);
            rect(x, rowY(row) - ROW / 2 + 0.5, STRIP, ROW - 1, color === "mixed" ? MIXED : color || EMPTY);
        }
        text(x + STRIP / 2 + 2.5, rowsTop - 4, strip.title, TEXT, INK, { rotate : -90 });
    });
    text(labelX, rowsTop - 4, spec.labelTitle || "", TEXT, INK_2, { bold : true });
    for (let row = 0; row < m; row++) {
        text(labelX, rowY(row) + 2.5, spec.rowLabel(tree.order[row]), TEXT, INK);
    }

    // Distance axis
    const axisY = rowsBot + 6;
    line(treeX0, axisY, treeX1, axisY, INK_2, 0.8);
    for (const t of niceTicks(lo, hi, Math.max(2, Math.floor(TREE_W / 70)))) {
        const x = X(t);
        if (x < treeX0 - 0.5 || x > treeX1 + 0.5) continue;
        line(x, axisY, x, axisY + 3, INK_2, 0.8);
        text(x, axisY + 11, formatTick(t), TEXT, INK_2, { anchor : "middle" });
    }
    text((treeX0 + treeX1) / 2, axisY + 23, spec.axisTitle || "distance", TEXT, INK_2, { anchor : "middle" });

    // Legend, in columns as tall as the rows
    let legendX   = labelX + labelW + 24;
    const perCol  = Math.max(6, Math.floor((rowsBot - rowsTop - 14) / 11));
    let bottom    = axisY + 28;
    for (const legend of spec.legends || []) {
        if (!legend.entries.length) continue;
        text(legendX, rowsTop + 4, legend.title, TEXT + 0.5, INK, { bold : true });
        const colW = Math.max(measure(legend.title, TEXT + 0.5, true) + 12,
                              ...legend.entries.map(e => measure(e.name, TEXT) + 22));
        legend.entries.forEach((entry, k) => {
            const col = Math.floor(k / perCol);
            const x   = legendX + col * colW;
            const y   = rowsTop + 14 + (k % perCol) * 11;
            rect(x, y - 6, 7, 7, entry.color || EMPTY);
            text(x + 11, y, entry.name, TEXT, INK);
            bottom = Math.max(bottom, y + 6);
        });
        legendX += Math.ceil(legend.entries.length / perCol) * colW + 14;
    }

    return { width : Math.ceil(legendX + MARGIN), height : Math.ceil(bottom + MARGIN), items };
}


//------------------------------------------------------------------------------
const num = (v) => +v.toFixed(2);

function escapeXML(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}


/**
 * The figure as an SVG document.
 */
export function toSVG(figure) {
    const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${figure.width}" height="${figure.height}" ` +
                 `viewBox="0 0 ${figure.width} ${figure.height}" font-family="${FONT}">`,
                 `<rect width="100%" height="100%" fill="#ffffff"/>`];
    for (const it of figure.items) {
        if (it.t === "line") {
            out.push(`<line x1="${num(it.x1)}" y1="${num(it.y1)}" x2="${num(it.x2)}" y2="${num(it.y2)}" stroke="${it.color}" ` +
                     `stroke-width="${it.width}" stroke-linecap="round"${it.dash ? ` stroke-dasharray="${it.dash.join(" ")}"` : ""}/>`);
        } else if (it.t === "rect") {
            out.push(`<rect x="${num(it.x)}" y="${num(it.y)}" width="${num(it.w)}" height="${num(it.h)}" fill="${it.fill}"/>`);
        } else {
            const anchor = it.anchor ? ` text-anchor="${it.anchor}"` : "";
            const weight = it.bold ? ` font-weight="bold"` : "";
            const turn   = it.rotate ? ` transform="rotate(${it.rotate} ${num(it.x)} ${num(it.y)})"` : "";
            out.push(`<text x="${num(it.x)}" y="${num(it.y)}" font-size="${it.size}" fill="${it.color}"${anchor}${weight}${turn}>` +
                     `${escapeXML(it.value)}</text>`);
        }
    }
    out.push("</svg>");
    return out.join("\n");
}


//------------------------------------------------------------------------------
const WIN_ANSI = { 0x2212 : 0x2d, 0x2013 : 0x96, 0x2014 : 0x97, 0x2026 : 0x85, 0x2018 : 0x91,
                   0x2019 : 0x92, 0x201c : 0x93, 0x201d : 0x94, 0x2022 : 0x95 };

function pdfText(value) {
    let out = "";
    for (const ch of value) {
        let code = ch.codePointAt(0);
        if (code in WIN_ANSI) code = WIN_ANSI[code];
        else if (code > 255 || (code >= 127 && code < 160)) code = 0x3f;
        const c = String.fromCharCode(code);
        out += c === "\\" || c === "(" || c === ")" ? "\\" + c : c;
    }
    return out;
}


function rgb(color) {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color || "");
    if (!hex) return "0.5 0.5 0.5";
    let h = hex[1];
    if (h.length === 3) h = h.split("").map(c => c + c).join("");
    return [0, 2, 4].map(i => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");
}


/**
 * The figure as a one-page PDF (bytes).
 */
export function toPDF(figure) {
    const W = figure.width;
    const H = figure.height;
    const k = Math.min(1, 14000 / Math.max(W, H));

    const ops = [`${num(k)} 0 0 ${num(-k)} 0 ${num(H * k)} cm`, "1 J 1 j"];
    for (const it of figure.items) {
        if (it.t === "line") {
            ops.push(`${rgb(it.color)} RG ${it.width} w [${it.dash ? it.dash.join(" ") : ""}] 0 d ` +
                     `${num(it.x1)} ${num(it.y1)} m ${num(it.x2)} ${num(it.y2)} l S`);
        } else if (it.t === "rect") {
            ops.push(`${rgb(it.fill)} rg ${num(it.x)} ${num(it.y)} ${num(it.w)} ${num(it.h)} re f`);
        } else {
            let x = it.x;
            if (it.anchor === "middle") x -= measure(it.value, it.size, it.bold) / 2;
            if (it.anchor === "end")    x -= measure(it.value, it.size, it.bold);
            const a = it.rotate ? (it.rotate * Math.PI) / 180 : 0;
            const c = Math.cos(a), s = Math.sin(a);
            ops.push(`BT /${it.bold ? "F2" : "F1"} ${it.size} Tf ${rgb(it.color)} rg ` +
                     `${num(c)} ${num(s)} ${num(s)} ${num(-c)} ${num(x)} ${num(it.y)} Tm (${pdfText(it.value)}) Tj ET`);
        }
    }
    const content = ops.join("\n");

    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(W * k)} ${num(H * k)}] ` +
            "/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>",
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    ];

    let pdf       = "%PDF-1.4\n%âãÏÓ\n";
    const offsets = [];
    objects.forEach((body, i) => {
        offsets.push(pdf.length);
        pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    const bytes = new Uint8Array(pdf.length);
    for (let i = 0; i < pdf.length; i++) bytes[i] = pdf.charCodeAt(i) & 0xff;
    return bytes;
}
