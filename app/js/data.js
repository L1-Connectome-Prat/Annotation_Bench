// Reading NBLAST datasets, skeletons, neuropil meshes and annotation tables.
// Everything is read in the browser; nothing leaves the machine.
//
// NBLAST inputs, recognised by their content:
//   Annotation Bench h5    /ids + /scores/<set> (Prat: nxr and nxl, mirrored)
//   clustering_io h5       /nbl_dist (the typing Linkage files): distances
//   pandas h5 (to_hdf)     axis0, axis1, block0_values
//   any other h5           the first square matrix, ids from a 1D dataset
//   CSV / TSV / parquet    a square matrix with ids, or long rows of
//                          query, target, score
// A matrix with ones on the diagonal is read as normalized scores, zeros as
// distances, anything larger as raw scores (normalized by the query's
// self-score, as navis does).

import { parseCSV, cleanId } from "./annotations.js";

//------------------------------------------------------------------------------
let h5Module = null;

async function h5() {
    if (!h5Module) {
        const lib = await import("../vendor/h5wasm/hdf5_hl.js");
        await lib.ready;
        h5Module  = lib;
    }
    return h5Module;
}

const text = (v) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v)).replace(/\0+$/, "");
const stem = (fileName) => fileName.replace(/\.[^.]+$/, "").split("/").pop();

const ID_NAMES     = ["ids", "id", "index", "neuron_ids", "labels", "names", "bodyid", "bodyids", "columns", "axis0", "axis1"];
const QUERY_NAMES  = ["query", "queries", "source", "q", "from", "id_query", "query_id"];
const TARGET_NAMES = ["target", "targets", "t", "to", "id_target", "target_id"];
const SCORE_NAMES  = ["score", "scores", "nblast", "nblast_score", "similarity", "value", "distance"];


//------------------------------------------------------------------------------
function emptyDataset(fileName) {
    return { name : stem(fileName), fileName, ids : [], n : 0, kind : "scores",
             scores : null, distance : null, meta : {}, skeletons : null,
             units : "", space : "", params : {}, display : {}, reference : null,
             format : "", notes : [] };
}


//------------------------------------------------------------------------------
/**
 * A dataset from a file's bytes.
 */
export async function readDataset(fileName, buffer) {
    const ext = fileName.toLowerCase().split(".").pop();
    let data;
    if (["csv", "tsv", "txt"].includes(ext)) {
        const body = new TextDecoder().decode(buffer);
        data = squareFromText(fileName, body) || tableDataset(fileName, tableFromText(body));
    } else if (ext === "parquet") {
        data = await parquetDataset(fileName, buffer);
    } else {
        data = await readH5(fileName, buffer);
    }
    checkSquare(data);
    describe(data);
    return data;
}


