// Annotation Bench - the page: dataset, tree settings, meta-annotations and
// their annotations, selection, the 3D view, autosave, import and export.

import { SYMMETRY, COMBINE, LINKAGE, LEAF_ORDER, GROUP_DISTANCE,
         buildDistance, buildUnits, unitDistance, linkage, layoutTree, cutTree } from "./cluster.js";
import { Annotations, sessionSource, tableSource, parseCSV, toCSV, naturalCompare } from "./annotations.js";
import { readDataset, sniffTable, parseSWC, readMesh, readParquetTable, writeParquetTable } from "./data.js";
import { TreeView, formatTick } from "./treeview.js";
import { buildFigure, toSVG, toPDF } from "./figure.js";
import { valueColor, slotColor } from "./palette.js";

//------------------------------------------------------------------------------
const $        = (id) => document.getElementById(id);
const MIXED    = "\u0000mixed";
const MESH_EXT = ["bin", "stl", "obj", "ply"];
const EXAMPLE  = { path : "example/DALcl12v.h5", meshes : ["example/Neuropil.bin"] };

const DEFAULTS = { symmetry : "min", combine : "mean", linkage : "ward", leafOrder : "ascending",
                   group : "", groupDistance : "mean", label : "id", xlim : [0, null] };

const state = {
    mode         : "web",
    dataset      : null,
    datasetPath  : null,
    dirty        : false,
    exportedAt   : null,
    ann          : new Annotations(),
    active       : null,
    hidden       : new Set(),
    shownMeta    : new Set(),
    selection    : new Set(),
    preview      : null,
    settings     : structuredClone(DEFAULTS),
    D            : null,
    Dkey         : null,
    units        : [],
    tree         : null,
    unitOf       : null,
    parentOf     : null,
    unitValues   : new Map(),
    nodeValues   : null,
    cutMode      : false,
    cut          : null,
    viewer       : null,
    meshes       : new Map(),
    onlySelected : false,
    armLabels    : localStorage.getItem("ab:arm-labels") || "active",
    armNode      : null,
    matches      : new Set(),
};

const theme = () => document.documentElement.dataset.theme;
const ext   = (name) => name.toLowerCase().split(".").pop();


//------------------------------------------------------------------------------
// Small helpers
//------------------------------------------------------------------------------
function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === "class")                 el.className = v;
        else if (k.startsWith("on"))       el.addEventListener(k.slice(2), v);
        else if (v === true)               el.setAttribute(k, "");
        else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of children.flat()) {
        if (c === null || c === undefined || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}


function icon(path) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    el.setAttribute("viewBox", "0 0 20 20");
    el.innerHTML = path;
    return el;
}

const ICONS = {
    eye    : '<path d="M1.5 10S4.5 4.5 10 4.5 18.5 10 18.5 10 15.5 15.5 10 15.5 1.5 10 1.5 10Z"/><circle cx="10" cy="10" r="2.5"/>',
    eyeOff : '<path d="M3 3l14 14M8.2 5a8 8 0 0 1 1.8-.5c5.5 0 8.5 5.5 8.5 5.5a14 14 0 0 1-2.2 2.8M5.2 6.6A13.6 13.6 0 0 0 1.5 10s3 5.5 8.5 5.5a7.6 7.6 0 0 0 3.4-.8"/>',
    trash  : '<path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6"/>',
    target : '<circle cx="10" cy="10" r="6"/><circle cx="10" cy="10" r="1.5"/>',
    up     : '<path d="m5 12 5-5 5 5"/>',
    pencil : '<path d="M12.5 4.5l3 3L7 17H4v-3zM11 6l3 3"/>',
};


let toastTimer = null;

function toast(message, ms = 2600) {
    const el = $("toast");
    el.textContent = message;
    el.hidden      = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}


function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url  = URL.createObjectURL(blob);
    const a    = h("a", { href : url, download : name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}


function stamp() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
}


function fillSelect(select, options, value) {
    select.replaceChildren(...Object.entries(options).map(([k, label]) => h("option", { value : k }, label)));
    if (value !== undefined && value in options) select.value = value;
}


//------------------------------------------------------------------------------
// Tree
//------------------------------------------------------------------------------
const view = new TreeView($("tree"), {
    onSelectNode  : (node, additive) => selectUnits(unitsUnder(node), additive),
    onSelectRows  : (a, b, additive) => {
        state.preview  = null;
        const [lo, hi] = a < b ? [a, b] : [b, a];
        selectUnits(state.tree.order.slice(lo, hi + 1), additive);
    },
    onRowsPreview : (a, b) => {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        state.preview  = new Set(state.tree.order.slice(lo, hi + 1));
    },
    onClear       : () => setSelection(new Set()),
    onHover       : (hover, e) => showHover(hover, e),
    onCut         : (t) => { state.cut = t; updateCutInfo(); },
    onZoom        : (rowH) => { $("row-height").value = Math.round(rowH); },
    onXlim        : (xlim) => setXlim(xlim || [0, null]),
    onArm         : (node, x, y) => openArm(node, x, y),
});


function unitsUnder(node) {
    const tree = state.tree;
    return tree.order.slice(tree.first[node], tree.last[node] + 1);
}


function neuronsOf(units) {
    const out = [];
    for (const u of units) out.push(...state.units[u].members);
    return out;
}


//------------------------------------------------------------------------------
function recompute({ keepScroll = true } = {}) {
    const ds = state.dataset;
    if (!ds) return;
    const t0 = performance.now();
    const s  = state.settings;

    const dkey = `${s.symmetry}|${s.combine}`;
    if (state.Dkey !== dkey) {
        state.D    = buildDistance(ds, s.symmetry, s.combine);
        state.Dkey = dkey;
    }

    const groupField = s.group && state.ann.field(s.group) ? s.group : "";
    const before     = state.units.length;
    state.units      = buildUnits(ds.n, groupField ? (i) => state.ann.get(groupField, ds.ids[i]) : null);
    const m          = state.units.length;
    const Du         = unitDistance(state.D, ds.n, state.units, s.groupDistance);
    const Z          = linkage(Du, m, s.linkage);
    state.tree       = layoutTree(Z, m, s.leafOrder);
    state.unitOf     = new Int32Array(ds.n);
    state.units.forEach((u, k) => u.members.forEach(i => { state.unitOf[i] = k; }));

    state.parentOf = new Int32Array(2 * m - 1).fill(-1);
    for (let node = m; node < 2 * m - 1; node++) {
        state.parentOf[state.tree.left[node]]  = node;
        state.parentOf[state.tree.right[node]] = node;
    }

    const ms   = performance.now() - t0;
    const note = $("cluster-note");
    note.className = "note";
    if (groupField && s.linkage === "ward") {
        note.textContent = "Ward expects distances between points; with grouped leaves, average or complete linkage reads more safely.";
        note.className   = "note warn";
    } else {
        note.textContent = `${m} leaves${groupField ? ` (${ds.n} neurons)` : ""} · ${ms < 1 ? "<1" : Math.round(ms)} ms`;
    }

    const scroll = $("tree").scrollTop;
    refreshValues();
    pushModel();
    if (keepScroll && before === m) {
        $("tree").scrollTop = scroll;
    } else {
        view.fitRows();
        $("row-height").value = Math.round(view.rowH);
    }
    if (state.cutMode) updateCutInfo();
}


//------------------------------------------------------------------------------
// Per unit, the value of every column (null, a value or MIXED); per node, the
// active meta-annotation when the whole branch agrees.
function refreshValues() {
    const ds = state.dataset;
    if (!ds || !state.tree) return;
    state.unitValues = new Map();

    const columns = [...state.ann.fields.map(f => ["field", f.name]),
                     ...[...state.shownMeta].map(c => ["meta", c])];

    for (const [kind, name] of columns) {
        const values = state.units.map(u => {
            let v = undefined;
            for (const i of u.members) {
                const x = kind === "field" ? state.ann.get(name, ds.ids[i]) : (ds.meta[name]?.[i] || null);
                if (v === undefined) v = x;
                else if (v !== x) return MIXED;
            }
            return v ?? null;
        });
        state.unitValues.set(`${kind}:${name}`, values);
    }

    const tree = state.tree;
    state.nodeValuesBy = new Map();
    for (const f of state.ann.fields) {
        const uv = state.unitValues.get(`field:${f.name}`);
        const nv = new Array(2 * tree.m - 1).fill(null);
        for (let u = 0; u < tree.m; u++) nv[u] = uv[u];
        for (let node = tree.m; node < 2 * tree.m - 1; node++) {
            const a = nv[tree.left[node]], b = nv[tree.right[node]];
            nv[node] = a !== null && a !== MIXED && a === b ? a : MIXED;
        }
        state.nodeValuesBy.set(f.name, nv);
    }
    state.nodeValues = state.nodeValuesBy.get(state.active) || new Array(2 * tree.m - 1).fill(null);
}


