// Distances from raw NBLAST scores, grouped leaves, and hierarchical
// clustering that gives the same tree as scipy.cluster.hierarchy.linkage.

//------------------------------------------------------------------------------
export const SYMMETRY = {
    min  : "Min (both directions must match)",
    mean : "Mean of both directions",
    max  : "Max (either direction)",
    geo  : "Geometric mean",
};

export const COMBINE = {
    mean : "Mean of sets",
    min  : "Min of sets",
    max  : "Max of sets",
};

export const LINKAGE = {
    ward     : "Ward",
    average  : "Average (UPGMA)",
    complete : "Complete",
    single   : "Single",
    weighted : "Weighted (WPGMA)",
};

export const LEAF_ORDER = {
    ascending  : "Closer branch first (connectome_analysis)",
    none       : "As merged (scipy default)",
    descending : "Farther branch first",
};

export const GROUP_DISTANCE = {
    mean : "Mean of pairs",
    min  : "Closest pair",
    max  : "Farthest pair",
    prat : "prat_similarity",
};


//------------------------------------------------------------------------------
function symmetricScore(a, b, mode) {
    if (mode === "min") return Math.min(a, b);
    if (mode === "max") return Math.max(a, b);
    if (mode === "geo") return Math.sqrt(Math.max(a, 0) * Math.max(b, 0));
    return (a + b) / 2;
}


//------------------------------------------------------------------------------
/**
 * Square distance matrix (Float64Array, n * n) from a dataset.
 *
 * Every score set is made symmetric on its own, the sets are combined
 * ("mean", "min", "max" or the name of one set), and distance = 1 - score.
 * A dataset that only holds a distance matrix returns that matrix (read only).
 */
export function buildDistance(dataset, symmetry = "min", combine = "mean") {
    const n = dataset.n;

    if (dataset.distance) {
        return dataset.distance;
    }

    let names = Object.keys(dataset.scores);
    if (names.includes(combine)) names = [combine];

    const out   = new Float64Array(n * n);
    const count = names.length;

    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            let value = combine === "min" ? Infinity : combine === "max" ? -Infinity : 0;
            for (const name of names) {
                const S = dataset.scores[name];
                const s = symmetricScore(S[i * n + j], S[j * n + i], symmetry);
                if (combine === "min")      value = Math.min(value, s);
                else if (combine === "max") value = Math.max(value, s);
                else                        value += s / count;
            }
            const d = 1 - value;
            out[i * n + j] = d;
            out[j * n + i] = d;
        }
    }
    return out;
}


//------------------------------------------------------------------------------
/**
 * Units (leaves) for the tree: one per neuron, or one per value of a field.
 *
 * labelOf(i) gives the neuron's value in the grouping field (or null). Neurons
 * without a value stay single leaves.
 */
export function buildUnits(n, labelOf = null) {
    const units = [];
    const byKey = new Map();

    for (let i = 0; i < n; i++) {
        const key = labelOf ? labelOf(i) : null;
        if (key === null || key === undefined || key === "") {
            units.push({ members : [i], label : null });
            continue;
        }
        if (!byKey.has(key)) {
            byKey.set(key, units.length);
            units.push({ members : [], label : key });
        }
        units[byKey.get(key)].members.push(i);
    }
    return units;
}


//------------------------------------------------------------------------------
/**
 * Distance between units (m * m) from the neuron distances D (n * n).
 */
export function unitDistance(D, n, units, mode = "mean", pseudoPairs = 6) {
    const m = units.length;

    // One leaf per neuron, in order: the matrix itself (linkage only reads it)
    if (m === n && units.every((u, a) => u.members.length === 1 && u.members[0] === a)) {
        return D;
    }
    const out = new Float64Array(m * m);

    if (units.every(u => u.members.length === 1)) {
        for (let a = 0; a < m; a++) {
            const i = units[a].members[0];
            for (let b = 0; b < m; b++) out[a * m + b] = D[i * n + units[b].members[0]];
        }
        return out;
    }

    for (let a = 0; a < m; a++) {
        for (let b = a + 1; b < m; b++) {
            let sum = 0, lo = Infinity, hi = -Infinity;
            for (const i of units[a].members) {
                for (const j of units[b].members) {
                    const d = D[i * n + j];
                    sum += d;
                    if (d < lo) lo = d;
                    if (d > hi) hi = d;
                }
            }
            const pairs = units[a].members.length * units[b].members.length;
            const value = mode === "min" ? lo : mode === "max" ? hi : sum / pairs;
            out[a * m + b] = value;
            out[b * m + a] = value;
        }
    }

    if (mode === "prat") pratSimilarity(D, n, units, out, pseudoPairs);
    return out;
}