//------------------------------------------------------------------------------
async function readH5(fileName, buffer) {
    const lib  = await h5();
    const path = `/upload_${Date.now()}_${Math.random().toString(36).slice(2)}.h5`;
    lib.FS.writeFile(path, new Uint8Array(buffer));
    const file = new lib.File(path, "r");

    try {
        const keys = file.keys();
        const attr = (obj, key) => obj.attrs[key] ? obj.attrs[key].value : null;
        const json = (key) => { try { return JSON.parse(text(attr(file, key) || "{}")); } catch { return {}; } };
        const data = emptyDataset(fileName);

        if (keys.includes("scores") && keys.includes("ids")) {
            // Annotation Bench
            data.format  = "bench";
            data.name    = attr(file, "name") ? text(attr(file, "name")) : data.name;
            data.units   = attr(file, "units") ? text(attr(file, "units")) : "";
            data.space   = attr(file, "space") ? text(attr(file, "space")) : "";
            data.params  = json("params");
            data.display = json("display");
            data.ids     = Array.from(file.get("ids").value, v => cleanId(text(v)));
            data.n       = data.ids.length;
            data.scores  = {};
            for (const key of file.get("scores").keys()) {
                data.scores[key] = as(Float32Array, file.get(`scores/${key}`).value);
            }
            if (keys.includes("reference")) {
                const ref = file.get("reference");
                data.reference = {
                    Z        : rows(Float64Array.from(ref.get("Z").value), 4),
                    clusters : ref.keys().includes("clusters") ? Array.from(ref.get("clusters").value, v => text(v)) : null,
                };
            }
        } else if (keys.includes("nbl_dist")) {
            // clustering_io (L1_Neuron-Typing Linkage files)
            data.format   = "linkage";
            data.kind     = "distance";
            data.ids      = Array.from(file.get("nbl_dist/index").value, v => cleanId(text(v)));
            data.n        = data.ids.length;
            data.distance = as(Float64Array, file.get("nbl_dist/values").value);
            data.display  = { linkage : "ward", leaf_order : "ascending", xlim : [0.75, null] };
            if (attr(file, "optimal_t") !== null) data.display.cut = Number(attr(file, "optimal_t"));
            if (keys.includes("Z")) data.reference = { Z : rows(Float64Array.from(file.get("Z").value), 4), clusters : null };
            if (keys.includes("cluster_labels") && keys.includes("neuron_ids")) {
                const order  = Array.from(file.get("neuron_ids").value, v => cleanId(text(v)));
                const labels = Array.from(file.get("cluster_labels").value, v => String(v));
                const byId   = new Map(order.map((id, i) => [id, labels[i]]));
                data.meta.cluster_labels = data.ids.map(id => byId.get(id) ?? "");
                if (data.reference) data.reference.clusters = data.meta.cluster_labels;
            }
        } else {
            const found = findMatrix(file);
            if (!found) throw new Error("No square matrix found in this h5 file");
            data.format = found.pandas ? "pandas" : "h5";
            data.ids    = found.ids;
            data.n      = found.ids.length;
            setMatrix(data, found.values);
        }

        if (keys.includes("meta")) {
            for (const key of file.get("meta").keys()) {
                data.meta[key] = Array.from(file.get(`meta/${key}`).value, v => text(v));
            }
        }

        if (keys.includes("skeletons")) {
            const offsets = Array.from(file.get("skeletons/offsets").value, Number);
            const xyz     = as(Float32Array, file.get("skeletons/xyz").value);
            const parent  = Int32Array.from(file.get("skeletons/parent").value);
            data.skeletons = new Map();
            data.ids.forEach((id, i) => {
                const a = offsets[i], b = offsets[i + 1];
                if (b > a) data.skeletons.set(id, { xyz : xyz.slice(3 * a, 3 * b), parent : parent.slice(a, b) });
            });
        }
        return data;
    } finally {
        file.close();
        lib.FS.unlink(path);
    }
}


//------------------------------------------------------------------------------
const as = (Type, values) => values instanceof Type ? values : Type.from(values, Number);


function rows(flat, width) {
    const out = [];
    for (let i = 0; i < flat.length; i += width) out.push(Array.from(flat.slice(i, i + width)));
    return out;
}


//------------------------------------------------------------------------------
// The first square matrix in an h5 file, with ids from a 1D dataset of the
// same length next to it (pandas: axis0 / axis1).
function findMatrix(file) {
    const datasets = [];
    const walk = (group, prefix) => {
        for (const key of group.keys()) {
            const item = group.get(key);
            const path = prefix ? `${prefix}/${key}` : key;
            if (!item) continue;
            if (item.shape) datasets.push({ path, item });
            else if (typeof item.keys === "function") walk(item, path);
        }
    };
    walk(file, "");

    for (const { path, item } of datasets) {
        const shape = item.shape;
        if (shape.length !== 2 || shape[0] !== shape[1] || shape[0] < 2) continue;
        const n      = shape[0];
        const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
        const near   = datasets.filter(d => d.item.shape.length === 1 && d.item.shape[0] === n);
        near.sort((a, b) => score(b.path, folder) - score(a.path, folder));
        const ids = near.length ? Array.from(near[0].item.value, v => cleanId(text(v)))
                                : Array.from({ length : n }, (_, i) => String(i));
        const pandas = near.some(d => /axis[01]$/.test(d.path));
        const values = item.value;
        return { values : ArrayBuffer.isView(values) ? values : Float64Array.from(values, Number), ids, pandas };
    }
    return null;

    function score(path, folder) {
        const leaf = path.split("/").pop().toLowerCase();
        return (path.startsWith(folder) ? 2 : 0) + (ID_NAMES.includes(leaf) ? 1 : 0);
    }
}