//------------------------------------------------------------------------------
const metaColors = new Map();

function metaColor(column, value) {
    if (!metaColors.has(column)) {
        const values = [...new Set(state.dataset.meta[column])].filter(Boolean).sort(naturalCompare);
        metaColors.set(column, new Map(values.map((v, k) => [v, k])));
    }
    const slot = metaColors.get(column).get(value);
    return slot === undefined ? null : slotColor(slot);
}


function fieldColor(field, value) {
    if (value === null || value === undefined) return null;
    if (value === MIXED) return "mixed";
    return valueColor(state.ann.value(field, value));
}


// One label per annotated branch: the highest arm where the annotation holds.
// "active" labels the meta-annotation being worked on; "all" every one whose
// strip is shown, so each level sits on its own branches; where two levels
// share a branch the label lists both, in strip order.
function armLabels() {
    const tree = state.tree;
    if (state.armLabels === "off" || !state.nodeValuesBy) return [];
    const fields = state.armLabels === "all"
                 ? state.ann.fields.filter(f => f.name === state.active || !state.hidden.has(f.name)).map(f => f.name)
                 : state.active ? [state.active] : [];
    const grouped = state.units.some(u => u.label !== null);
    const byNode  = new Map();

    for (const field of fields) {
        const nv = state.nodeValuesBy.get(field);
        if (!nv) continue;
        for (let node = 0; node < 2 * tree.m - 1; node++) {
            const v = nv[node];
            if (v === null || v === MIXED) continue;
            if (node < tree.m && !grouped && tree.m > 1) continue;
            const parent = state.parentOf[node];
            if (parent >= 0 && nv[parent] === v) continue;
            if (!byNode.has(node)) byNode.set(node, { node, parent : parent >= 0 ? parent : null, parts : [] });
            byNode.get(node).parts.push({ text : v, color : fieldColor(field, v), field });
        }
    }
    return [...byNode.values()];
}


function referenceCut() {
    const ds = state.dataset;
    const d  = ds?.display || {};
    const s  = state.settings;
    if (!Number.isFinite(d.cut) || s.group) return null;
    const same = (d.symmetry === undefined || d.symmetry === s.symmetry || ds.kind === "distance") &&
                 (d.combine  === undefined || d.combine  === s.combine) &&
                 (d.linkage  === undefined || d.linkage  === s.linkage);
    return same ? { height : d.cut, label : `typing cut ${formatTick(d.cut)}` } : null;
}


function stripModels() {
    const strips = [];
    for (const f of state.ann.fields) {
        if (state.hidden.has(f.name)) continue;
        const values = state.unitValues.get(`field:${f.name}`);
        strips.push({ title : f.name, active : f.name === state.active,
                      color : (u) => fieldColor(f.name, values[u]) });
    }
    for (const c of state.shownMeta) {
        const values = state.unitValues.get(`meta:${c}`);
        strips.push({ title : c,
                      color : (u) => values[u] === MIXED ? "mixed" : values[u] ? metaColor(c, values[u]) : null });
    }
    return strips;
}


function pushModel() {
    const ds = state.dataset;
    if (!ds || !state.tree) return;

    const strips = stripModels();
    const label  = state.settings.label;
    view.setModel({
        tree        : state.tree,
        strips,
        xlim        : state.settings.xlim,
        cutMode     : state.cutMode,
        refCut      : referenceCut(),
        armLabels   : armLabels(),
        axisTitle   : ds.kind === "scores" ? "distance  (1 − score)" : "distance",
        labelTitle  : label === "id" ? "bodyId" : label.replace(/^(meta|field):/, ""),
        rowLabel    : (u) => unitLabel(u),
        branchColor : (node) => {
            const v = state.nodeValues?.[node];
            return v && v !== MIXED ? fieldColor(state.active, v) : null;
        },
        selected    : (u) => (state.preview && state.preview.has(u)) || isUnitSelected(u),
    });
}


function unitLabel(u) {
    const unit = state.units[u];
    const ds   = state.dataset;
    if (unit.label !== null) return `${unit.label}  (${unit.members.length})`;
    const i     = unit.members[0];
    const label = state.settings.label;
    if (label.startsWith("meta:"))  return ds.meta[label.slice(5)]?.[i] || ds.ids[i];
    if (label.startsWith("field:")) return state.ann.get(label.slice(6), ds.ids[i]) || "·";
    return ds.ids[i];
}


function isUnitSelected(u) {
    for (const i of state.units[u].members) if (state.selection.has(i)) return true;
    return false;
}


//------------------------------------------------------------------------------
// Distance axis
//------------------------------------------------------------------------------
function setXlim(xlim) {
    state.settings.xlim = xlim;
    $("xlim-lo").value  = Number.isFinite(xlim[0]) && xlim[0] > 0 ? +xlim[0].toFixed(3) : "";
    $("xlim-hi").value  = Number.isFinite(xlim[1]) ? +xlim[1].toFixed(3) : "";
    pushModel();
}


function trimXlim() {
    const tree = state.tree;
    if (!tree || tree.m < 2) return;
    let first = Infinity;
    for (let node = tree.m; node < 2 * tree.m - 1; node++) first = Math.min(first, tree.height[node]);
    const span = tree.maxHeight - first;
    const lo   = Math.max(0, Math.floor((first - 0.12 * span) * 20) / 20);
    setXlim([lo, null]);
}


//------------------------------------------------------------------------------
// Selection
//------------------------------------------------------------------------------
function selectUnits(units, additive) {
    const neurons = neuronsOf(units);
    let next;
    if (additive) {
        next = new Set(state.selection);
        const all = neurons.every(i => next.has(i));
        for (const i of neurons) all ? next.delete(i) : next.add(i);
    } else {
        next = new Set(neurons);
    }
    setSelection(next);
}


function setSelection(selection) {
    state.selection  = selection;
    state.preview    = null;
    const chip       = $("selection-chip");
    chip.hidden      = selection.size === 0;
    chip.textContent = `${selection.size} selected  ✕`;
    view.render();
    renderDetails();
    paintViewer();
}


function idsOf(indices) {
    return [...indices].sort((a, b) => a - b).map(i => state.dataset.ids[i]);
}


//------------------------------------------------------------------------------
// Annotating
//------------------------------------------------------------------------------
function assignTo(indices, valueName) {
    if (!state.dataset) return;
    if (!state.active) {
        toast("Create a meta-annotation first");
        $("new-field-input").focus();
        return;
    }
    if (!indices || !indices.size) {
        if (valueName !== null) state.ann.addValue(state.active, valueName);
        toast("Select a branch (click or drag), then pick the annotation");
        return;
    }
    const ids = idsOf(indices);
    if (valueName !== null && !state.ann.value(state.active, valueName)) state.ann.addValue(state.active, valueName, null, true);
    state.ann.assign(state.active, ids, valueName);
    state.ann.changed("labels", state.active);
    toast(valueName === null ? `Removed ${state.active} from ${ids.length} neurons`
                             : `${ids.length} neurons → ${state.active}: ${valueName}`);
}

const assignValue = (valueName) => assignTo(state.selection, valueName);


function selectByValue(field, value) {
    const ds  = state.dataset;
    const sel = new Set();
    ds.ids.forEach((id, i) => { if (state.ann.get(field, id) === value) sel.add(i); });
    setSelection(sel);
    if (sel.size && state.tree) view.scrollToRow(Math.min(...[...sel].map(i => state.tree.rowOf[state.unitOf[i]])));
}


function createField(name) {
    name = name.trim();
    if (!name || !state.dataset) return null;
    state.active = state.ann.field(name) ? name : state.ann.addField(name, true);
    state.ann.changed("fields");
    return state.active;
}


