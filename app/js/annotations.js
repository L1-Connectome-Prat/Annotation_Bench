// Annotation fields (parallel columns such as Class, Type, prat_cluster,
// volker_cluster), their values and colours, the label of every neuron, undo,
// and the table and session formats used for export and import.

//------------------------------------------------------------------------------
export const SESSION_FORMAT = "annotation-bench-annotations";

const ID_COLUMNS = ["bodyid", "body_id", "id", "neuron_id", "skid", "skeleton_id",
                    "root_id", "rootid", "segment_id"];

export const naturalCompare = (a, b) =>
    String(a).localeCompare(String(b), undefined, { numeric : true, sensitivity : "base" });


//------------------------------------------------------------------------------
export class Annotations {

    constructor() {
        this.fields    = [];
        this.labels    = new Map();
        this.undoStack = [];
        this.redoStack = [];
        this.listeners = new Set();
        this.version   = 0;
    }

    //--------------------------------------------------------------------------
    onChange(listener) {
        this.listeners.add(listener);
    }

    changed(kind = "labels", detail = null) {
        this.version++;
        for (const listener of this.listeners) listener(kind, detail);
    }

    //--------------------------------------------------------------------------
    field(name) {
        return this.fields.find(f => f.name === name) || null;
    }

    uniqueFieldName(base) {
        let name = base.trim() || "field";
        let k    = 2;
        while (this.field(name)) name = `${base}_${k++}`;
        return name;
    }

    addField(name, silent = false) {
        name = this.uniqueFieldName(name);
        this.fields.push({ name, values : [], nextSlot : 0 });
        this.labels.set(name, new Map());
        if (!silent) this.changed("fields");
        return name;
    }

    renameField(oldName, newName) {
        newName = newName.trim();
        const field = this.field(oldName);
        if (!field || !newName || newName === oldName || this.field(newName)) return false;
        field.name = newName;
        this.labels.set(newName, this.labels.get(oldName));
        this.labels.delete(oldName);
        for (const step of [...this.undoStack, ...this.redoStack]) {
            if (step.field === oldName) step.field = newName;
        }
        this.changed("fields");
        return true;
    }

    removeField(name) {
        this.fields    = this.fields.filter(f => f.name !== name);
        this.labels.delete(name);
        this.undoStack = this.undoStack.filter(s => s.field !== name);
        this.redoStack = this.redoStack.filter(s => s.field !== name);
        this.changed("fields");
    }

    //--------------------------------------------------------------------------
    value(fieldName, valueName) {
        const field = this.field(fieldName);
        return field ? field.values.find(v => v.name === valueName) || null : null;
    }

    addValue(fieldName, valueName, color = null, silent = false) {
        const field = this.field(fieldName);
        valueName   = String(valueName).trim();
        if (!field || !valueName) return null;

        let value = this.value(fieldName, valueName);
        if (!value) {
            value = { name : valueName, color, slot : field.nextSlot++ };
            field.values.push(value);
            if (!silent) this.changed("values", fieldName);
        }
        return value;
    }

    renameValue(fieldName, oldName, newName) {
        newName     = String(newName).trim();
        const field = this.field(fieldName);
        const value = this.value(fieldName, oldName);
        if (!field || !value || !newName || newName === oldName) return false;

        // Renaming onto an existing value merges the two
        if (this.value(fieldName, newName)) {
            field.values = field.values.filter(v => v !== value);
        } else {
            value.name = newName;
        }

        const labels = this.labels.get(fieldName);
        for (const [id, v] of labels) if (v === oldName) labels.set(id, newName);
        for (const step of [...this.undoStack, ...this.redoStack]) {
            if (step.field !== fieldName) continue;
            for (const change of step.changes) {
                if (change[1] === oldName) change[1] = newName;
                if (change[2] === oldName) change[2] = newName;
            }
        }
        this.changed("values", fieldName);
        return true;
    }

    removeValue(fieldName, valueName) {
        const field = this.field(fieldName);
        if (!field) return;
        const ids = [...this.labels.get(fieldName)].filter(([, v]) => v === valueName).map(([id]) => id);
        if (ids.length) this.assign(fieldName, ids, null, true);
        field.values = field.values.filter(v => v.name !== valueName);
        this.changed("values", fieldName);
    }