//------------------------------------------------------------------------------
// A single matrix: normalized scores, raw scores or distances.
function setMatrix(data, M) {
    const n = data.n;
    let diag = 0;
    for (let i = 0; i < n; i++) diag += M[i * n + i] / n;

    if (Math.abs(diag) < 1e-6) {
        data.kind     = "distance";
        data.distance = as(Float64Array, M);
        return;
    }
    const S = as(Float32Array, M);
    if (Math.abs(diag - 1) > 0.05) {
        for (let i = 0; i < n; i++) {
            const self = M[i * n + i] || 1;
            for (let j = 0; j < n; j++) S[i * n + j] = M[i * n + j] / self;
        }
        data.notes.push("raw scores normalized by the query's self-score");
    }
    data.kind   = "scores";
    data.scores = { scores : S };
}


//------------------------------------------------------------------------------
// Square table (ids across and down) or long rows (query, target, score).
function tableDataset(fileName, { header, rows : body }) {
    const data  = emptyDataset(fileName);
    const lower = header.map(h => String(h).trim().toLowerCase());
    const q     = lower.findIndex(h => QUERY_NAMES.includes(h));
    const t     = lower.findIndex(h => TARGET_NAMES.includes(h));
    let s       = lower.findIndex(h => SCORE_NAMES.includes(h));
    const isLong = (q >= 0 && t >= 0) || (header.length === 3 && body.length > 3 && body.length !== header.length - 1);

    if (isLong) {
        const qi = q >= 0 ? q : 0, ti = t >= 0 ? t : 1;
        if (s < 0) s = [0, 1, 2].find(c => c !== qi && c !== ti);
        const ids = [...new Set(body.flatMap(r => [cleanId(r[qi]), cleanId(r[ti])]))].filter(Boolean);
        const at  = new Map(ids.map((id, i) => [id, i]));
        const n   = ids.length;
        const M   = new Float64Array(n * n).fill(NaN);
        for (const r of body) {
            const a = at.get(cleanId(r[qi])), b = at.get(cleanId(r[ti]));
            if (a !== undefined && b !== undefined) M[a * n + b] = parseFloat(r[s]);
        }
        const distance = lower[s] === "distance";
        let missing = 0;
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                if (!Number.isNaN(M[i * n + j])) continue;
                if (i === j) M[i * n + j] = distance ? 0 : 1;
                else if (!Number.isNaN(M[j * n + i])) M[i * n + j] = M[j * n + i];
                else { M[i * n + j] = distance ? 1 : 0; missing++; }
            }
        }
        if (missing) data.notes.push(`${missing} missing pairs set to no similarity`);
        data.format = "long";
        data.ids    = ids;
        data.n      = n;
        setMatrix(data, M);
        return data;
    }

    // Square: ids in the first column, the other columns named by id
    let idCol = lower.findIndex(h => ID_NAMES.includes(h) || h === "" || h === "__index_level_0__");
    if (idCol < 0) idCol = 0;
    const ids  = body.map(r => cleanId(r[idCol]));
    const n    = ids.length;
    const cols = header.map((h, c) => c === idCol ? -1 : ids.indexOf(cleanId(h)));
    if (cols.filter(c => c >= 0).length !== n) {
        throw new Error(`Not a square matrix with matching ids (${n} rows), nor query, target, score rows`);
    }
    const M = new Float64Array(n * n);
    body.forEach((r, i) => cols.forEach((j, c) => { if (j >= 0) M[i * n + j] = parseFloat(r[c]); }));

    // Other columns (hemisphere, names) describe the rows
    cols.forEach((j, c) => {
        if (j >= 0 || c === idCol || !String(header[c]).trim()) return;
        data.meta[String(header[c]).trim()] = body.map(r => String(r[c] ?? ""));
    });
    data.format = "square";
    data.ids    = ids;
    data.n      = n;
    setMatrix(data, M);
    return data;
}


