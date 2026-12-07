// Skeletons and neuropil meshes. All skeletons share one line buffer (one draw
// call however many neurons), coloured per vertex; the neurons in focus are
// copied into a small overlay drawn on top. Drawn only when something changes.

import * as THREE from "three";
import { OrbitControls } from "../vendor/three/OrbitControls.js";

//------------------------------------------------------------------------------
// Anterior view with Right on the left of the screen and dorsal up, as in the
// typing figures; dorsal view with anterior down.
const VIEWS = {
    front : { dir : [0, 0, 1],  up : [0, -1, 0] },
    top   : { dir : [0, 1, 0],  up : [0, 0, 1] },
    side  : { dir : [-1, 0, 0], up : [0, -1, 0] },
};

const scratch = new THREE.Color();


//------------------------------------------------------------------------------
export class Viewer {

    constructor(container) {
        this.container = container;
        this.renderer  = new THREE.WebGLRenderer({ antialias : true, alpha : true });
        this.renderer.setPixelRatio(window.devicePixelRatio || 1);
        container.append(this.renderer.domElement);

        this.scene    = new THREE.Scene();
        this.camera   = new THREE.PerspectiveCamera(25, 1, 0.1, 1e7);
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.addEventListener("change", () => this.draw());

        this.group    = new THREE.Group();
        this.meshes   = new THREE.Group();
        this.scene.add(this.meshes, this.group);
        this.ranges   = new Map();
        this.lines    = null;
        this.front    = null;
        this.frontKey = "";
        this.surfaces = new Map();
        this.view     = "front";
        this.flipX    = false;
        this.center   = new THREE.Vector3();
        this.radius   = 1;
        this.box      = new THREE.Box3();

        new ResizeObserver(() => this.resize()).observe(container);
        this.resize();
    }

