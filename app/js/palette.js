// Categorical colours: the dendrogram palette of connectome_analysis
// (plotting/clusters.py build_dendrogram, Sasha Trubetskoy's set), in its
// order. A value keeps its slot, so its colour follows it through every tree.

//------------------------------------------------------------------------------
const PALETTE = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4",
                 "#42d4f4", "#f032e6", "#bfef45", "#fabed4", "#469990",
                 "#dcbeff", "#9A6324", "#800000", "#aaffc3", "#808000",
                 "#ffd8b1", "#000075", "#a9a9a9"];


//------------------------------------------------------------------------------
export function slotColor(slot) {
    return PALETTE[slot % PALETTE.length];
}


//------------------------------------------------------------------------------
export function valueColor(value) {
    if (!value) return null;
    return value.color || slotColor(value.slot ?? 0);
}