// A square matrix straight into numbers, without a table of strings first:
// the header holds the ids, each line an id and its scores. Columns that are
// not ids (hemisphere, names) are kept as row information. Null when the text
// is not laid out that way.
function squareFromText(fileName, body) {
    const lines = body.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 3 || lines.some(l => l.includes("\""))) return null;
    const sep    = lines[0].includes("\t") ? "\t" : ",";
    const header = lines[0].split(sep).map(c => c.trim());
    const lower  = header.map(c => c.toLowerCase());
    if (lower.some(c => QUERY_NAMES.includes(c)) && lower.some(c => TARGET_NAMES.includes(c))) return null;

    let idCol = lower.findIndex(c => ID_NAMES.includes(c) || c === "" || c === "__index_level_0__");
    if (idCol < 0) idCol = 0;
    const n    = lines.length - 1;
    const ids  = new Array(n);
    for (let i = 0; i < n; i++) ids[i] = cleanId(field(lines[i + 1], sep, idCol));
    const at   = new Map(ids.map((id, i) => [id, i]));
    const cols = header.map((c, k) => k === idCol ? -1 : at.get(cleanId(c)) ?? -1);
    if (cols.filter(j => j >= 0).length !== n || at.size !== n) return null;

    const data = emptyDataset(fileName);
    const M    = new Float32Array(n * n);
    const meta = header.map((c, k) => k !== idCol && cols[k] < 0 && c ? [] : null);
    for (let i = 0; i < n; i++) {
        const line = lines[i + 1];
        let start  = 0;
        for (let k = 0; k < header.length; k++) {
            let end = line.indexOf(sep, start);
            if (end < 0) end = line.length;
            const j = cols[k];
            if (j >= 0)        M[i * n + j] = parseFloat(line.slice(start, end));
            else if (meta[k])  meta[k].push(line.slice(start, end).trim());
            start = end + 1;
        }
    }
    meta.forEach((values, k) => { if (values) data.meta[header[k]] = values; });
    data.format = "square";
    data.ids    = ids;
    data.n      = n;
    setMatrix(data, M);
    return data;
}


function field(line, sep, k) {
    let start = 0;
    for (let c = 0; c < k; c++) start = line.indexOf(sep, start) + 1;
    const end = line.indexOf(sep, start);
    return line.slice(start, end < 0 ? line.length : end);
}


// Parquet, read column by column: a square matrix goes straight into
// numbers; anything else (query, target, score rows) through the table path.
async function parquetDataset(fileName, buffer) {
    const { parquetMetadata, parquetRead } = await import("hyparquet");
    const metadata = parquetMetadata(buffer);
    const n        = Number(metadata.num_rows);
    const columns  = new Map();
    await parquetRead({
        file    : buffer,
        metadata,
        onChunk : ({ columnName, columnData, rowStart }) => {
            let col = columns.get(columnName);
            if (!col) {
                col = typeof columnData[0] === "number" ? new Float64Array(n) : new Array(n);
                columns.set(columnName, col);
            }
            for (let i = 0; i < columnData.length; i++) col[rowStart + i] = columnData[i];
        },
    });
    const header = metadata.schema.slice(1).map(e => e.name).filter(c => columns.has(c));
    const lower  = header.map(c => c.toLowerCase());
    const text   = (v) => v === null || v === undefined ? "" : typeof v === "bigint" ? v.toString() : String(v);

    let idCol = lower.findIndex(c => ID_NAMES.includes(c) || c === "__index_level_0__");
    if (idCol < 0) idCol = header.findIndex(c => !(columns.get(c) instanceof Float64Array));
    if (idCol < 0) idCol = 0;
    const ids  = Array.from(columns.get(header[idCol]), v => cleanId(text(v)));
    const at   = new Map(ids.map((id, i) => [id, i]));
    const cols = header.map((c, k) => k === idCol ? -1 : at.get(cleanId(c)) ?? -1);

    if (cols.filter(j => j >= 0).length === n && at.size === n) {
        const data = emptyDataset(fileName);
        const M    = new Float32Array(n * n);
        header.forEach((c, k) => {
            const j   = cols[k];
            const col = columns.get(c);
            if (j >= 0)             for (let i = 0; i < n; i++) M[i * n + j] = Number(col[i]);
            else if (k !== idCol)   data.meta[c] = Array.from(col, text);
        });
        data.format = "square";
        data.ids    = ids;
        data.n      = n;
        setMatrix(data, M);
        return data;
    }
    const body = Array.from({ length : n }, (_, i) => header.map(c => text(columns.get(c)[i])));
    return tableDataset(fileName, { header, rows : body });
}