//------------------------------------------------------------------------------
// Prat: mean distance between two groups minus their mean spread, clipped at
// zero. The spread is pulled toward the median spread by pseudo pairs.
function pratSimilarity(D, n, units, mean, pseudoPairs) {
    const m      = units.length;
    const spread = new Float64Array(m).fill(NaN);

    for (let a = 0; a < m; a++) {
        const members = units[a].members;
        if (members.length < 2) continue;
        let sum = 0, pairs = 0;
        for (let x = 0; x < members.length; x++) {
            for (let y = x + 1; y < members.length; y++) {
                sum += D[members[x] * n + members[y]];
                pairs++;
            }
        }
        spread[a] = sum / pairs;
    }

    const known = Array.from(spread).filter(Number.isFinite);
    let median;
    if (known.length) {
        median = medianOf(known);
    } else {
        const all = [];
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) all.push(D[i * n + j]);
        median = medianOf(all);
    }

    for (let a = 0; a < m; a++) {
        const size  = units[a].members.length;
        const pairs = size * (size - 1) / 2;
        const value = Number.isFinite(spread[a]) ? spread[a] : median;
        spread[a] = (pairs * value + pseudoPairs * median) / (pairs + pseudoPairs);
    }

    for (let a = 0; a < m; a++) {
        for (let b = a + 1; b < m; b++) {
            const value = Math.max(mean[a * m + b] - (spread[a] + spread[b]) / 2, 0);
            mean[a * m + b] = value;
            mean[b * m + a] = value;
        }
    }
}


//------------------------------------------------------------------------------
function medianOf(values) {
    const sorted = Float64Array.from(values).sort();
    const mid    = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}


//------------------------------------------------------------------------------
function updateDistance(method, dxi, dyi, dxy, nx, ny, ni) {
    switch (method) {
        case "single"   : return Math.min(dxi, dyi);
        case "complete" : return Math.max(dxi, dyi);
        case "average"  : return (nx * dxi + ny * dyi) / (nx + ny);
        case "weighted" : return (dxi + dyi) / 2;
        case "ward"     : {
            const t = 1 / (nx + ny + ni);
            return Math.sqrt((ni + nx) * t * dxi * dxi +
                             (ni + ny) * t * dyi * dyi -
                             ni * t * dxy * dxy);
        }
    }
    throw new Error(`Unknown linkage method '${method}'`);
}


//------------------------------------------------------------------------------
/**
 * Linkage matrix of a square distance matrix (m * m), as scipy returns it:
 * array of [left, right, height, size], clusters numbered from m upward.
 *
 * Nearest-neighbour chain, then a stable sort by height and the union-find
 * relabelling of scipy's nn_chain.
 */
export function linkage(Dsq, m, method = "ward") {
    if (m < 2) return [];

    const raw = method === "single" ? singleLinkage(Dsq, m) : nnChain(Dsq, m, method);

    // Stable sort by height, then number the clusters as scipy does
    const order = raw.map((_, i) => i).sort((a, b) => raw[a][2] - raw[b][2] || a - b);
    const Z     = order.map(i => raw[i].slice());

    const parent = new Int32Array(2 * m - 1).map((_, i) => i);
    const csize  = new Float64Array(2 * m - 1).fill(1);
    const find   = (x) => {
        let root = x;
        while (parent[root] !== root) root = parent[root];
        while (parent[x] !== root) { const next = parent[x]; parent[x] = root; x = next; }
        return root;
    };

    let next = m;
    for (const row of Z) {
        const a = find(row[0]), b = find(row[1]);
        row[0] = Math.min(a, b);
        row[1] = Math.max(a, b);
        parent[a] = next;
        parent[b] = next;
        csize[next] = csize[a] + csize[b];
        row[3] = csize[next];
        next++;
    }
    return Z;
}


//------------------------------------------------------------------------------
// Minimum spanning tree (Prim), scipy's route for single linkage.
function singleLinkage(D, m) {
    const raw    = [];
    const merged = new Uint8Array(m);
    const best   = new Float64Array(m).fill(Infinity);
    let x        = 0;

    for (let k = 0; k < m - 1; k++) {
        let y = 0, current = Infinity;
        merged[x] = 1;
        for (let i = 0; i < m; i++) {
            if (merged[i]) continue;
            const d = D[x * m + i];
            if (best[i] > d) best[i] = d;
            if (best[i] < current) { y = i; current = best[i]; }
        }
        raw.push([x, y, current, 0]);
        x = y;
    }
    return raw;
}