//------------------------------------------------------------------------------
// Annotating a branch from the tree (double-click)
//------------------------------------------------------------------------------
function openArm(node, x, y) {
    const neurons = neuronsOf(unitsUnder(node));
    setSelection(new Set(neurons));
    state.armNode = new Set(neurons);

    const pop   = $("arm-pop");
    const field = state.active ? state.ann.field(state.active) : null;
    $("arm-pop-title").textContent = `Annotate ${neurons.length} neuron${neurons.length === 1 ? "" : "s"}`;
    $("arm-pop-sub").textContent   = field ? `in ${field.name}` : "Name a meta-annotation first";
    $("arm-pop-field").hidden      = !!field;
    $("arm-pop-field").value       = "";
    $("arm-pop-input").value       = "";
    $("arm-pop-clear").hidden      = !field;

    const chips = $("arm-pop-chips");
    chips.replaceChildren();
    if (field) {
        const counts = new Map();
        for (const i of neurons) {
            const v = state.ann.get(field.name, state.dataset.ids[i]);
            if (v !== null) counts.set(v, (counts.get(v) || 0) + 1);
        }
        field.values.forEach((v, k) => {
            chips.append(h("button", { type        : "button",
                                       "data-name" : v.name,
                                       title       : counts.has(v.name) ? `${counts.get(v.name)} here already` : "",
                                       onclick     : () => { assignTo(state.armNode, v.name); closeArm(); } },
                h("i", { style : `background:${valueColor(v)}` }), v.name,
                k < 9 ? h("kbd", {}, String(k + 1)) : null));
        });
    }

    pop.hidden = false;
    const w    = pop.offsetWidth;
    const hgt  = pop.offsetHeight;
    pop.style.left = `${Math.max(10, Math.min(x + 12, window.innerWidth - w - 10))}px`;
    pop.style.top  = `${Math.max(10, Math.min(y + 12, window.innerHeight - hgt - 10))}px`;
    (field ? $("arm-pop-input") : $("arm-pop-field")).focus();
    $("tooltip").hidden = true;
}


function closeArm() {
    $("arm-pop").hidden = true;
    state.armNode       = null;
}


//------------------------------------------------------------------------------
state.ann.onChange((kind) => {
    if (!state.dataset) return;
    if (state.active && !state.ann.field(state.active)) state.active = state.ann.fields[0]?.name || null;
    if (state.settings.group && !state.ann.field(state.settings.group)) state.settings.group = "";

    if (state.settings.group && kind !== "values") {
        recompute();
    } else {
        refreshValues();
        pushModel();
    }
    renderFields();
    renderValues();
    renderGroupOptions();
    renderLabelOptions();
    renderDetails();
    paintViewer();
    updateUndo();
    setDirty(true);
});


function updateUndo() {
    $("undo-btn").disabled = !state.ann.undoStack.length;
    $("redo-btn").disabled = !state.ann.redoStack.length;
}


//------------------------------------------------------------------------------
// Sidebar
//------------------------------------------------------------------------------
function renderFields() {
    const ds   = state.dataset;
    const list = $("fields");
    list.replaceChildren();
    $("new-field-input").disabled = !ds;
    if (!ds) return;

    if (!state.ann.fields.length) {
        list.append(h("p", { class : "note" }, "None yet. Name one above, at any level you like, then annotate branches of the tree."));
    }

    state.ann.fields.forEach((f, k) => {
        const count  = state.ann.labels.get(f.name).size;
        const hidden = state.hidden.has(f.name);
        const item   = h("div", { class : `item ${f.name === state.active ? "active" : ""}`,
                                  title : "Click to annotate in this meta-annotation; double-click to rename" },
            h("span", { class : "radio" }),
            h("span", { class : "name" }, f.name),
            h("span", { class : "count" }, `${count}/${ds.n}`),
            h("span", { class : "tools" },
                k > 0 ? h("button", { class   : "tool", title : "Move up (strip order)",
                                      onclick : (e) => { e.stopPropagation(); moveField(f.name, -1); } }, icon(ICONS.up)) : null,
                h("button", { class   : `tool ${hidden ? "off" : ""}`, title : hidden ? "Show strip" : "Hide strip",
                              onclick : (e) => {
                                  e.stopPropagation();
                                  hidden ? state.hidden.delete(f.name) : state.hidden.add(f.name);
                                  renderFields();
                                  pushModel();
                              } }, icon(hidden ? ICONS.eyeOff : ICONS.eye)),
                h("button", { class   : "tool", title : "Rename",
                              onclick : (e) => { e.stopPropagation(); renameField(item, f.name); } }, icon(ICONS.pencil)),
                h("button", { class   : "tool", title : "Delete",
                              onclick : (e) => {
                                  e.stopPropagation();
                                  if (confirm(`Delete the meta-annotation "${f.name}" and its ${count} annotations?`)) state.ann.removeField(f.name);
                              } }, icon(ICONS.trash))));

        item.addEventListener("click", () => {
            state.active = f.name;
            refreshValues();
            pushModel();
            renderFields();
            renderValues();
            renderDetails();
            paintViewer();
        });
        item.addEventListener("dblclick", () => renameField(item, f.name));
        list.append(item);
    });
}


function renameField(item, current) {
    inlineRename(item, current, (name) => {
        if (state.ann.field(name)) { toast(`There is already a meta-annotation called "${name}"`); renderFields(); return; }

        // The rest of the page points at the new name before the change is announced
        if (state.active === current) state.active = name;
        if (state.settings.group === current) state.settings.group = name;
        if (state.settings.label === `field:${current}`) state.settings.label = `field:${name}`;
        if (state.hidden.delete(current)) state.hidden.add(name);
        state.ann.renameField(current, name);
    });
}


function renameValue(item, field, current) {
    inlineRename(item, current, (name) => {
        const n = state.ann.counts(field).get(name) || 0;
        if (state.ann.value(field, name) && !confirm(`"${name}" already exists in ${field}. Merge "${current}" into it (${n} + ${state.ann.counts(field).get(current) || 0} neurons)?`)) {
            renderValues();
            return;
        }
        state.ann.renameValue(field, current, name);
    });
}


function moveField(name, offset) {
    const fields = state.ann.fields;
    const i      = fields.findIndex(f => f.name === name);
    const j      = i + offset;
    if (i < 0 || j < 0 || j >= fields.length) return;
    [fields[i], fields[j]] = [fields[j], fields[i]];
    state.ann.changed("fields");
}


function inlineRename(item, current, done) {
    const name  = item.querySelector(".name");
    const input = h("input", { class : "rename", type : "text", value : current });
    name.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = (commit) => {
        if (finished) return;
        finished = true;
        if (commit && input.value.trim() && input.value.trim() !== current) done(input.value.trim());
        else input.replaceWith(name);
    };
    input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter")  finish(true);
        if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("click", (e) => e.stopPropagation());
}


function renderValues() {
    const list  = $("values");
    const title = $("values-title");
    list.replaceChildren();

    const field = state.active ? state.ann.field(state.active) : null;
    title.replaceChildren("Annotations", field ? h("span", { class : "muted" }, ` · ${field.name}`) : "");
    $("new-value-input").disabled = !field;
    if (!state.dataset) return;
    if (!field) {
        list.append(h("p", { class : "note" }, "Pick or create a meta-annotation to see its annotations."));
        return;
    }

    const counts = state.ann.counts(field.name);
    field.values.forEach((v, k) => {
        const color  = valueColor(v);
        const picker = h("input", { type : "color", value : toHex(color), title : "Colour" });
        picker.addEventListener("click", (e) => e.stopPropagation());
        picker.addEventListener("input", (e) => state.ann.setColor(field.name, v.name, e.target.value));

        const item = h("div", { class : "item", title : "Click to give the selection this annotation" },
            h("span", { class : "key" }, k < 9 ? String(k + 1) : ""),
            h("span", { class : "swatch", style : `background:${color}` }, picker),
            h("span", { class : "name" }, v.name),
            h("span", { class : "count" }, counts.get(v.name) || 0),
            h("span", { class : "tools" },
                h("button", { class   : "tool", title : "Select these neurons",
                              onclick : (e) => { e.stopPropagation(); selectByValue(field.name, v.name); } }, icon(ICONS.target)),
                k > 0 ? h("button", { class   : "tool", title : "Move up",
                                      onclick : (e) => { e.stopPropagation(); state.ann.moveValue(field.name, v.name, -1); } }, icon(ICONS.up)) : null,
                h("button", { class   : "tool", title : "Rename (a name already used merges the two)",
                              onclick : (e) => { e.stopPropagation(); renameValue(item, field.name, v.name); } }, icon(ICONS.pencil)),
                h("button", { class   : "tool", title : "Delete (removes it from its neurons)",
                              onclick : (e) => {
                                  e.stopPropagation();
                                  const n = counts.get(v.name) || 0;
                                  if (!n || confirm(`Delete "${v.name}" and remove it from ${n} neurons?`)) state.ann.removeValue(field.name, v.name);
                              } }, icon(ICONS.trash))));

        item.addEventListener("click", () => assignValue(v.name));
        list.append(item);
    });

    const unlabelled = state.dataset.n - state.ann.labels.get(field.name).size;
    list.append(h("div", { class   : "item unlabelled", title : "Select the neurons without an annotation",
                           onclick : () => {
                               const sel = new Set();
                               state.dataset.ids.forEach((id, i) => { if (state.ann.get(field.name, id) === null) sel.add(i); });
                               setSelection(sel);
                           } },
        h("span", { class : "key" }, ""),
        h("span", { class : "swatch", style : "background:var(--surface-2)" }),
        h("span", { class : "name" }, "not annotated"),
        h("span", { class : "count" }, unlabelled)));
}