    setColor(fieldName, valueName, color) {
        const value = this.value(fieldName, valueName);
        if (!value) return;
        value.color = color;
        this.changed("values", fieldName);
    }

    moveValue(fieldName, valueName, offset) {
        const field = this.field(fieldName);
        if (!field) return;
        const i = field.values.findIndex(v => v.name === valueName);
        const j = i + offset;
        if (i < 0 || j < 0 || j >= field.values.length) return;
        [field.values[i], field.values[j]] = [field.values[j], field.values[i]];
        this.changed("values", fieldName);
    }

    //--------------------------------------------------------------------------
    get(fieldName, id) {
        const labels = this.labels.get(fieldName);
        return labels ? labels.get(id) ?? null : null;
    }

    /**
     * Label ids with a value (null clears). One undo step.
     */
    assign(fieldName, ids, valueName, silent = false) {
        const labels = this.labels.get(fieldName);
        if (!labels) return 0;
        if (valueName !== null) this.addValue(fieldName, valueName, null, true);

        const changes = [];
        for (const id of ids) {
            const before = labels.get(id) ?? null;
            if (before === valueName) continue;
            changes.push([id, before, valueName]);
            if (valueName === null) labels.delete(id);
            else                    labels.set(id, valueName);
        }

        if (changes.length) {
            this.undoStack.push({ field : fieldName, changes });
            if (this.undoStack.length > 500) this.undoStack.shift();
            this.redoStack = [];
            if (!silent) this.changed("labels", fieldName);
        }
        return changes.length;
    }

    replay(step, forward) {
        const labels = this.labels.get(step.field);
        if (!labels) return;
        for (const [id, before, after] of step.changes) {
            const v = forward ? after : before;
            if (v === null) {
                labels.delete(id);
            } else {
                this.addValue(step.field, v, null, true);
                labels.set(id, v);
            }
        }
    }

    undo() {
        const step = this.undoStack.pop();
        if (!step) return null;
        this.replay(step, false);
        this.redoStack.push(step);
        this.changed("labels", step.field);
        return step;
    }

    redo() {
        const step = this.redoStack.pop();
        if (!step) return null;
        this.replay(step, true);
        this.undoStack.push(step);
        this.changed("labels", step.field);
        return step;
    }

    counts(fieldName) {
        const counts = new Map();
        const labels = this.labels.get(fieldName);
        if (labels) for (const v of labels.values()) counts.set(v, (counts.get(v) || 0) + 1);
        return counts;
    }

    //--------------------------------------------------------------------------
    /**
     * Everything needed to restore the annotations, colours included.
     */
    toSession(dataset = null, extra = {}) {
        const labels = {};
        for (const field of this.fields) {
            labels[field.name] = Object.fromEntries(this.labels.get(field.name));
        }
        return {
            format   : SESSION_FORMAT,
            version  : 1,
            dataset  : dataset,
            exported : new Date().toISOString(),
            fields   : this.fields.map(f => ({
                name   : f.name,
                values : f.values.map(v => ({ name : v.name, color : v.color, slot : v.slot })),
            })),
            labels,
            ...extra,
        };
    }

    loadSession(session) {
        this.fields    = [];
        this.labels    = new Map();
        this.undoStack = [];
        this.redoStack = [];
        const source   = sessionSource(session);
        this.importFields(source, source.fields.map(f => ({ from : f.name, to : f.name, mode : "replace" })), null, true);
        this.changed("fields");
    }

    /**
     * Bring fields in from a session or a table (see sessionSource and
     * tableSource). mapping: [{from, to, mode}], mode "replace" overwrites
     * labels, "fill" only labels neurons without one. Ids not in idSet are
     * skipped. Returns {fields, labelled, skipped}.
     */
    importFields(source, mapping, idSet = null, silent = false) {
        let labelled = 0;
        const skipped = new Set();

        for (const { from, to, mode } of mapping) {
            const incoming = source.fields.find(f => f.name === from);
            if (!incoming) continue;

            let name = to.trim() || from;
            if (!this.field(name)) name = this.addField(name, true);
            const field = this.field(name);

            // Slots past the ones already taken, so colours do not collide
            for (const v of incoming.values) {
                const value = this.addValue(name, v.name, v.color ?? null, true);
                if (value && Number.isInteger(v.slot) && !field.values.some(o => o !== value && o.slot === v.slot)) {
                    value.slot     = v.slot;
                    field.nextSlot = Math.max(field.nextSlot, v.slot + 1);
                }
            }

            const labels = this.labels.get(name);
            for (const [id, v] of Object.entries(source.labels[from] || {})) {
                if (v === null || v === undefined || v === "") continue;
                if (idSet && !idSet.has(id)) { skipped.add(id); continue; }
                if (mode === "fill" && labels.has(id)) continue;
                this.addValue(name, v, null, true);
                labels.set(id, String(v));
                labelled++;
            }
        }

        this.undoStack = [];
        this.redoStack = [];
        if (!silent) this.changed("fields");
        return { labelled, skipped : skipped.size };
    }

