/**
 * A layer of many polylines (ground tracks or orbit paths) drawn as one batched
 * Cesium Primitive.
 *
 * PolylineCollection does per-polyline work on every rendered frame (material id
 * serialisation, bounding-sphere unions): ~20–50 ms per frame with 1,000 tracks even when
 * nothing changed. A batched Primitive costs almost nothing per frame, builds its
 * geometry on Cesium's worker threads, and takes per-satellite colors as instance
 * attributes, so recoloring needs no rebuild.
 *
 * Changing the set of paths or their positions rebuilds the batch asynchronously. The
 * previous primitive stays visible until the new one is ready, and a build in flight is
 * never restarted: changes that arrive meanwhile are folded into the next build.
 */

import * as Cesium from 'cesium';

type Entry = {
  positions: Cesium.Cartesian3[];
  color: Cesium.Color;
  /** Instance id; picking returns it, so it carries the satellite id. */
  pickId: { satId: string };
};

export class PathLayer {
  private readonly entries = new Map<string, Entry>();
  private current: Cesium.Primitive | null = null;
  private currentIds = new Map<string, { satId: string }>();
  private pending: Cesium.Primitive | null = null;
  private pendingIds = new Map<string, { satId: string }>();
  /** The set of paths or their positions changed since the last build started. */
  private dirty = false;
  /** A color changed while a build was in flight. */
  private colorsDirty = false;

  constructor(
    private readonly collection: Cesium.PrimitiveCollection,
    private readonly width: number
  ) {}

  setPositions(id: string, positions: Cesium.Cartesian3[], color: Cesium.Color): void {
    const entry = this.entries.get(id);
    if (entry) {
      entry.positions = positions;
      entry.color = color;
    } else {
      this.entries.set(id, { positions, color, pickId: { satId: id } });
    }
    this.dirty = true;
  }

  setColor(id: string, color: Cesium.Color): void {
    const entry = this.entries.get(id);
    if (!entry || Cesium.Color.equals(entry.color, color)) return;
    entry.color = color;
    if (this.pending) this.colorsDirty = true;
    this.writeColor(id, color);
  }

  remove(id: string): void {
    if (this.entries.delete(id)) this.dirty = true;
  }

  /** True while a build is in flight or waiting; the caller should keep rendering. */
  get busy(): boolean {
    return this.pending !== null || this.dirty;
  }

  /** Call once per frame (scene.preUpdate). Returns true if what's drawn changed. */
  tick(): boolean {
    let changed = false;
    if (this.pending?.ready) {
      if (this.current) this.collection.remove(this.current); // also destroys it
      this.current = this.pending;
      this.currentIds = this.pendingIds;
      this.pending = null;
      if (this.colorsDirty) {
        this.colorsDirty = false;
        for (const [id, entry] of this.entries) this.writeColor(id, entry.color);
      }
      changed = true;
    }
    if (this.dirty && !this.pending) changed = this.build() || changed;
    return changed;
  }

  private writeColor(id: string, color: Cesium.Color): void {
    const pickId = this.currentIds.get(id);
    if (!this.current || !pickId) return;
    const attributes = this.current.getGeometryInstanceAttributes(pickId) as
      | { color: Uint8Array | number[] }
      | undefined;
    if (attributes) attributes.color = Cesium.ColorGeometryInstanceAttribute.toValue(color);
  }

  private build(): boolean {
    this.dirty = false;
    this.colorsDirty = false;
    const instances: Cesium.GeometryInstance[] = [];
    const ids = new Map<string, { satId: string }>();
    for (const [id, entry] of this.entries) {
      if (entry.positions.length < 2) continue;
      ids.set(id, entry.pickId);
      instances.push(
        new Cesium.GeometryInstance({
          id: entry.pickId,
          geometry: new Cesium.PolylineGeometry({
            positions: entry.positions,
            width: this.width,
            vertexFormat: Cesium.PolylineColorAppearance.VERTEX_FORMAT,
            // Positions are already dense (~200 per orbit); no extra subdivision.
            arcType: Cesium.ArcType.NONE,
          }),
          attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(entry.color) },
        })
      );
    }
    if (instances.length === 0) {
      if (!this.current) return false;
      this.collection.remove(this.current);
      this.current = null;
      this.currentIds = new Map();
      return true;
    }
    this.pendingIds = ids;
    this.pending = this.collection.add(
      new Cesium.Primitive({
        geometryInstances: instances,
        appearance: new Cesium.PolylineColorAppearance({ translucent: true }),
        asynchronous: true,
      })
    );
    return false;
  }
}