function toHex(color) {
    return /^#[0-9a-f]{6}$/i.test(color || "") ? color : "#888888";
}


function renderGroupOptions() {
    const options = { "" : "None (one leaf per neuron)" };
    for (const f of state.ann.fields) options[f.name] = f.name;
    fillSelect($("opt-group"), options, state.settings.group);
    $("row-group-distance").hidden = !state.settings.group;
}


function renderLabelOptions() {
    const ds = state.dataset;
    if (!ds) return;
    const options = { id : "bodyId" };
    for (const c of Object.keys(ds.meta)) options[`meta:${c}`] = c;
    for (const f of state.ann.fields) options[`field:${f.name}`] = f.name;
    if (!(state.settings.label in options)) state.settings.label = "id";
    fillSelect($("opt-label"), options, state.settings.label);
}


function renderColumns() {
    const ds   = state.dataset;
    const list = $("columns");
    list.replaceChildren();
    if (!ds) return;
    for (const c of Object.keys(ds.meta)) {
        const unique = new Set(ds.meta[c]).size;
        if (unique > 60 || unique < 2 || unique > 0.75 * ds.n) continue;
        const shown = state.shownMeta.has(c);
        const item  = h("div", { class : "item", title : "Show as a strip beside the leaves" },
            h("span", { class : "name" }, c),
            h("span", { class : "count" }, `${unique} values`),
            h("button", { class : `tool ${shown ? "" : "off"}` }, icon(shown ? ICONS.eye : ICONS.eyeOff)));
        item.addEventListener("click", () => {
            shown ? state.shownMeta.delete(c) : state.shownMeta.add(c);
            renderColumns();
            refreshValues();
            pushModel();
        });
        list.append(item);
    }
}


function renderSimilarity() {
    const ds = state.dataset;
    fillSelect($("opt-symmetry"),       SYMMETRY,       state.settings.symmetry);
    fillSelect($("opt-linkage"),        LINKAGE,        state.settings.linkage);
    fillSelect($("opt-order"),          LEAF_ORDER,     state.settings.leafOrder);
    fillSelect($("opt-group-distance"), GROUP_DISTANCE, state.settings.groupDistance);

    const sets    = ds?.scores ? Object.keys(ds.scores) : [];
    const options = {};
    if (sets.length > 1) Object.assign(options, COMBINE);
    for (const s of sets) options[s] = sets.length > 1 ? `${s.toUpperCase()} only` : s;
    if (!(state.settings.combine in options)) state.settings.combine = Object.keys(options)[0] || "mean";
    fillSelect($("opt-combine"), options, state.settings.combine);

    const mirrored = sets.includes("nxr") && sets.includes("nxl");
    $("row-combine").hidden = sets.length < 2;
    $("row-combine").querySelector("span").textContent = mirrored ? "NxR / NxL" : "Score sets";

    const fixed = !ds || ds.kind !== "scores" || ds.symmetric;
    $("opt-symmetry").disabled = fixed;
    $("opt-symmetry").title    = !ds ? "" : ds.kind !== "scores" ? "This file holds distances; the symmetry was fixed when it was made"
                                          : ds.symmetric ? "These scores are already symmetric" : "";
    renderGroupOptions();
}


function renderDatasetInfo() {
    const ds  = state.dataset;
    const box = $("dataset-info");
    box.replaceChildren();
    if (!ds) return;
    box.append(h("b", {}, ds.name),
               h("span", { class : "tag" }, `${ds.n} neurons`),
               h("span", { class : "tag accent", title : formatTitle(ds) }, ds.layout));
    for (const note of ds.notes) box.append(h("span", { class : "tag" }, note));
}


function formatTitle(ds) {
    const p    = ds.params || {};
    const bits = [];
    if (p.smat)        bits.push(p.smat);
    if (p.dot_tangent) bits.push(`dot_tangent ${p.dot_tangent}`);
    if (p.source)      bits.push(p.source);
    return bits.join(" · ") || ds.fileName;
}