//------------------------------------------------------------------------------
function nnChain(Dsq, m, method) {
    const D    = Float64Array.from(Dsq);
    const size = new Float64Array(m).fill(1);
    const raw  = [];
    const chain = new Int32Array(m);
    let length  = 0;

    for (let k = 0; k < m - 1; k++) {
        let x = 0, y = 0, best = Infinity;

        if (length === 0) {
            length = 1;
            for (let i = 0; i < m; i++) {
                if (size[i] > 0) { chain[0] = i; break; }
            }
        }

        while (true) {
            x = chain[length - 1];
            if (length > 1) {
                y    = chain[length - 2];
                best = D[x * m + y];
            } else {
                best = Infinity;
            }

            for (let i = 0; i < m; i++) {
                if (size[i] === 0 || i === x) continue;
                const d = D[x * m + i];
                if (d < best) { best = d; y = i; }
            }

            if (length > 1 && y === chain[length - 2]) break;
            chain[length] = y;
            length++;
        }

        length -= 2;
        if (x > y) [x, y] = [y, x];

        const nx = size[x], ny = size[y];
        raw.push([x, y, best, nx + ny]);
        size[x] = 0;
        size[y] = nx + ny;

        for (let i = 0; i < m; i++) {
            const ni = size[i];
            if (ni === 0 || i === y) continue;
            const d = updateDistance(method, D[i * m + x], D[i * m + y], best, nx, ny, ni);
            D[i * m + y] = d;
            D[y * m + i] = d;
        }
    }
    return raw;
}


//------------------------------------------------------------------------------
/**
 * The drawn tree: leaf order as scipy's dendrogram (distance_sort "ascending",
 * "descending" or none), and for every node its children, height, the leaf
 * rows under it and its y.
 */
export function layoutTree(Z, m, leafOrder = "none") {
    const total   = 2 * m - 1;
    const left    = new Int32Array(total).fill(-1);
    const right   = new Int32Array(total).fill(-1);
    const height  = new Float64Array(total);
    const first   = new Int32Array(total);
    const last    = new Int32Array(total);
    const y       = new Float64Array(total);
    const order   = [];
    const rowOf   = new Int32Array(m);

    Z.forEach((row, k) => {
        left[m + k]   = row[0];
        right[m + k]  = row[1];
        height[m + k] = row[2];
    });

    // Which child is drawn first
    if (leafOrder === "ascending" || leafOrder === "descending") {
        for (let node = m; node < total; node++) {
            const a  = left[node], b = right[node];
            const da = a < m ? 0 : height[a];
            const db = b < m ? 0 : height[b];
            const swap = leafOrder === "ascending" ? da > db : !(da > db);
            if (swap) {
                left[node]  = b;
                right[node] = a;
            }
        }
    }

    const root = m === 1 ? 0 : total - 1;

    // Leaf order without recursion
    const stack = [root];
    while (stack.length) {
        const node = stack.pop();
        if (node < m) {
            rowOf[node] = order.length;
            order.push(node);
        } else {
            stack.push(right[node]);
            stack.push(left[node]);
        }
    }

    for (let node = 0; node < total; node++) {
        if (node < m) {
            first[node] = last[node] = rowOf[node];
            y[node]     = rowOf[node];
        }
    }
    for (let node = m; node < total; node++) {
        first[node] = Math.min(first[left[node]], first[right[node]]);
        last[node]  = Math.max(last[left[node]],  last[right[node]]);
        y[node]     = (y[left[node]] + y[right[node]]) / 2;
    }

    return { m, root, left, right, height, first, last, y, order, rowOf,
             maxHeight : m > 1 ? height[root] : 1 };
}


//------------------------------------------------------------------------------
/**
 * Flat clusters at a height: cluster number (from 1, in leaf order) per unit.
 */
export function cutTree(tree, threshold) {
    const cluster = new Int32Array(tree.m);
    let next      = 0;
    const stack   = [tree.root];
    const tops    = [];

    while (stack.length) {
        const node = stack.pop();
        if (node < tree.m || tree.height[node] <= threshold) {
            tops.push(node);
        } else {
            stack.push(tree.left[node], tree.right[node]);
        }
    }

    tops.sort((a, b) => tree.first[a] - tree.first[b]);
    for (const node of tops) {
        next++;
        for (let row = tree.first[node]; row <= tree.last[node]; row++) {
            cluster[tree.order[row]] = next;
        }
    }
    return cluster;
}
