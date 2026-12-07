// The dendrogram: root on the left, leaves on the right, then one colour strip
// per shown column and the leaf labels. Drawn on a canvas, visible rows only.
//
//   click a branch        select everything under it (Shift adds)
//   drag anywhere         select the rows covered (Shift adds)
//   double-click a branch annotate it
//   Shift + scroll        zoom the distance axis; double-click the axis resets

//------------------------------------------------------------------------------
const PAD       = 14;
const HEAD      = 96;
const STRIP     = 14;
const STRIP_GAP = 3;
const HIT       = 5;
const DRAG      = 4;


//------------------------------------------------------------------------------
function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}


//------------------------------------------------------------------------------
export class TreeView {

    constructor(scroller, handlers) {
        this.scroller = scroller;
        this.handlers = handlers;
        this.canvas   = document.createElement("canvas");
        this.spacer   = document.createElement("div");
        this.ctx      = this.canvas.getContext("2d");
        this.model    = null;
        this.rowH     = 14;
        this.hover    = null;
        this.press    = null;
        this.box      = null;
        this.cut      = null;
        this.colors   = {};

        this.canvas.className = "tree-canvas";
        this.spacer.className = "tree-spacer";
        scroller.append(this.canvas, this.spacer);

        scroller.addEventListener("scroll", () => this.render());
        new ResizeObserver(() => this.resize()).observe(scroller);

        this.canvas.addEventListener("mousemove",  (e) => this.onMove(e));
        this.canvas.addEventListener("mouseleave", () => { if (!this.press) this.setHover(null); });
        this.canvas.addEventListener("mousedown",  (e) => this.onDown(e));
        this.canvas.addEventListener("dblclick",   (e) => this.onDouble(e));
        window.addEventListener("mousemove",       (e) => { if (this.press) this.onMove(e); });
        window.addEventListener("mouseup",         (e) => this.onUp(e));
        this.canvas.addEventListener("wheel",      (e) => this.onWheel(e), { passive : false });
    }

    //--------------------------------------------------------------------------
    // model: {tree, rowLabel(unit), strips:[{title, active, color(unit)}],
    //         branchColor(node), selected(unit), armLabels:[{node, text, color}],
    //         xlim:[lo, hi|null], cutMode, refCut:{height, label}|null}
    setModel(model) {
        this.model = model;
        this.measure();
        this.resize();
    }

    refreshColors() {
        for (const key of ["surface", "surface-2", "ink", "ink-2", "ink-3", "line", "accent",
                           "accent-soft", "hover-soft", "tree-ink", "mixed"]) {
            this.colors[key] = cssVar(`--${key}`);
        }
    }

    fitRows() {
        if (!this.model) return;
        const m     = this.model.tree.m;
        const avail = this.scroller.clientHeight - HEAD - PAD;
        this.rowH   = Math.max(4, Math.min(20, Math.floor(avail / Math.max(m, 1))));
        this.measure();
        this.resize();
    }

    setRowHeight(h) {
        this.rowH = Math.max(3, Math.min(32, h));
        this.measure();
        this.resize();
    }

    //--------------------------------------------------------------------------
    measure() {
        if (!this.model) return;
        const ctx  = this.ctx;
        ctx.font   = this.font();
        let width  = 40;
        const m    = this.model.tree.m;
        const step = Math.max(1, Math.floor(m / 400));
        for (let u = 0; u < m; u += step) {
            width = Math.max(width, ctx.measureText(this.model.rowLabel(u)).width);
        }
        this.labelW = Math.min(width + 12, 340);
    }