//------------------------------------------------------------------------------
// Details and hover
//------------------------------------------------------------------------------
function composition(indices, field) {
    const counts = new Map();
    for (const i of indices) {
        const v = state.ann.get(field, state.dataset.ids[i]);
        counts.set(v, (counts.get(v) || 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
}


function renderDetails() {
    const box = $("details");
    box.replaceChildren();
    const ds = state.dataset;
    if (!ds) return;

    if (!state.selection.size) {
        box.append(h("h4", {}, "Nothing selected"),
                   h("p", { class : "muted" }, "Click a branch, or drag over the tree, to select. Double-click a branch to annotate it."));
        return;
    }
    const indices = [...state.selection];

    box.append(h("h4", {}, `${indices.length} selected`));
    for (const f of state.ann.fields) {
        if (f.name !== state.active && state.ann.fields.length > 3) continue;
        const bars = h("div", { class : "bars" });
        for (const [v, n] of composition(indices, f.name)) {
            const color = v === null ? "var(--mixed)" : fieldColor(f.name, v);
            bars.append(h("div", { class : "bar-row" },
                h("span", { class : "swatch", style : `background:${color};width:12px;height:12px` }),
                h("span", { class : v === null ? "muted" : "" }, v === null ? "not annotated" : v),
                h("span", { class : "muted" }, n),
                h("div", { class : "track" }, h("div", { class : "fill", style : `width:${100 * n / indices.length}%;background:${color}` }))));
        }
        box.append(h("p", { class : "muted", style : "margin:0 0 6px" }, f.name), bars);
    }

    const ids = idsOf(state.selection);
    box.append(h("div", { class : "panel-head" },
        h("p", { class : "muted", style : "margin:0" }, "bodyIds"),
        h("button", { class   : "btn small ghost",
                      onclick : async () => {
                          await navigator.clipboard.writeText(ids.join("\n"));
                          toast(`Copied ${ids.length} ids`);
                      } }, "Copy")));
    box.append(h("div", { class : "ids" }, ids.slice(0, 300).map(id => h("span", {}, id)),
                 ids.length > 300 ? h("span", {}, `+${ids.length - 300}`) : null));
}


function showHover(hover, e) {
    const tip = $("tooltip");
    const ds  = state.dataset;
    if (!hover || !ds || !e || !$("arm-pop").hidden) {
        tip.hidden = true;
        if (state.hoverNeurons) {
            state.hoverNeurons = null;
            state.hoverKey     = null;
            paintViewer();
        }
        return;
    }

    let body;
    let neurons;
    if (hover.node !== undefined && hover.node >= state.tree.m) {
        neurons = neuronsOf(unitsUnder(hover.node));
        body    = [h("b", {}, `${neurons.length} neurons`),
                   h("span", { class : "muted" }, `  · height ${state.tree.height[hover.node].toFixed(3)}`)];
        if (state.active) {
            const kv = h("div", { class : "kv" });
            for (const [v, n] of composition(neurons, state.active).slice(0, 6)) {
                kv.append(h("span", {}, v === null ? "not annotated" : v), h("span", {}, n));
            }
            body.push(kv);
        }
        body.push(h("div", { class : "muted", style : "margin-top:4px" }, "Click to select · double-click to annotate"));
    } else {
        const u    = hover.unit ?? hover.node;
        const unit = state.units[u];
        neurons    = unit.members;
        if (unit.label !== null) {
            body = [h("b", {}, `${state.settings.group}: ${unit.label}`), h("span", { class : "muted" }, `  · ${unit.members.length} neurons`)];
        } else {
            const i  = unit.members[0];
            const kv = h("div", { class : "kv" });
            for (const c of Object.keys(ds.meta)) {
                if (ds.meta[c][i]) kv.append(h("span", {}, c), h("span", {}, ds.meta[c][i]));
            }
            for (const f of state.ann.fields) {
                const v     = state.ann.get(f.name, ds.ids[i]);
                const color = fieldColor(f.name, v);
                kv.append(h("span", {}, f.name),
                          h("span", {}, color ? h("span", { class : "dot", style : `background:${color}` }) : null, v ?? "—"));
            }
            body = [h("b", {}, ds.ids[i]), kv];
        }
    }

    tip.replaceChildren(...body);
    tip.hidden = false;
    const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    const y = Math.min(e.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
    tip.style.left = `${x}px`;
    tip.style.top  = `${y}px`;

    const key = neurons.join(",");
    if (key !== state.hoverKey) {
        state.hoverKey     = key;
        state.hoverNeurons = new Set(neurons);
        paintViewer();
    }
}


//------------------------------------------------------------------------------
// Skeletons and neuropils
//------------------------------------------------------------------------------
async function ensureViewer() {
    if (!state.viewer) {
        const { Viewer } = await import("./viewer.js");
        state.viewer = new Viewer($("viewer"));
    }
    return state.viewer;
}


async function setupViewer() {
    const ds = state.dataset;
    const sk = ds?.skeletons;
    $("viewer-empty").hidden = !!(sk && sk.size);
    if (!sk || !sk.size) {
        if (state.viewer) state.viewer.setSkeletons(null);
        $("space-tag").hidden = true;
        return;
    }
    const viewer = await ensureViewer();
    const units  = (ds.units || "").toLowerCase();
    const scale  = units.startsWith("nm") || units.startsWith("nano") ? 0.001 : 1;
    const hemi   = ds.meta.hemisphere;
    const right  = hemi ? new Set(ds.ids.filter((_, i) => /^r/i.test(hemi[i] || ""))) : null;
    viewer.setSkeletons(sk, scale, right);

    const tag = $("space-tag");
    tag.hidden      = false;
    tag.textContent = [ds.space, "µm"].filter(Boolean).join(" · ");
    paintViewer();
}


async function addMesh(name, buffer) {
    const viewer = await ensureViewer();
    const mesh   = await readMesh(name, buffer);
    const label  = name.split("/").pop().replace(/\.[^.]+$/, "");
    viewer.addMesh(label, mesh);
    state.meshes.set(label, { visible : true });
    renderMeshes();
    return label;
}


function renderMeshes() {
    const list = $("mesh-list");
    list.replaceChildren();
    for (const [name, m] of state.meshes) {
        list.append(h("button", { class   : `mesh-chip ${m.visible ? "on" : ""}`, title : "Show / hide",
                                  onclick : () => { m.visible = !m.visible; renderMeshes(); } }, name));
    }
    if (!state.meshes.size) list.append(h("span", { class : "muted" }, "none"));
    if (state.viewer) {
        const visible = new Set([...state.meshes].filter(([, m]) => m.visible).map(([n]) => n));
        state.viewer.styleMeshes(visible, +$("mesh-opacity").value, theme() === "dark" ? "#8d8d95" : "#9a9a9a");
    }
}


function paintViewer() {
    const viewer = state.viewer;
    const ds     = state.dataset;
    if (!viewer) return;
    viewer.setBackground(getComputedStyle(document.documentElement).getPropertyValue("--surface").trim());
    if (!ds || !viewer.size) return;

    const index  = new Map(ds.ids.map((id, i) => [id, i]));
    const dim    = theme() === "dark" ? "#6a6a70" : "#a0a0a0";
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    const anySel = state.selection.size > 0;
    const hover  = state.hoverNeurons;

    viewer.paint((id) => {
        const i     = index.get(id);
        const value = state.active ? state.ann.get(state.active, id) : null;
        const color = fieldColor(state.active, value) || null;

        if (hover && hover.size) {
            if (hover.has(i)) return { color : color || accent, opacity : 1, visible : true, front : true };
            return { color : dim, opacity : 0.12, visible : !state.onlySelected || state.selection.has(i) };
        }
        if (anySel) {
            if (state.selection.has(i)) return { color : color || accent, opacity : 1, visible : true, front : true };
            return { color : dim, opacity : 0.12, visible : !state.onlySelected };
        }
        return { color : color || (theme() === "dark" ? "#9a9aa0" : "#6f6f6f"), opacity : color ? 1 : 0.7, visible : true };
    });
}


//------------------------------------------------------------------------------
// Cut
//------------------------------------------------------------------------------
function updateCutInfo() {
    const info = $("cut-info");
    if (!state.cutMode || state.cut === null || !state.tree) {
        info.textContent         = "drag across the tree";
        $("cut-save-btn").hidden = true;
        return;
    }
    const clusters = cutTree(state.tree, state.cut);
    info.textContent         = `${Math.max(...clusters)} clusters at ${state.cut.toFixed(3)}`;
    $("cut-save-btn").hidden = false;
}


function saveCut() {
    if (!state.tree || state.cut === null) return;
    const clusters = cutTree(state.tree, state.cut);
    const s        = state.settings;
    const name     = state.ann.addField(`cut_${s.linkage}_${state.cut.toFixed(2)}`, true);
    const pad      = Math.max(String(Math.max(...clusters)).length, 2);
    const byValue  = new Map();
    state.units.forEach((unit, u) => {
        const value = `c${String(clusters[u]).padStart(pad, "0")}`;
        if (!byValue.has(value)) byValue.set(value, []);
        byValue.get(value).push(...unit.members.map(i => state.dataset.ids[i]));
    });
    for (const value of [...byValue.keys()].sort(naturalCompare)) state.ann.addValue(name, value, null, true);
    for (const [value, ids] of byValue) state.ann.assign(name, ids, value, true);
    state.active = name;
    state.ann.changed("fields");
    toast(`Saved ${byValue.size} clusters as "${name}"`);
}


//------------------------------------------------------------------------------
// Unexported work: nothing is kept by the page itself. Annotations leave only
// through Export, and the page asks before they would be lost.
//------------------------------------------------------------------------------
function sessionExtra() {
    return {
        settings : state.settings,
        ui       : { active : state.active, hidden : [...state.hidden], shownMeta : [...state.shownMeta] },
    };
}


function setDirty(dirty) {
    state.dirty = dirty;
    const tag   = $("save-state");
    if (dirty) {
        tag.textContent = "Not exported";
        tag.className   = "save-state dirty";
    } else if (state.exportedAt) {
        tag.textContent = `Exported ${state.exportedAt}`;
        tag.className   = "save-state";
    } else {
        tag.textContent = "";
        tag.className   = "save-state";
    }
}


// True when it is fine to replace what is open: nothing unexported, or the
// user chose to export it first or to let it go.
function confirmLeave() {
    if (!state.dirty) return Promise.resolve(true);
    const dialog = $("leave-dialog");
    dialog.returnValue = "";
    dialog.showModal();
    return new Promise((done) => {
        dialog.addEventListener("close", async function handler() {
            dialog.removeEventListener("close", handler);
            if (dialog.returnValue === "export") {
                await exportAs("json");
                done(true);
            } else {
                done(dialog.returnValue === "discard");
            }
        });
    });
}


//------------------------------------------------------------------------------
// Loading
//------------------------------------------------------------------------------
function datasetDefaults(ds) {
    const d = ds.display || {};
    const s = structuredClone(DEFAULTS);
    if (d.symmetry in SYMMETRY)          s.symmetry  = d.symmetry;
    if (d.combine)                       s.combine   = d.combine;
    if (d.linkage in LINKAGE)            s.linkage   = d.linkage;
    if (d.leaf_order in LEAF_ORDER)      s.leafOrder = d.leaf_order;
    if (Array.isArray(d.xlim))           s.xlim      = [d.xlim[0] ?? 0, d.xlim[1] ?? null];
    if (d.label === "id" || (d.label && d.label.slice(5) in ds.meta)) s.label = d.label;
    return s;
}


// Everything that belonged to the NBLAST that was open: selection, search,
// cut, popover, hover, skeletons and meshes.
function clearWorkspace() {
    closeArm();
    $("tooltip").hidden = true;
    state.hoverNeurons  = null;
    state.hoverKey      = null;
    state.preview       = null;

    $("search").value             = "";
    $("search-count").textContent = "";
    state.matches                 = new Set();

    state.cutMode = false;
    state.cut     = null;
    view.cut      = null;
    $("cut-btn").classList.remove("on");
    $("cut-info").hidden     = true;
    $("cut-save-btn").hidden = true;

    if (state.viewer) {
        state.viewer.clearSkeletons();
        state.viewer.clearMeshes();
    }
    state.meshes.clear();
}


async function openDataset(dataset, path = null) {
    clearWorkspace();
    state.dataset     = dataset;
    state.datasetPath = path;
    state.D           = null;
    state.Dkey        = null;
    state.units       = [];
    metaColors.clear();

    state.ann.fields    = [];
    state.ann.labels    = new Map();
    state.ann.undoStack = [];
    state.ann.redoStack = [];
    state.active        = null;
    state.hidden        = new Set();
    state.shownMeta     = new Set("hemisphere" in dataset.meta ? ["hemisphere"] : []);
    state.settings      = datasetDefaults(dataset);
    state.exportedAt    = null;

    document.body.classList.remove("blank");
    $("empty").hidden          = true;
    $("import-btn").disabled   = false;
    $("export-btn").disabled   = false;
    $("skeleton-btn").disabled = false;

    renderDatasetInfo();
    renderSimilarity();
    renderColumns();
    renderLabelOptions();
    renderFields();
    renderValues();
    recompute({ keepScroll : false });
    setXlim(state.settings.xlim);
    $("tree").scrollTop = 0;
    setSelection(new Set());
    updateUndo();
    setDirty(false);
    await setupViewer();
    renderMeshes();
    const select = $("dataset-select");
    select.value = [...select.options].some(o => o.value === path) ? path : "";
    return `Opened ${dataset.name}`;
}


async function loadFiles(files, { importing = false } = {}) {
    files = [...files];
    if (!files.length) return;

    const swc    = files.filter(f => ext(f.name) === "swc");
    const meshes = files.filter(f => MESH_EXT.includes(ext(f.name)));
    const h5     = files.filter(f => ["h5", "hdf5", "hdf"].includes(ext(f.name)));
    const json   = files.filter(f => ext(f.name) === "json");
    const tables = files.filter(f => ["csv", "tsv", "txt", "parquet"].includes(ext(f.name)));

    try {
        if (h5.length) {
            if (!(await confirmLeave())) return;
            toast("Reading…", 60000);
            toast(await openDataset(await readDataset(h5[0].name, await h5[0].arrayBuffer())));
        }
        for (const f of tables) {
            const buffer = await f.arrayBuffer();
            if (!importing && (!state.dataset || await sniffTable(f.name, buffer) === "matrix")) {
                if (!(await confirmLeave())) return;
                toast("Reading…", 60000);
                toast(await openDataset(await readDataset(f.name, buffer)));
            } else {
                if (!state.dataset) { toast("Import an NBLAST before importing annotations"); break; }
                if ($("import-dialog").open) break;
                const table = ext(f.name) === "parquet" ? await readParquetTable(buffer)
                                                        : tableOf(new TextDecoder().decode(buffer));
                openImport(tableSource(table.header, table.rows, Object.keys(state.dataset.meta)), f.name);
            }
        }
        if (swc.length) await addSkeletons(swc);
        for (const f of meshes) {
            const name = await addMesh(f.name, await f.arrayBuffer());
            toast(`Added the mesh ${name}`);
        }
        for (const f of json) {
            if (!state.dataset) { toast("Import an NBLAST before importing annotations"); break; }
            if ($("import-dialog").open) break;
            openImport(sessionSource(JSON.parse(await f.text())), f.name);
        }
    } catch (err) {
        console.error(err);
        toast(`Could not read the file: ${err.message}`, 7000);
    }
}


function tableOf(body) {
    const rows = parseCSV(body);
    return { header : rows[0] || [], rows : rows.slice(1) };
}


async function addSkeletons(files) {
    const ds = state.dataset;
    if (!ds) { toast("Open an NBLAST before adding skeletons"); return; }
    if (!ds.skeletons) ds.skeletons = new Map();
    const known = new Set(ds.ids);
    let added   = 0;
    for (const f of files) {
        const id = f.name.replace(/\.swc$/i, "");
        if (!known.has(id)) continue;
        ds.skeletons.set(id, parseSWC(await f.text()));
        added++;
    }
    if (!ds.units) ds.units = "nm";
    await setupViewer();
    toast(`Added ${added} of ${files.length} skeletons${added < files.length ? " (the others are not in this NBLAST)" : ""}`);
}


//------------------------------------------------------------------------------
// Import and export
//------------------------------------------------------------------------------
function openImport(source, fileName) {
    const ds    = state.dataset;
    const idSet = new Set(ds.ids);
    const rows  = $("import-rows");
    rows.replaceChildren();

    const seen = new Set();
    for (const f of source.fields) for (const id of Object.keys(source.labels[f.name] || {})) seen.add(id);
    const matched = [...seen].filter(id => idSet.has(id)).length;

    $("import-summary").textContent =
        `${fileName}: ${source.fields.length} column${source.fields.length === 1 ? "" : "s"}, ` +
        `${matched} of ${ds.n} neurons matched` +
        (seen.size > matched ? ` (${seen.size - matched} ids not in this NBLAST are skipped)` : "") + ".";

    const controls = source.fields.map((f) => {
        const check  = h("input", { type : "checkbox", checked : true });
        const target = h("input", { type : "text", value : f.name });
        const mode   = h("select", {},
            h("option", { value : "new" },     "Keep both (new name)"),
            h("option", { value : "replace" }, "Overwrite"),
            h("option", { value : "fill" },    "Only fill the empty ones"));
        const update = () => { mode.disabled = !state.ann.field(target.value.trim()); };
        target.addEventListener("input", update);
        update();
        rows.append(h("tr", {},
            h("td", {}, check),
            h("td", {}, h("code", {}, f.name)),
            h("td", {}, target),
            h("td", {}, mode),
            h("td", { class : "muted" }, `${f.values.length}`)));
        return { from : f.name, check, target, mode };
    });

    const dialog = $("import-dialog");
    dialog.returnValue = "";
    dialog.showModal();
    dialog.addEventListener("close", function handler() {
        dialog.removeEventListener("close", handler);
        if (dialog.returnValue !== "ok") return;

        const mapping = [];
        for (const c of controls) {
            if (!c.check.checked) continue;
            let to   = c.target.value.trim() || c.from;
            let mode = c.mode.value;
            if (state.ann.field(to) && mode === "new") to = state.ann.uniqueFieldName(to);
            if (!state.ann.field(to)) mode = "replace";
            mapping.push({ from : c.from, to, mode });
        }
        if (!mapping.length) return;
        const result = state.ann.importFields(source, mapping, idSet, true);
        if (!state.active || !state.ann.field(state.active)) state.active = mapping[0].to;
        state.ann.changed("fields");
        toast(`Imported ${mapping.length} meta-annotation${mapping.length === 1 ? "" : "s"}, ${result.labelled} annotations`);
    });
}


// The tree as it is shown: same settings, distance range, colours and labels,
// with every row and a legend for each strip.
function figureSpec() {
    const ds    = state.dataset;
    const s     = state.settings;
    const sets  = ds.scores ? Object.keys(ds.scores) : [];
    const label = s.label;

    const how = [`${ds.n} neurons`, ds.layout];
    if (ds.kind === "scores" && !ds.symmetric) how.push(`symmetry ${s.symmetry}`);
    if (sets.length > 1) how.push(`${sets.join(" / ")}: ${s.combine}`);
    how.push(`${s.linkage} linkage`);
    if (s.group) how.push(`grouped by ${s.group}`);
    if (state.active) how.push(`branches coloured by ${state.active}`);

    const legends = [];
    for (const f of state.ann.fields) {
        if (state.hidden.has(f.name)) continue;
        const counts = state.ann.counts(f.name);
        legends.push({ title   : f.name,
                       entries : f.values.filter(v => counts.get(v.name)).map(v => ({ name : v.name, color : valueColor(v) })) });
    }
    for (const c of state.shownMeta) {
        const values = [...new Set(ds.meta[c])].filter(Boolean).sort(naturalCompare);
        legends.push({ title : c, entries : values.map(v => ({ name : v, color : metaColor(c, v) })) });
    }

    return {
        title       : ds.name,
        subtitle    : how.join(" · "),
        tree        : state.tree,
        range       : view.range(),
        rowLabel    : unitLabel,
        labelTitle  : label === "id" ? "bodyId" : label.replace(/^(meta|field):/, ""),
        strips      : stripModels(),
        branchColor : (node) => {
            const v = state.nodeValues?.[node];
            return v && v !== MIXED ? fieldColor(state.active, v) : null;
        },
        armLabels   : armLabels(),
        refCut      : referenceCut(),
        cut         : state.cutMode ? state.cut : null,
        axisTitle   : ds.kind === "scores" ? "distance (1 − score)" : "distance",
        legends,
    };
}


async function exportAs(kind) {
    const ds = state.dataset;
    if (!ds) return;
    const base = `${ds.name}_annotations_${stamp()}`;

    if (kind === "json") {
        download(`${base}.json`, JSON.stringify(state.ann.toSession(ds.name, sessionExtra()), null, 1), "application/json");
        exported();
        return;
    }
    if (kind === "svg" || kind === "pdf") {
        const figure = buildFigure(figureSpec());
        const name   = `${ds.name}_dendrogram_${stamp()}`;
        if (kind === "svg") download(`${name}.svg`, toSVG(figure), "image/svg+xml");
        else                download(`${name}.pdf`, new Blob([toPDF(figure)], { type : "application/pdf" }));
        return;
    }
    const { header, rows } = state.ann.toTable(ds.ids);
    if (kind === "csv") download(`${base}.csv`, toCSV(header, rows), "text/csv");
    else                download(`${base}.parquet`, new Blob([await writeParquetTable(header, rows)]), "application/octet-stream");
    exported();
}


function exported() {
    state.exportedAt = new Date().toLocaleTimeString([], { hour : "2-digit", minute : "2-digit" });
    setDirty(false);
}


//------------------------------------------------------------------------------
// Search
//------------------------------------------------------------------------------
function runSearch(select = false) {
    const ds    = state.dataset;
    const query = $("search").value.trim().toLowerCase();
    state.matches = new Set();
    if (ds && query) {
        ds.ids.forEach((id, i) => {
            if (id.toLowerCase().includes(query)) { state.matches.add(i); return; }
            for (const f of state.ann.fields) {
                const v = state.ann.get(f.name, id);
                if (v && v.toLowerCase() === query) { state.matches.add(i); return; }
            }
            for (const c of Object.keys(ds.meta)) {
                if ((ds.meta[c][i] || "").toLowerCase().includes(query)) { state.matches.add(i); return; }
            }
        });
    }
    $("search-count").textContent = query ? `${state.matches.size}` : "";
    if (select && state.matches.size) {
        setSelection(new Set(state.matches));
        view.scrollToRow(Math.min(...[...state.matches].map(i => state.tree.rowOf[state.unitOf[i]])));
    }
}


//------------------------------------------------------------------------------
// Column resizers
//------------------------------------------------------------------------------
function setupResizers() {
    const layout = $("layout");
    const root   = document.documentElement.style;
    const get    = (name, fallback) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || fallback;
    const left   = () => document.querySelector(".sidebar").getBoundingClientRect();
    const right  = () => document.querySelector(".right").getBoundingClientRect();

    const place = () => {
        const base = layout.getBoundingClientRect();
        bars[0].style.left = `${left().right - base.left}px`;
        bars[1].style.left = `${right().left - base.left - 10}px`;
    };

    const bars = ["left", "right"].map(side => {
        const bar = h("div", { class : "col-resizer", title : "Drag to resize" });
        layout.append(bar);
        bar.addEventListener("mousedown", (e) => {
            e.preventDefault();
            bar.classList.add("dragging");
            const move = (ev) => {
                if (side === "left") root.setProperty("--left-w",  `${Math.max(220, Math.min(480, ev.clientX - left().left))}px`);
                else                 root.setProperty("--right-w", `${Math.max(260, Math.min(window.innerWidth * 0.55, right().right - ev.clientX))}px`);
                place();
            };
            const up = () => {
                bar.classList.remove("dragging");
                window.removeEventListener("mousemove", move);
                window.removeEventListener("mouseup", up);
                localStorage.setItem("ab:columns", JSON.stringify([get("--left-w", 296), get("--right-w", 420)]));
            };
            window.addEventListener("mousemove", move);
            window.addEventListener("mouseup", up);
        });
        return bar;
    });

    new ResizeObserver(place).observe(layout);
    place();
}


//------------------------------------------------------------------------------
// Wiring
//------------------------------------------------------------------------------
function pickFiles(accept, importing = false) {
    const input    = $("file-input");
    input.accept   = accept;
    input.onchange = async (e) => {
        const files    = [...e.target.files];
        e.target.value = "";
        await loadFiles(files, { importing });
    };
    input.click();
}


function bind() {
    $("file-input").onchange = async (e) => {
        const files    = [...e.target.files];
        e.target.value = "";
        await loadFiles(files);
    };

    $("open-btn").addEventListener("click", () => pickFiles(".h5,.hdf5,.hdf,.csv,.tsv,.txt,.parquet,.swc"));
    $("import-btn").addEventListener("click", () => pickFiles(".json,.csv,.tsv,.parquet", true));
    $("mesh-add").addEventListener("click", () => pickFiles(".bin,.stl,.obj,.ply"));
    $("empty-import").addEventListener("click", () => pickFiles(".h5,.hdf5,.hdf,.csv,.tsv,.txt,.parquet,.swc"));
    $("empty-help").addEventListener("click", (e) => { e.preventDefault(); $("help-dialog").showModal(); });
    for (const id of ["empty-example-link", "help-example-link"]) {
        $(id).addEventListener("click", (e) => { e.preventDefault(); openExample(); });
    }
    $("skeleton-btn").addEventListener("click", () => $("folder-input").click());
    $("folder-input").addEventListener("change", async (e) => {
        const files    = [...e.target.files].filter(f => ext(f.name) === "swc");
        e.target.value = "";
        if (files.length) await addSkeletons(files);
        else toast("No .swc files in that folder");
    });

    $("export-btn").addEventListener("click", (e) => {
        e.stopPropagation();
        $("export-menu").hidden = !$("export-menu").hidden;
    });
    $("export-menu").addEventListener("click", (e) => {
        const button = e.target.closest("button");
        if (!button) return;
        $("export-menu").hidden = true;
        exportAs(button.dataset.export);
    });
    document.addEventListener("mousedown", (e) => {
        if (!e.target.closest(".menu")) $("export-menu").hidden = true;
        if (!$("arm-pop").hidden && !e.target.closest("#arm-pop")) closeArm();
    });

    $("theme-btn").addEventListener("click", () => {
        const next = theme() === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        localStorage.setItem("ab:theme", next);
        view.refreshColors();
        pushModel();
        renderValues();
        renderDetails();
        renderMeshes();
        paintViewer();
    });

    $("help-btn").addEventListener("click", () => $("help-dialog").showModal());
    $("undo-btn").addEventListener("click", () => state.ann.undo());
    $("redo-btn").addEventListener("click", () => state.ann.redo());
    $("selection-chip").addEventListener("click", () => setSelection(new Set()));

    const setting = (id, key) => $(id).addEventListener("change", (e) => {
        state.settings[key] = e.target.value;
        if (key === "group") $("row-group-distance").hidden = !e.target.value;
        if (key === "label") { view.measure(); pushModel(); }
        else recompute();
    });
    setting("opt-symmetry",       "symmetry");
    setting("opt-combine",        "combine");
    setting("opt-linkage",        "linkage");
    setting("opt-order",          "leafOrder");
    setting("opt-group",          "group");
    setting("opt-group-distance", "groupDistance");
    setting("opt-label",          "label");

    const xlimInput = () => {
        const lo = parseFloat($("xlim-lo").value);
        const hi = parseFloat($("xlim-hi").value);
        setXlim([Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? hi : null]);
    };
    $("xlim-lo").addEventListener("change", xlimInput);
    $("xlim-hi").addEventListener("change", xlimInput);
    $("xlim-trim").addEventListener("click", trimXlim);
    $("xlim-reset").addEventListener("click", () => setXlim([0, null]));

    $("tree-reset").addEventListener("click", () => {
        if (!state.dataset) return;
        const keep     = { group : state.settings.group, label : state.settings.label };
        state.settings = Object.assign(datasetDefaults(state.dataset), keep);
        renderSimilarity();
        recompute();
        setXlim(state.settings.xlim);
        toast("Tree settings reset to the file's own");
    });

    $("new-field-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const input = $("new-field-input");
        if (createField(input.value)) {
            toast(`Created "${state.active}". Double-click a branch to annotate it.`);
            input.value = "";
            input.blur();
        }
    });

    $("new-value-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const input = $("new-value-input");
        const value = input.value.trim();
        if (!value) return;
        assignValue(value);
        input.value = "";
        input.blur();
    });

    // Branch popover: Enter names the branch (the form has two text boxes, so
    // the browser would not submit it on Enter by itself)
    const submitArm = () => {
        const fieldName = $("arm-pop-field").value.trim();
        const typed     = $("arm-pop-input").value.trim();
        if (!state.active) {
            if (!fieldName) { $("arm-pop-field").focus(); return; }
            createField(fieldName);
        }
        if (typed) {
            const known = state.ann.field(state.active).values.find(v => v.name.toLowerCase() === typed.toLowerCase());
            assignTo(state.armNode, known ? known.name : typed);
        }
        closeArm();
    };
    $("arm-pop-form").addEventListener("submit", (e) => { e.preventDefault(); submitArm(); });
    $("arm-pop-input").addEventListener("input", (e) => {
        const typed = e.target.value.trim().toLowerCase();
        for (const chip of $("arm-pop-chips").children) {
            chip.hidden = !!typed && !chip.dataset.name.toLowerCase().includes(typed);
        }
    });
    $("arm-pop-clear").addEventListener("click", () => { assignTo(state.armNode, null); closeArm(); });
    $("arm-pop").addEventListener("keydown", (e) => {
        if (e.key === "Escape") { closeArm(); return; }
        if (e.key === "Enter") {
            e.preventDefault();
            if (e.target.id === "arm-pop-field" && !$("arm-pop-input").value.trim()) { $("arm-pop-input").focus(); return; }
            submitArm();
            return;
        }
        const field = state.active ? state.ann.field(state.active) : null;
        if (field && /^[1-9]$/.test(e.key) && !e.target.value) {
            const v = field.values[+e.key - 1];
            if (v) { e.preventDefault(); assignTo(state.armNode, v.name); closeArm(); }
        }
    });

    $("search").addEventListener("input", () => runSearch(false));
    $("search").addEventListener("keydown", (e) => {
        if (e.key === "Enter")  runSearch(true);
        if (e.key === "Escape") { e.target.value = ""; runSearch(false); e.target.blur(); }
    });

    $("row-height").addEventListener("input", (e) => view.setRowHeight(+e.target.value));
    $("fit-btn").addEventListener("click", () => { view.fitRows(); $("row-height").value = Math.round(view.rowH); });
    $("arm-labels").value = state.armLabels;
    $("arm-labels").addEventListener("change", (e) => {
        state.armLabels = e.target.value;
        localStorage.setItem("ab:arm-labels", state.armLabels);
        pushModel();
    });

    $("cut-btn").addEventListener("click", () => {
        state.cutMode = !state.cutMode;
        $("cut-btn").classList.toggle("on", state.cutMode);
        $("cut-info").hidden = !state.cutMode;
        if (state.cutMode && state.cut === null && Number.isFinite(state.dataset?.display?.cut)) {
            state.cut = state.dataset.display.cut;
            view.cut  = state.cut;
        }
        if (!state.cutMode) $("cut-save-btn").hidden = true;
        updateCutInfo();
        pushModel();
    });
    $("cut-save-btn").addEventListener("click", saveCut);

    $("view-buttons").addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b || !state.viewer) return;
        for (const x of $("view-buttons").children) x.classList.toggle("on", x === b);
        state.viewer.setView(b.dataset.view);
    });
    $("only-selected").addEventListener("change", (e) => { state.onlySelected = e.target.checked; paintViewer(); });
    $("mesh-opacity").addEventListener("input", renderMeshes);

    // Keys
    document.addEventListener("keydown", (e) => {
        const tag = (e.target.tagName || "").toLowerCase();
        if (["input", "select", "textarea"].includes(tag) || document.querySelector("dialog[open]")) return;
        if (!$("arm-pop").hidden) return;
        const mod = e.ctrlKey || e.metaKey;

        if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? state.ann.redo() : state.ann.undo(); return; }
        if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); state.ann.redo(); return; }
        if (mod && e.key.toLowerCase() === "a" && state.dataset) {
            e.preventDefault();
            setSelection(new Set(state.dataset.ids.map((_, i) => i)));
            return;
        }
        if (mod) return;

        if (e.key === "Escape") { setSelection(new Set()); return; }
        if (e.key === "/") { e.preventDefault(); $("search").focus(); return; }
        if (e.key === "n" && state.active) { e.preventDefault(); $("new-value-input").focus(); return; }
        if ((e.key === "Delete" || e.key === "Backspace") && state.selection.size && state.active) {
            e.preventDefault();
            assignValue(null);
            return;
        }
        if (/^[1-9]$/.test(e.key) && state.active) {
            const value = state.ann.field(state.active).values[+e.key - 1];
            if (value) assignValue(value.name);
        }
    });

    // Drag and drop
    let depth = 0;
    window.addEventListener("dragenter", (e) => { e.preventDefault(); depth++; $("drop").hidden = false; });
    window.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) $("drop").hidden = true; });
    window.addEventListener("dragover",  (e) => e.preventDefault());
    window.addEventListener("drop", (e) => {
        e.preventDefault();
        depth = 0;
        $("drop").hidden = true;
        droppedFiles(e.dataTransfer).then(loadFiles);
    });

    window.addEventListener("beforeunload", (e) => {
        if (!state.dirty) return;
        e.preventDefault();
        e.returnValue = "";
    });
}