function tableFromText(body) {
    const all = parseCSV(body);
    return { header : all[0] || [], rows : all.slice(1) };
}


//------------------------------------------------------------------------------
function checkSquare(data) {
    const want = data.n * data.n;
    if (!data.n) throw new Error("No neurons in this file");
    for (const [key, S] of Object.entries(data.scores || {})) {
        if (S.length !== want) throw new Error(`Score set '${key}' has ${S.length} values, expected ${want}`);
    }
    if (data.distance && data.distance.length !== want) throw new Error("Distance matrix is not n x n");
}


//------------------------------------------------------------------------------
// What kind of NBLAST this is, in words, and whether the symmetry matters.
function describe(data) {
    const sets = data.scores ? Object.keys(data.scores) : [];
    data.symmetric = false;

    if (data.kind === "distance") {
        data.layout = "distances";
    } else if (sets.includes("nxr") && sets.includes("nxl")) {
        data.layout = "NxR + NxL (mirrored)";
    } else if (sets.length > 1) {
        data.layout = `${sets.length} score sets`;
    } else {
        const S = data.scores[sets[0]];
        const n = data.n;
        let asym = 0;
        for (let i = 0; i < n && asym < 1e-6; i++) {
            for (let j = i + 1; j < n; j++) asym = Math.max(asym, Math.abs(S[i * n + j] - S[j * n + i]));
        }
        data.symmetric = asym < 1e-6;
        data.layout    = data.symmetric ? "symmetric scores" : "one-way NBLAST";
    }
}


//------------------------------------------------------------------------------
/**
 * One SWC file: node positions and the parent row of every node.
 */
export function parseSWC(body) {
    const nodes = [];
    for (const line of body.split("\n")) {
        const t = line.trim();
        if (!t || t[0] === "#") continue;
        const p = t.split(/\s+/);
        if (p.length < 7) continue;
        nodes.push([+p[0], +p[2], +p[3], +p[4], +p[6]]);
    }
    const rowOf  = new Map(nodes.map((nd, i) => [nd[0], i]));
    const xyz    = new Float32Array(nodes.length * 3);
    const parent = new Int32Array(nodes.length);
    nodes.forEach((nd, i) => {
        xyz[3 * i]     = nd[1];
        xyz[3 * i + 1] = nd[2];
        xyz[3 * i + 2] = nd[3];
        parent[i]      = rowOf.has(nd[4]) ? rowOf.get(nd[4]) : -1;
    });
    return { xyz, parent };
}


//------------------------------------------------------------------------------
/**
 * A mesh as {positions, index}: .bin (float32 vertices then uint32 faces, as
 * the L1 Neuron Atlas writes them), .stl, .obj or .ply.
 */