    //--------------------------------------------------------------------------
    /**
     * Wide table: one row per id, the id column then every field.
     */
    toTable(ids, meta = {}, metaColumns = []) {
        const header = ["bodyId", ...metaColumns, ...this.fields.map(f => f.name)];
        const rows   = ids.map((id, i) => [
            id,
            ...metaColumns.map(c => meta[c]?.[i] ?? ""),
            ...this.fields.map(f => this.labels.get(f.name).get(id) ?? ""),
        ]);
        return { header, rows };
    }
}


//------------------------------------------------------------------------------
/**
 * A session object as an import source: {fields:[{name, values}], labels}.
 */
export function sessionSource(session) {
    if (!session || session.format !== SESSION_FORMAT) {
        throw new Error("Not an Annotation Bench annotation file");
    }
    return {
        fields : (session.fields || []).map(f => ({
            name   : f.name,
            values : (f.values || []).map(v => typeof v === "string" ? { name : v } : v),
        })),
        labels : session.labels || {},
    };
}


//------------------------------------------------------------------------------
/**
 * A table (header + rows of text) as an import source. The id column is the
 * first one named like an id, else the first column.
 */
export function tableSource(header, rows, skipColumns = []) {
    const lower = header.map(h => String(h).trim().toLowerCase());
    let idCol   = lower.findIndex(h => ID_COLUMNS.includes(h));
    if (idCol < 0) idCol = 0;

    const skip   = new Set(skipColumns.map(c => c.toLowerCase()));
    const fields = [];
    const labels = {};

    header.forEach((name, col) => {
        if (col === idCol || skip.has(lower[col])) return;
        const values = new Set();
        const map    = {};
        for (const row of rows) {
            const id = cleanId(row[idCol]);
            const v  = row[col];
            if (!id || v === null || v === undefined || String(v).trim() === "") continue;
            map[id] = String(v).trim();
            values.add(map[id]);
        }
        fields.push({ name : String(name), values : [...values].sort(naturalCompare).map(v => ({ name : v })) });
        labels[String(name)] = map;
    });

    return { fields, labels, idColumn : header[idCol] };
}


//------------------------------------------------------------------------------
export function cleanId(value) {
    if (value === null || value === undefined) return "";
    let text = String(value).trim();
    if (/^\d+\.0+$/.test(text)) text = text.replace(/\.0+$/, "");
    return text;
}


//------------------------------------------------------------------------------
export function parseCSV(text) {
    const rows = [];
    let row    = [];
    let cell   = "";
    let quoted = false;
    const sep  = text.slice(0, text.indexOf("\n") + 1 || undefined).includes("\t") &&
                 !text.slice(0, text.indexOf("\n") + 1 || undefined).includes(",") ? "\t" : ",";

    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
            else if (c === '"')                   { quoted = false; }
            else                                  { cell += c; }
        } else if (c === '"') {
            quoted = true;
        } else if (c === sep) {
            row.push(cell); cell = "";
        } else if (c === "\n" || c === "\r") {
            if (c === "\r" && text[i + 1] === "\n") i++;
            row.push(cell); cell = "";
            if (row.length > 1 || row[0] !== "") rows.push(row);
            row = [];
        } else {
            cell += c;
        }
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    if (rows.length && rows[0].length) rows[0][0] = rows[0][0].replace(/^﻿/, "");
    return rows;
}


//------------------------------------------------------------------------------
export function toCSV(header, rows) {
    const quote = (v) => {
        const text = v === null || v === undefined ? "" : String(v);
        return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return [header, ...rows].map(r => r.map(quote).join(",")).join("\n") + "\n";
}