//------------------------------------------------------------------------------
// Dropped files, with the contents of dropped folders
//------------------------------------------------------------------------------
async function droppedFiles(transfer) {
    const entries = [...(transfer.items || [])].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
    if (!entries.length) return [...transfer.files];

    const files = [];
    const walk  = async (entry) => {
        if (entry.isFile) {
            files.push(await new Promise((ok, fail) => entry.file(ok, fail)));
            return;
        }
        const reader = entry.createReader();
        for (;;) {
            const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
            if (!batch.length) break;
            for (const child of batch) await walk(child);
        }
    };
    for (const entry of entries) await walk(entry);
    return files.filter(f => !f.name.startsWith("."));
}


//------------------------------------------------------------------------------
// Local mode: the datasets in the Data folder, in a menu
//------------------------------------------------------------------------------
async function detectLocal() {
    let list;
    try {
        const r = await fetch("api/datasets");
        if (!r.ok) return;
        list = await r.json();
    } catch {
        return;
    }
    state.mode = "local";
    if (!list.length) return;

    const select  = $("dataset-select");
    select.hidden = false;
    select.replaceChildren(h("option", { value : "" }, "Datasets in Data/…"),
                           ...list.map(d => h("option", { value : d.path }, d.label)));
    select.addEventListener("change", () => select.value && openPath(select.value));
}