export async function readMesh(fileName, buffer) {
    const ext = fileName.toLowerCase().split(".").pop();

    if (ext === "bin") {
        const words = buffer.byteLength / 4;
        if (!Number.isInteger(words) || words % 3) throw new Error("Not a vertex + face mesh (.bin)");
        const u = new Uint32Array(buffer);

        // The faces are the longest tail of indices below the vertex count
        let split = -1, high = 0;
        for (let k = words - 3; k >= 3; k -= 3) {
            high = Math.max(high, u[k], u[k + 1], u[k + 2]);
            if (high < k / 3) split = k;
            else if (split > 0) break;
        }
        if (split < 0) throw new Error("Could not find the faces in this .bin mesh");
        return { positions : new Float32Array(buffer, 0, split).slice(), index : u.slice(split) };
    }

    const THREE = await import("three");
    let geometry;
    if (ext === "stl") {
        const { STLLoader } = await import("../vendor/three/STLLoader.js");
        geometry = new STLLoader().parse(buffer);
    } else if (ext === "ply") {
        const { PLYLoader } = await import("../vendor/three/PLYLoader.js");
        geometry = new PLYLoader().parse(buffer);
    } else if (ext === "obj") {
        const { OBJLoader } = await import("../vendor/three/OBJLoader.js");
        const group = new OBJLoader().parse(new TextDecoder().decode(buffer));
        const parts = [];
        group.traverse(o => { if (o.isMesh) parts.push(o.geometry); });
        if (!parts.length) throw new Error("No faces in this .obj");
        const total = parts.reduce((a, g) => a + g.attributes.position.count, 0);
        const pos   = new Float32Array(total * 3);
        let at = 0;
        for (const g of parts) { pos.set(g.attributes.position.array, at); at += g.attributes.position.array.length; }
        geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    } else {
        throw new Error(`Unknown mesh format .${ext} (use .bin, .stl, .obj or .ply)`);
    }
    return { positions : geometry.attributes.position.array,
             index     : geometry.index ? geometry.index.array : null };
}


//------------------------------------------------------------------------------
/**
 * Whether a CSV or parquet file holds an NBLAST ("matrix": square, or query,
 * target, score rows) or an annotation table ("table"), from its header and
 * first column only.
 */
export async function sniffTable(fileName, buffer) {
    const names = [];
    let ids     = [];
    if (fileName.toLowerCase().endsWith(".parquet")) {
        const { parquetMetadata } = await import("hyparquet");
        const metadata = parquetMetadata(buffer);
        names.push(...metadata.schema.slice(1).map(e => e.name));
        const rows = Number(metadata.num_rows);
        const lower = names.map(c => c.toLowerCase());
        if (lower.some(c => QUERY_NAMES.includes(c)) && lower.some(c => TARGET_NAMES.includes(c))) return "matrix";
        return rows >= 3 && names.length - 1 >= rows ? "matrix" : "table";
    }
    const body  = new TextDecoder().decode(buffer);
    const lines = body.split(/\r?\n/).filter(l => l.trim());
    const sep   = (lines[0] || "").includes("\t") ? "\t" : ",";
    names.push(...(lines[0] || "").split(sep).map(c => c.trim().replace(/^"|"$/g, "")));
    ids = lines.slice(1).map(l => cleanId(field(l, sep, 0).replace(/^"|"$/g, "")));
    const lower = names.map(c => c.toLowerCase());
    if (lower.some(c => QUERY_NAMES.includes(c)) && lower.some(c => TARGET_NAMES.includes(c))) return "matrix";
    const known = new Set(ids);
    return ids.length >= 3 && names.filter(c => known.has(cleanId(c))).length === ids.length ? "matrix" : "table";
}


//------------------------------------------------------------------------------
/**
 * Header and rows (text) of a parquet table.
 */
export async function readParquetTable(buffer) {
    const { parquetReadObjects } = await import("hyparquet");
    const records = await parquetReadObjects({ file : buffer });
    const header  = records.length ? Object.keys(records[0]) : [];
    const rows    = records.map(r => header.map(h => {
        const v = r[h];
        return v === null || v === undefined ? "" : typeof v === "bigint" ? v.toString() : String(v);
    }));
    return { header, rows };
}


//------------------------------------------------------------------------------
/**
 * Parquet bytes of a text table.
 */
export async function writeParquetTable(header, rows) {
    const { parquetWriteBuffer } = await import("hyparquet-writer");
    const columnData = header.map((name, c) => ({
        name,
        data : rows.map(r => (r[c] === "" ? null : String(r[c]))),
        type : "STRING",
    }));
    return parquetWriteBuffer({ columnData });
}