    font() {
        const size = Math.max(9, Math.min(12, this.rowH - 2));
        return `${size}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
    }

    resize() {
        const dpr = window.devicePixelRatio || 1;
        const w   = this.scroller.clientWidth;
        const h   = this.scroller.clientHeight;
        this.W    = w;
        this.H    = h;
        this.canvas.width        = Math.round(w * dpr);
        this.canvas.height       = Math.round(h * dpr);
        this.canvas.style.width  = `${w}px`;
        this.canvas.style.height = `${h}px`;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const content = this.model ? HEAD + this.model.tree.m * this.rowH + PAD : h;
        this.spacer.style.height = `${Math.max(0, content - h)}px`;
        this.render();
    }

    //--------------------------------------------------------------------------
    geometry() {
        const strips  = this.model.strips.length;
        const stripsW = strips ? strips * (STRIP + STRIP_GAP) + 8 : 0;
        const treeW   = Math.max(120, this.W - 2 * PAD - stripsW - this.labelW - 12);
        const treeX0  = PAD;
        const treeX1  = PAD + treeW;
        const stripX  = treeX1 + 12;
        const labelX  = stripX + stripsW + (strips ? 0 : 6);
        return { treeX0, treeX1, treeW, stripX, labelX };
    }

    range() {
        const max = this.model.tree.maxHeight;
        const [a, b] = this.model.xlim || [0, null];
        const lo = Number.isFinite(a) ? a : 0;
        const hi = Number.isFinite(b) && b > lo ? b : Math.max(max * 1.02, lo + 1e-6);
        return [lo, hi];
    }

    X(h) {
        const g        = this.geometry();
        const [lo, hi] = this.range();
        return g.treeX1 - g.treeW * (h - lo) / (hi - lo);
    }

    heightAt(x) {
        const g        = this.geometry();
        const [lo, hi] = this.range();
        return lo + (g.treeX1 - x) / g.treeW * (hi - lo);
    }

    rowY(row) {
        return HEAD + row * this.rowH + this.rowH / 2 - this.scroller.scrollTop;
    }

    rowAt(y, clamp = false) {
        let row = Math.floor((y + this.scroller.scrollTop - HEAD) / this.rowH);
        if (clamp) row = Math.max(0, Math.min(this.model.tree.m - 1, row));
        return row >= 0 && row < this.model.tree.m ? row : null;
    }

    nodeHeight(node) {
        return node < this.model.tree.m ? 0 : this.model.tree.height[node];
    }

    //--------------------------------------------------------------------------
    render() {
        const ctx = this.ctx;
        const c   = this.colors;
        if (!c.surface) this.refreshColors();

        ctx.fillStyle = c.surface;
        ctx.fillRect(0, 0, this.W, this.H);
        if (!this.model) return;

        const { tree, strips } = this.model;
        const g    = this.geometry();
        const rowH = this.rowH;
        const r0   = Math.max(0, Math.floor(this.scroller.scrollTop / rowH) - 1);
        const r1   = Math.min(tree.m - 1, Math.ceil((this.scroller.scrollTop + this.H - HEAD) / rowH) + 1);

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, HEAD, this.W, this.H - HEAD);
        ctx.clip();

        // Selected rows, hovered subtree
        for (let row = r0; row <= r1; row++) {
            if (this.model.selected(tree.order[row])) {
                ctx.fillStyle = c["accent-soft"];
                ctx.fillRect(g.treeX0, this.rowY(row) - rowH / 2, this.W - g.treeX0 - 4, rowH);
            }
        }
        if (this.hover?.node !== undefined && !this.box) {
            const node = this.hover.node;
            const top  = this.rowY(tree.first[node]) - rowH / 2;
            const bot  = this.rowY(tree.last[node]) + rowH / 2;
            ctx.fillStyle = c["hover-soft"];
            ctx.fillRect(Math.max(g.treeX0, this.X(this.nodeHeight(node)) - 4), top, this.W, bot - top);
        } else if (this.hover?.row !== undefined && !this.box) {
            ctx.fillStyle = c["hover-soft"];
            ctx.fillRect(g.treeX0, this.rowY(this.hover.row) - rowH / 2, this.W - g.treeX0 - 4, rowH);
        }

        this.renderBranches(g, r0, r1);
        this.renderStrips(g, r0, r1);

        // Labels
        if (rowH >= 8) {
            ctx.font         = this.font();
            ctx.textBaseline = "middle";
            for (let row = r0; row <= r1; row++) {
                const unit = tree.order[row];
                ctx.fillStyle = this.model.selected(unit) ? c.ink : c["ink-2"];
                ctx.fillText(this.model.rowLabel(unit), g.labelX, this.rowY(row) + 0.5);
            }
        }

        // Reference and working cuts
        const vline = (h, color, dash) => {
            const x = this.X(h);
            if (x < g.treeX0 || x > g.treeX1) return;
            ctx.strokeStyle = color;
            ctx.lineWidth   = 1.25;
            ctx.setLineDash(dash);
            ctx.beginPath();
            ctx.moveTo(x, HEAD);
            ctx.lineTo(x, this.H);
            ctx.stroke();
            ctx.setLineDash([]);
        };
        if (this.model.refCut) vline(this.model.refCut.height, c["ink-3"], [2, 3]);
        if (this.model.cutMode && this.cut !== null) vline(this.cut, c.accent, [5, 4]);

        // Drag box
        if (this.box) {
            const y0 = this.box.y0 - this.scroller.scrollTop + this.box.top0;
            const x  = Math.min(this.box.x0, this.box.x1), y = Math.min(y0, this.box.y1);
            ctx.fillStyle   = c["accent-soft"];
            ctx.strokeStyle = c.accent;
            ctx.lineWidth   = 1;
            ctx.fillRect(x, y, Math.abs(this.box.x1 - this.box.x0), Math.abs(this.box.y1 - y0));
            ctx.strokeRect(x + 0.5, y + 0.5, Math.abs(this.box.x1 - this.box.x0), Math.abs(this.box.y1 - y0));
        }
        ctx.restore();

        this.renderHeader(g);
    }

    renderBranches(g, r0, r1) {
        const ctx  = this.ctx;
        const c    = this.colors;
        const tree = this.model.tree;
        const clampX = (x) => Math.max(g.treeX0, Math.min(g.treeX1, x));

        const hoverNode = this.hover?.node;
        const inHover   = (node) => hoverNode !== undefined &&
                                    tree.first[node] >= tree.first[hoverNode] &&
                                    tree.last[node]  <= tree.last[hoverNode];

        ctx.save();
        ctx.beginPath();
        ctx.rect(g.treeX0 - 2, HEAD, g.treeW + 4, this.H - HEAD);
        ctx.clip();
        ctx.lineCap = "round";

        for (let node = tree.m; node < 2 * tree.m - 1; node++) {
            if (tree.last[node] < r0 || tree.first[node] > r1) continue;
            const x    = this.X(tree.height[node]);
            const kids = [tree.left[node], tree.right[node]];
            const wide = inHover(node);
            if (x > g.treeX1 + 1) continue;

            ctx.lineWidth   = wide ? 2.25 : 1.25;
            ctx.strokeStyle = this.model.branchColor(node) || c["tree-ink"];
            if (x >= g.treeX0 - 1) {
                ctx.beginPath();
                ctx.moveTo(x, this.rowY(tree.y[kids[0]]));
                ctx.lineTo(x, this.rowY(tree.y[kids[1]]));
                ctx.stroke();
            }
            for (const kid of kids) {
                ctx.strokeStyle = this.model.branchColor(kid) || c["tree-ink"];
                ctx.beginPath();
                ctx.moveTo(clampX(x), this.rowY(tree.y[kid]));
                ctx.lineTo(clampX(this.X(this.nodeHeight(kid))), this.rowY(tree.y[kid]));
                ctx.stroke();
            }
        }

        // Annotation labels on the arms: one part per meta-annotation shown
        const labels = this.model.armLabels || [];
        if (labels.length && this.rowH >= 3) {
            ctx.font         = "600 11px system-ui, sans-serif";
            ctx.textBaseline = "bottom";
            const sep = ctx.measureText("  ·  ").width;
            for (const { node, parent, parts } of labels) {
                if (tree.last[node] < r0 || tree.first[node] > r1) continue;
                const widths = parts.map(part => ctx.measureText(part.text).width);
                const w      = widths.reduce((a, b) => a + b, 0) + sep * (parts.length - 1) + 8;
                const xa     = clampX(parent === null ? g.treeX0 : this.X(tree.height[parent]));
                const xb     = clampX(this.X(this.nodeHeight(node)));
                const y      = this.rowY(tree.y[node]);
                let x        = Math.max(g.treeX0, Math.min(xa + 3, xb - w));

                ctx.fillStyle   = c.surface;
                ctx.globalAlpha = 0.85;
                ctx.fillRect(x - 1, y - 14, w, 13);
                ctx.globalAlpha = 1;
                x += 3;
                parts.forEach((part, k) => {
                    if (k) {
                        ctx.fillStyle = c["ink-3"];
                        ctx.fillText("  ·  ", x, y - 2);
                        x += sep;
                    }
                    ctx.fillStyle = part.color;
                    ctx.fillText(part.text, x, y - 2);
                    x += widths[k];
                });
            }
        }
        ctx.restore();
    }

    renderStrips(g, r0, r1) {
        const ctx  = this.ctx;
        const c    = this.colors;
        const tree = this.model.tree;
        const rowH = this.rowH;
        const gap  = rowH >= 7 ? 1 : 0;

        this.model.strips.forEach((strip, s) => {
            const x = g.stripX + s * (STRIP + STRIP_GAP);
            for (let row = r0; row <= r1; row++) {
                const color = strip.color(tree.order[row]);
                const y     = this.rowY(row) - rowH / 2 + gap / 2;
                if (color === "mixed") {
                    ctx.fillStyle = c.mixed;
                    ctx.fillRect(x, y, STRIP, rowH - gap);
                    ctx.strokeStyle = c.surface;
                    ctx.lineWidth   = 1;
                    ctx.beginPath();
                    ctx.moveTo(x, y + rowH - gap);
                    ctx.lineTo(x + STRIP, y);
                    ctx.stroke();
                } else {
                    ctx.fillStyle = color || c["surface-2"];
                    ctx.fillRect(x, y, STRIP, rowH - gap);
                }
            }
        });
    }

    //--------------------------------------------------------------------------
    renderHeader(g) {
        const ctx = this.ctx;
        const c   = this.colors;

        ctx.fillStyle = c.surface;
        ctx.fillRect(0, 0, this.W, HEAD);
        ctx.strokeStyle = c.line;
        ctx.lineWidth   = 1;
        ctx.beginPath();
        ctx.moveTo(0, HEAD - 0.5);
        ctx.lineTo(this.W, HEAD - 0.5);
        ctx.stroke();

        // Distance axis
        const [lo, hi] = this.range();
        const ticks    = niceTicks(lo, hi, Math.max(2, Math.floor(g.treeW / 80)));
        ctx.font         = "11px system-ui, sans-serif";
        ctx.textAlign    = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillStyle    = c["ink-3"];
        ctx.fillRect(g.treeX0, HEAD - 8, g.treeW, 1);
        for (const t of ticks) {
            const x = this.X(t);
            if (x < g.treeX0 - 1 || x > g.treeX1 + 1) continue;
            ctx.fillText(formatTick(t), x, HEAD - 14);
            ctx.fillRect(x - 0.5, HEAD - 11, 1, 4);
        }

        ctx.textAlign = "left";
        ctx.fillStyle = c["ink-2"];
        ctx.font      = "600 11px system-ui, sans-serif";
        ctx.fillText(this.model.axisTitle || "distance", g.treeX0, 18);
        ctx.font      = "11px system-ui, sans-serif";
        ctx.fillStyle = c["ink-3"];
        ctx.fillText("Shift + scroll to zoom · double-click to reset", g.treeX0, 33);

        const flag = (h, text, color, y) => {
            const x = this.X(h);
            if (x < g.treeX0 || x > g.treeX1) return;
            ctx.fillStyle = color;
            ctx.textAlign = "center";
            ctx.fillText(text, Math.min(Math.max(x, g.treeX0 + 40), g.treeX1 - 30), y);
            ctx.textAlign = "left";
        };
        ctx.font = "600 11px system-ui, sans-serif";
        if (this.model.refCut) flag(this.model.refCut.height, this.model.refCut.label, c["ink-3"], 52);
        if (this.model.cutMode && this.cut !== null) flag(this.cut, `cut ${formatTick(this.cut)}`, c.accent, 66);

        // Column titles, rotated
        this.model.strips.forEach((strip, s) => {
            const x = g.stripX + s * (STRIP + STRIP_GAP) + STRIP / 2 + 4;
            ctx.save();
            ctx.translate(x, HEAD - 8);
            ctx.rotate(-Math.PI / 2);
            ctx.fillStyle = strip.active ? c.ink : c["ink-2"];
            ctx.font      = strip.active ? "700 11px system-ui, sans-serif" : "500 11px system-ui, sans-serif";
            ctx.fillText(clip(strip.title, 13), 0, 0);
            ctx.restore();
        });

        ctx.fillStyle = c["ink-2"];
        ctx.font      = "500 11px system-ui, sans-serif";
        ctx.fillText(this.model.labelTitle || "id", g.labelX, HEAD - 14);
    }

    //--------------------------------------------------------------------------
    hitNode(x, y) {
        const tree = this.model.tree;
        const g    = this.geometry();
        let best   = null;
        let bestD  = HIT;

        for (let node = tree.m; node < 2 * tree.m - 1; node++) {
            const xn  = Math.max(g.treeX0, this.X(tree.height[node]));
            const ya  = this.rowY(tree.y[tree.left[node]]);
            const yb  = this.rowY(tree.y[tree.right[node]]);
            const top = Math.min(ya, yb), bottom = Math.max(ya, yb);

            if (y >= top - 2 && y <= bottom + 2) {
                const d = Math.abs(x - xn);
                if (d < bestD) { bestD = d; best = node; }
            }
            for (const kid of [tree.left[node], tree.right[node]]) {
                const yk = this.rowY(tree.y[kid]);
                const xk = Math.min(g.treeX1, this.X(this.nodeHeight(kid)));
                if (x >= xn - 2 && x <= xk + 2) {
                    const d = Math.abs(y - yk);
                    if (d < bestD) { bestD = d; best = kid; }
                }
            }
        }
        return best;
    }

    zone(x, y) {
        if (y < HEAD) return "head";
        return x < this.geometry().treeX1 + 6 ? "tree" : "rows";
    }

    //--------------------------------------------------------------------------
    onMove(e) {
        if (!this.model) return;
        const { x, y } = this.local(e);

        if (this.press?.kind === "cut") {
            this.cut = Math.max(0, this.heightAt(x));
            this.handlers.onCut?.(this.cut);
            this.render();
            return;
        }
        if (this.press) {
            const moved = Math.abs(x - this.press.x) + Math.abs(y - this.press.y) > DRAG;
            if (moved || this.box) {
                if (!this.box) this.box = { x0 : this.press.x, y0 : this.press.y, top0 : this.press.top, x1 : x, y1 : y };
                this.box.x1 = x;
                this.box.y1 = y;
                const a = this.rowAt(this.press.y - this.scroller.scrollTop + this.press.top, true);
                const b = this.rowAt(y, true);
                this.handlers.onRowsPreview?.(a, b, this.press.additive);
                this.autoScroll(y);
                this.render();
            }
            return;
        }

        if (y < HEAD) { this.setHover(null); this.canvas.style.cursor = "ew-resize"; return; }
        if (this.zone(x, y) === "tree" && !this.model.cutMode) {
            const node = this.hitNode(x, y);
            if (node !== null) { this.setHover({ node }, e); return; }
        }
        const row = this.rowAt(y);
        this.setHover(row === null ? null : { row, unit : this.model.tree.order[row] }, e);
    }

    autoScroll(y) {
        if (y > this.H - 20)      this.scroller.scrollTop += 12;
        else if (y < HEAD + 10)   this.scroller.scrollTop -= 12;
    }

    setHover(hover, e = null) {
        const same = JSON.stringify(hover) === JSON.stringify(this.hover);
        this.hover = hover;
        this.canvas.style.cursor = hover?.node !== undefined ? "pointer" :
                                   this.model?.cutMode ? "col-resize" : "crosshair";
        this.handlers.onHover?.(hover, e);
        if (!same) this.render();
    }

    onDown(e) {
        if (!this.model || e.button !== 0) return;
        const { x, y } = this.local(e);
        if (y < HEAD) return;
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;

        if (this.model.cutMode && this.zone(x, y) === "tree") {
            this.press = { kind : "cut" };
            this.cut   = Math.max(0, this.heightAt(x));
            this.handlers.onCut?.(this.cut);
            this.render();
            return;
        }
        const node = this.zone(x, y) === "tree" ? this.hitNode(x, y) : null;
        const row  = this.zone(x, y) === "rows" ? this.rowAt(y) : null;
        this.press = { x, y, top : this.scroller.scrollTop, additive, node, row };
        this.setHover(null);
        e.preventDefault();
    }

    onUp(e) {
        const press = this.press;
        this.press  = null;
        if (!press) return;
        if (press.kind === "cut") return;

        if (this.box) {
            const a = this.rowAt(press.y - this.scroller.scrollTop + press.top, true);
            const b = this.rowAt(this.box.y1, true);
            this.box = null;
            this.handlers.onSelectRows(a, b, press.additive);
            this.render();
            return;
        }
        if (press.node !== null)      this.handlers.onSelectNode(press.node, press.additive);
        else if (press.row !== null)  this.handlers.onSelectRows(press.row, press.row, press.additive);
        else if (!press.additive)     this.handlers.onClear();
    }

    onDouble(e) {
        if (!this.model) return;
        const { x, y } = this.local(e);
        if (y < HEAD) { this.handlers.onXlim?.(null); return; }
        let node = this.zone(x, y) === "tree" ? this.hitNode(x, y) : null;
        if (node === null) {
            const row = this.rowAt(y);
            if (row === null) return;
            node = this.model.tree.order[row];
        }
        this.handlers.onArm?.(node, e.clientX, e.clientY);
    }

    onWheel(e) {
        if (!this.model) return;
        const { x, y } = this.local(e);

        // Distance axis zoom
        if (e.shiftKey || (y < HEAD && !e.ctrlKey)) {
            e.preventDefault();
            const delta    = e.deltaY || e.deltaX;
            const [lo, hi] = this.range();
            const at       = Math.min(Math.max(this.heightAt(x), lo), hi);
            const f        = delta > 0 ? 1.15 : 1 / 1.15;
            let nlo = Math.max(0, at - (at - lo) * f);
            let nhi = at + (hi - at) * f;
            if (nhi - nlo < 1e-4) return;
            this.handlers.onXlim?.([nlo, nhi]);
            return;
        }

        // Row height
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const anchor = (y + this.scroller.scrollTop - HEAD) / this.rowH;
            this.setRowHeight(this.rowH * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
            this.scroller.scrollTop = anchor * this.rowH + HEAD - y;
            this.handlers.onZoom?.(this.rowH);
        }
    }

    local(e) {
        const rect = this.canvas.getBoundingClientRect();
        return { x : e.clientX - rect.left, y : e.clientY - rect.top };
    }

    scrollToRow(row) {
        const y   = HEAD + row * this.rowH;
        const top = this.scroller.scrollTop;
        if (y < top + HEAD || y > top + this.H - 2 * this.rowH) {
            this.scroller.scrollTop = Math.max(0, y - this.H / 2);
        }
    }
}


//------------------------------------------------------------------------------
export function niceTicks(lo, hi, count) {
    const span = hi - lo || 1;
    const raw  = span / count;
    const mag  = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => span / s <= count) || 10 * mag;
    const out  = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(+t.toFixed(10));
    return out;
}

export function formatTick(t) {
    return Math.abs(t) >= 10 ? t.toFixed(0) : Math.abs(t) >= 1 ? t.toFixed(2).replace(/0$/, "") : t.toFixed(2);
}

function clip(text, max) {
    return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