// The example (DALcl1/2v and the L1 neuropil) is published with the app; the
// link only shows once the file is known to be there.
async function detectExample() {
    try {
        const r = await fetch(EXAMPLE.path, { method : "HEAD" });
        if (!r.ok) return;
    } catch {
        return;
    }
    for (const id of ["empty-example", "help-example"]) $(id).hidden = false;
}


async function openExample() {
    $("help-dialog").close();
    if (!(await openPath(EXAMPLE.path))) return;
    for (const path of EXAMPLE.meshes) {
        try {
            await addMesh(path, await (await fetch(path)).arrayBuffer());
        } catch (err) {
            console.error(err);
        }
    }
}


async function openPath(path) {
    if (!(await confirmLeave())) {
        $("dataset-select").value = state.datasetPath || "";
        return false;
    }
    try {
        toast("Reading…", 60000);
        const r = await fetch(path);
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        toast(await openDataset(await readDataset(path, await r.arrayBuffer()), path));
        return true;
    } catch (err) {
        console.error(err);
        toast(`Could not open ${path}: ${err.message}`, 7000);
        return false;
    }
}


// Annotations kept by earlier versions of this page are not used any more
function forgetOldSessions() {
    for (const key of Object.keys(localStorage)) {
        if (key.startsWith("ab:session:") || key === "ab:last-dataset") localStorage.removeItem(key);
    }
}


//------------------------------------------------------------------------------
bind();
setupResizers();
renderSimilarity();
renderMeshes();
view.refreshColors();
view.render();
forgetOldSessions();
detectLocal();
detectExample();