    //--------------------------------------------------------------------------
    /**
     * Skeletons: Map id -> {xyz, parent}, scaled to microns. rightIds: the
     * Right hemisphere neurons, so the anterior view puts them on the left.
     */
    setSkeletons(skeletons, scale = 1, rightIds = null) {
        this.clearSkeletons();
        if (!skeletons || !skeletons.size) { this.draw(); return; }

        let total = 0;
        for (const { parent } of skeletons.values()) {
            for (let i = 0; i < parent.length; i++) if (parent[i] >= 0) total++;
        }

        // Two vertices per segment, neuron after neuron
        const pos = new Float32Array(total * 6);
        let k = 0;
        let rightX = 0, leftX = 0, nr = 0, nl = 0;
        for (const [id, { xyz, parent }] of skeletons) {
            const start = k / 3;
            for (let i = 0; i < parent.length; i++) {
                const p = parent[i];
                if (p < 0) continue;
                pos[k++] = xyz[3 * i] * scale;
                pos[k++] = xyz[3 * i + 1] * scale;
                pos[k++] = xyz[3 * i + 2] * scale;
                pos[k++] = xyz[3 * p] * scale;
                pos[k++] = xyz[3 * p + 1] * scale;
                pos[k++] = xyz[3 * p + 2] * scale;
            }
            this.ranges.set(id, [start, k / 3 - start]);
            if (rightIds && xyz.length) {
                if (rightIds.has(id)) { rightX += xyz[0] * scale; nr++; } else { leftX += xyz[0] * scale; nl++; }
            }
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        geometry.setAttribute("color", new THREE.BufferAttribute(new Uint8Array(total * 8).fill(255), 4, true));
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        this.box.copy(geometry.boundingBox);

        const material = new THREE.LineBasicMaterial({ vertexColors : true, transparent : true, depthWrite : false });
        this.lines     = new THREE.LineSegments(geometry, material);
        this.group.add(this.lines);

        // Right hemisphere to the left of the screen in the anterior view
        this.flipX = nr && nl ? rightX / nr > leftX / nl : false;
        this.group.scale.x  = this.flipX ? -1 : 1;
        this.meshes.scale.x = this.flipX ? -1 : 1;
        this.frame();
    }

    clearSkeletons() {
        for (const obj of [this.lines, this.front]) {
            if (!obj) continue;
            obj.geometry.dispose();
            obj.material.dispose();
        }
        this.group.clear();
        this.ranges.clear();
        this.lines    = null;
        this.front    = null;
        this.frontKey = "";
        this.box.makeEmpty();
    }

    /**
     * Bounding box of the skeletons, for matching mesh units.
     */
    skeletonSize() {
        return this.box.isEmpty() ? 0 : this.box.getSize(new THREE.Vector3()).length();
    }

    has(id) {
        return this.ranges.has(id);
    }

    get size() {
        return this.ranges.size;
    }

    //--------------------------------------------------------------------------
    /**
     * style(id) -> {color, opacity, visible, front}. Neurons in front are
     * drawn again, opaque, over everything else.
     */
    paint(style) {
        if (!this.lines) return;
        const colors = this.lines.geometry.attributes.color;
        const rgba   = colors.array;
        const front  = [];

        for (const [id, [start, count]] of this.ranges) {
            const s = style(id);
            scratch.set(s.color);
            const r = Math.round(scratch.r * 255);
            const g = Math.round(scratch.g * 255);
            const b = Math.round(scratch.b * 255);
            const a = s.visible ? Math.round(s.opacity * 255) : 0;
            for (let v = 4 * start, end = 4 * (start + count); v < end; v += 4) {
                rgba[v] = r; rgba[v + 1] = g; rgba[v + 2] = b; rgba[v + 3] = a;
            }
            if (s.front && s.visible) front.push([id, r, g, b]);
        }
        colors.needsUpdate = true;
        this.paintFront(front);
        this.draw();
    }

    paintFront(front) {
        const key = front.map(f => f[0]).join(",");
        if (key !== this.frontKey) {
            if (this.front) {
                this.group.remove(this.front);
                this.front.geometry.dispose();
                this.front.material.dispose();
                this.front = null;
            }
            this.frontKey = key;
            if (!front.length) return;

            const all = this.lines.geometry.attributes.position.array;
            let total = 0;
            for (const [id] of front) total += this.ranges.get(id)[1];
            const pos = new Float32Array(total * 3);
            let at = 0;
            for (const [id] of front) {
                const [start, count] = this.ranges.get(id);
                pos.set(all.subarray(3 * start, 3 * (start + count)), at);
                at += 3 * count;
            }
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
            geometry.setAttribute("color", new THREE.BufferAttribute(new Uint8Array(total * 3), 3, true));
            this.front = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors : true }));
            this.front.renderOrder = 2;
            this.group.add(this.front);
        }
        if (!this.front) return;

        const rgb = this.front.geometry.attributes.color.array;
        let at = 0;
        for (const [id, r, g, b] of front) {
            const count = this.ranges.get(id)[1];
            for (let v = 0; v < count; v++, at += 3) { rgb[at] = r; rgb[at + 1] = g; rgb[at + 2] = b; }
        }
        this.front.geometry.attributes.color.needsUpdate = true;
    }

    //--------------------------------------------------------------------------
    /**
     * A translucent surface; the scale is chosen to match the skeletons when
     * the units differ (nm against microns).
     */
    addMesh(name, { positions, index }) {
        this.removeMesh(name);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        if (index) geometry.setIndex(new THREE.BufferAttribute(index, 1));
        geometry.computeBoundingBox();

        const size = geometry.boundingBox.getSize(new THREE.Vector3()).length();
        const skel = this.skeletonSize();
        let scale  = 1;
        if (skel && size) {
            scale = [1, 0.001, 1000].reduce((best, s) =>
                Math.abs(Math.log(size * s / skel)) < Math.abs(Math.log(size * best / skel)) ? s : best, 1);
        }
        if (scale !== 1) geometry.scale(scale, scale, scale);

        const material = new THREE.MeshBasicMaterial({ color : 0x9a9a9a, transparent : true, opacity : 0.12,
                                                       depthWrite : false, side : THREE.DoubleSide });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = -1;
        this.meshes.add(mesh);
        this.surfaces.set(name, mesh);
        if (this.box.isEmpty()) {
            geometry.computeBoundingBox();
            this.box.copy(geometry.boundingBox);
            this.frame();
        }
        this.draw();
        return scale;
    }

    removeMesh(name) {
        const mesh = this.surfaces.get(name);
        if (!mesh) return;
        this.meshes.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
        this.surfaces.delete(name);
        this.draw();
    }

    clearMeshes() {
        for (const name of [...this.surfaces.keys()]) this.removeMesh(name);
    }

    styleMeshes(visible, opacity, color) {
        for (const [name, mesh] of this.surfaces) {
            mesh.visible          = visible.has(name);
            mesh.material.opacity = opacity;
            mesh.material.color.set(color);
        }
        this.draw();
    }

    //--------------------------------------------------------------------------
    frame() {
        if (this.box.isEmpty()) return;
        this.box.getCenter(this.center);
        if (this.flipX) this.center.x *= -1;
        this.radius = Math.max(this.box.getSize(new THREE.Vector3()).length() / 2, 1);
        this.setView(this.view);
    }

    setView(name) {
        this.view = name;
        const v   = VIEWS[name];
        const dir = new THREE.Vector3(...v.dir);
        const d   = this.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.9;
        this.camera.up.set(...v.up);
        this.camera.position.copy(this.center).addScaledVector(dir, -d);
        this.camera.near = d / 100;
        this.camera.far  = d * 100;
        this.camera.updateProjectionMatrix();
        this.controls.target.copy(this.center);
        this.controls.update();
        this.draw();
    }

    setBackground(color) {
        this.scene.background = color ? new THREE.Color(color) : null;
        this.draw();
    }

    //--------------------------------------------------------------------------
    resize() {
        const w = this.container.clientWidth;
        const h = this.container.clientHeight;
        if (!w || !h) return;
        this.renderer.setSize(w, h);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.draw();
    }

    draw() {
        if (this.pending) return;
        this.pending = requestAnimationFrame(() => {
            this.pending = null;
            this.renderer.render(this.scene, this.camera);
        });
    }
}
