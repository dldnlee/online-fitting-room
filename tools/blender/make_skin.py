"""
Fuse the mannequin's parts into ONE welded mesh and bind it to the ring model, so the sliders can still drive it.

The demo builds the body from rings (tools/export-ring-body.ts dumps them): torso, two legs, two arms and a head, each
a closed loft. They overlap at the hips, the shoulders and the neck, and cannot be joined seamlessly as they stand. This
script (1) turns every part into a closed mesh, (2) takes their union in Blender (exact boolean), (3) rounds the creases
the union leaves at the joints, and (4) records, for every vertex of the result, where it sits on the ring model it came
from: which part, between which two rings, at which angle, and how far off the ring's outline (a few millimetres at
most, in the rounded joints). The demo reads that file (a .glb with those numbers as extra vertex attributes) and, for
any body the sliders make, puts each vertex back at the same place on the new rings. The mesh therefore stays one
seamless surface whatever the sliders say, and the girths stay exactly what the sliders ask for.

Run (Blender 4.2+, no GUI, no add-ons needed):

    blender --background --python tools/blender/make_skin.py -- <female.rings.json> <out.glb> [previewDir]

To change the look by hand: open the .glb (or run with --keep-blend and open the .blend), sculpt, and run the binding
again; whatever you change is stored as the vertex's offset from the rings.

Coordinates: the demo's are cm with x lateral, y up, z front. Blender's are metres with x lateral, y depth (the body
faces -y), z up. glTF's exporter turns Blender's into y up, +z front, which is the demo's again, in metres.
"""
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector

RADIAL = 64
CM = 0.01
WELD_INSET = 0.03  # cm
WELD_DISTANCE = 0.06  # cm: vertices closer than this are one
# Round the creases the union leaves: every vertex within BAND_CM of a joint is smoothed, fading out towards its edge
BAND_CM = 3.0
SEAM_TOLERANCE = 0.15  # cm: a vertex this close to two parts' surfaces at once lies on the joint between them
SMOOTH_ITERATIONS = 24
SURFACE_SMOOTHING = int(os.environ.get("SKIN_SMOOTHING", "30"))  # Taubin passes over the whole surface
SHOULDER_PASSES = int(os.environ.get("SKIN_SHOULDER_PASSES", "40"))
SHOULDER_LIFT = 4.0  # cm above the arm's pivot: about where the shoulder's top is
SHOULDER_RADIUS = 14.0  # cm
PART_NAMES = ("torso", "legL", "legR", "armL", "armR", "head")


# ---------------------------------------------------------------------------------------------------------------
# rings -> closed meshes
# ---------------------------------------------------------------------------------------------------------------

def ring_points(part, inset=0.0):
    """World-space points of every ring of a part: array (rings, RADIAL, 3), demo cm. `inset` pulls the outline in."""
    rings = part["rings"]
    n = len(rings)
    k = np.arange(RADIAL)
    cos = np.cos(2 * math.pi * k / RADIAL)
    sin = np.sin(2 * math.pi * k / RADIAL)
    pts = np.zeros((n, RADIAL, 3))
    for i, ring in enumerate(rings):
        r = np.array(ring["r"]) - inset
        pts[i, :, 0] = ring["cx"] + r * cos
        pts[i, :, 1] = ring["y"]
        pts[i, :, 2] = ring["cz"] + r * sin
    return to_world(part, pts)


def to_world(part, pts):
    if "pivot" not in part:
        return pts
    a = part["angleZ"]
    c, s = math.cos(a), math.sin(a)
    x, y, z = pts[..., 0], pts[..., 1], pts[..., 2]
    out = np.stack([x * c - y * s, x * s + y * c, z], axis=-1)
    return out + np.array(part["pivot"])


def to_local(part, pts):
    if "pivot" not in part:
        return pts
    a = -part["angleZ"]
    q = pts - np.array(part["pivot"])
    c, s = math.cos(a), math.sin(a)
    return np.stack([q[..., 0] * c - q[..., 1] * s, q[..., 0] * s + q[..., 1] * c, q[..., 2]], axis=-1)


def blender_xyz(p):
    """demo cm -> Blender metres"""
    return (p[0] * CM, -p[2] * CM, p[1] * CM)


def loft_bmesh(part):
    # Where a leg meets the pelvis the ring model makes the two outlines coincide exactly (that is what makes the hip run on
    # into the thigh), and a boolean cannot decide between two surfaces that are the same: it leaves slits along the rim.
    # A fraction of a millimetre of inset on the legs makes them cross cleanly; the binding below stores it as an offset.
    pts = ring_points(part, WELD_INSET if part["name"].startswith("leg") else 0.0)
    n = pts.shape[0]
    bm = bmesh.new()
    verts = [[bm.verts.new(blender_xyz(pts[i, k])) for k in range(RADIAL)] for i in range(n)]
    for i in range(n - 1):
        for k in range(RADIAL):
            k2 = (k + 1) % RADIAL
            bm.faces.new((verts[i][k], verts[i][k2], verts[i + 1][k2], verts[i + 1][k]))
    for i, flip in ((0, True), (n - 1, False)):
        ring = part["rings"][i]
        centre_local = np.array([[[ring["cx"], ring["y"], ring["cz"]]]])
        centre = bm.verts.new(blender_xyz(to_world(part, centre_local)[0, 0]))
        for k in range(RADIAL):
            k2 = (k + 1) % RADIAL
            tri = (verts[i][k2], verts[i][k], centre) if flip else (verts[i][k], verts[i][k2], centre)
            bm.faces.new(tri)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def object_from_bmesh(name, bm):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------------------------------------------
# union
# ---------------------------------------------------------------------------------------------------------------

def union_all(objects):
    base = objects[0]
    for other in objects[1:]:
        mod = base.modifiers.new("union", "BOOLEAN")
        mod.operation = "UNION"
        mod.solver = "EXACT"
        mod.object = other
        try:
            mod.use_hole_tolerant = True
        except AttributeError:
            pass
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        mesh = bpy.data.meshes.new_from_object(base.evaluated_get(depsgraph))
        base.modifiers.remove(mod)
        old = base.data
        base.data = mesh
        bpy.data.meshes.remove(old)
        print(f"  union with {other.name}: {len(mesh.vertices)} vertices, {len(mesh.polygons)} faces")
    return base


def report(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    nonmanifold = sum(1 for e in bm.edges if not e.is_manifold)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    # loose islands
    seen = set()
    islands = 0
    for v in bm.verts:
        if v.index in seen:
            continue
        islands += 1
        stack = [v]
        seen.add(v.index)
        while stack:
            cur = stack.pop()
            for e in cur.link_edges:
                o = e.other_vert(cur)
                if o.index not in seen:
                    seen.add(o.index)
                    stack.append(o)
    tiny = sum(1 for f in bm.faces if f.calc_area() < 1e-9)
    print(f"  {len(bm.verts)} vertices, {len(bm.faces)} faces, {nonmanifold} non-manifold edges ({boundary} boundary), {islands} islands, {tiny} tiny faces")
    bm.free()


# ---------------------------------------------------------------------------------------------------------------
# preview
# ---------------------------------------------------------------------------------------------------------------

def render(obj, path, views, size=(700, 900), height=1.7, shade_smooth=True):
    scene = bpy.context.scene
    if shade_smooth:
        for poly in obj.data.polygons:
            poly.use_smooth = True
    for engine in ("BLENDER_WORKBENCH", "WORKBENCH"):
        try:
            scene.render.engine = engine
            break
        except TypeError as error:
            print("render engine", engine, "->", error)
    scene.render.resolution_x, scene.render.resolution_y = size
    scene.render.image_settings.file_format = "PNG"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "SINGLE"
    scene.display.shading.single_color = (0.85, 0.85, 0.85)
    scene.display.shading.show_cavity = False
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    scene.camera = cam
    for name, (azimuth, centre_z, scale) in views.items():
        cam_data.ortho_scale = scale
        a = math.radians(azimuth)
        d = 5.0
        centre = Vector((0, 0, centre_z))
        cam.location = centre + Vector((math.sin(a) * d, -math.cos(a) * d, 0))
        direction = centre - cam.location
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(path, name + ".png")
        bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------------------------------------------
# the union as arrays, and its binding to the ring model
# ---------------------------------------------------------------------------------------------------------------

def mesh_arrays(obj):
    """Vertices (demo cm) and triangles of an object, cleaned of slivers."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    # the union leaves strips of sliver triangles about WELD_INSET wide along the rim of the hip: weld them shut
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=WELD_DISTANCE * CM)
    bmesh.ops.dissolve_degenerate(bm, dist=WELD_DISTANCE * CM * 0.5, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.verts.ensure_lookup_table()
    verts = np.array([(v.co.x * 100, v.co.z * 100, -v.co.y * 100) for v in bm.verts])
    tris = np.array([[v.index for v in f.verts] for f in bm.faces])
    bm.free()
    return verts, tris


def ring_arrays(part):
    rings = part["rings"]
    return (
        np.array([r["y"] for r in rings]),
        np.array([r["cx"] for r in rings]),
        np.array([r["cz"] for r in rings]),
        np.array([r["r"] for r in rings]),
    )


def bind_part(part, verts, margin=0.6):
    """Where each vertex sits on one part of the ring model: between which two rings, at which angle, how far out.

    Returns the score (how far the vertex is from the part's own surface; inf when it is out of the part's reach) and
    the binding: yidx (ring index + the fraction towards the next ring), thidx (angle in ring samples), scale and offset
    (the radius is scale * ring radius + offset; a vertex inside the ring is a share of it, one outside is that far out).
    """
    ys, cx, cz, radii = ring_arrays(part)
    first, last = part["surface"]
    local = to_local(part, verts)
    y = local[:, 1]
    lo, hi = ys[first], ys[last]
    excess = np.maximum(0.0, np.maximum(lo - y, y - hi))
    eligible = excess <= margin
    yc = np.clip(y, lo, hi)
    i = np.clip(np.searchsorted(ys, yc, side="right") - 1, first, last - 1)
    span = ys[i + 1] - ys[i]
    f = np.clip(np.where(span > 1e-9, (yc - ys[i]) / np.where(span > 1e-9, span, 1.0), 0.0), 0.0, 1.0)
    centre_x = cx[i] + (cx[i + 1] - cx[i]) * f
    centre_z = cz[i] + (cz[i + 1] - cz[i]) * f
    ring = radii[i] + (radii[i + 1] - radii[i]) * f[:, None]
    dx, dz = local[:, 0] - centre_x, local[:, 2] - centre_z
    theta = np.mod(np.arctan2(dz, dx), 2 * math.pi)
    kf = theta / (2 * math.pi) * RADIAL
    k0 = np.floor(kf).astype(int) % RADIAL
    k1 = (k0 + 1) % RADIAL
    g = kf - np.floor(kf)
    rows = np.arange(len(verts))
    r0 = ring[rows, k0] * (1 - g) + ring[rows, k1] * g
    rho = np.hypot(dx, dz)
    safe = np.maximum(r0, 1e-6)
    scale = np.minimum(1.0, rho / safe)
    offset = np.maximum(0.0, rho - r0)
    score = np.abs(rho - r0) + excess
    score[~eligible] = np.inf
    return {"score": score, "yidx": i + f, "thidx": kf, "scale": scale, "offset": offset}


def bind(parts, verts):
    per_part = [bind_part(parts[name], verts) for name in PART_NAMES]
    scores = np.stack([b["score"] for b in per_part])  # (parts, vertices)
    # a tie goes to the torso, then the head: so the surface of the pelvis is the torso's, not a hidden plug's
    biased = scores + np.array([0.0, 0.05, 0.05, 0.05, 0.05, 0.02])[:, None]
    order = np.argsort(biased, axis=0)
    rows = np.arange(verts.shape[0])
    part = order[0]
    other = order[1]
    out = {"part": part.astype(float), "second": scores[other, rows], "score": scores[part, rows]}
    for key in ("yidx", "thidx", "scale", "offset"):
        out[key] = np.stack([b[key] for b in per_part])[part, rows]
    return out


def reconstruct(parts, binding):
    """The vertices back from their binding: what the demo does with any ring model."""
    out = np.zeros((len(binding["part"]), 3))
    for pi, name in enumerate(PART_NAMES):
        mask = binding["part"] == pi
        if not mask.any():
            continue
        ys, cx, cz, radii = ring_arrays(parts[name])
        yidx = binding["yidx"][mask]
        i = np.clip(np.floor(yidx).astype(int), 0, len(ys) - 2)
        f = yidx - i
        y = ys[i] + (ys[i + 1] - ys[i]) * f
        centre_x = cx[i] + (cx[i + 1] - cx[i]) * f
        centre_z = cz[i] + (cz[i + 1] - cz[i]) * f
        ring = radii[i] + (radii[i + 1] - radii[i]) * f[:, None]
        kf = binding["thidx"][mask]
        k0 = np.floor(kf).astype(int) % RADIAL
        k1 = (k0 + 1) % RADIAL
        g = kf - np.floor(kf)
        rows = np.arange(len(i))
        r0 = ring[rows, k0] * (1 - g) + ring[rows, k1] * g
        rho = binding["scale"][mask] * r0 + binding["offset"][mask]
        theta = kf / RADIAL * 2 * math.pi
        local = np.stack([centre_x + rho * np.cos(theta), y, centre_z + rho * np.sin(theta)], axis=-1)
        out[mask] = to_world(parts[name], local)
    return out


def adjacency(count, tris):
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    edges = np.unique(np.sort(edges, axis=1), axis=0)
    both = np.concatenate([edges, edges[:, ::-1]])
    degree = np.bincount(both[:, 0], minlength=count).astype(float)
    return both, np.maximum(degree, 1.0)


def taubin(verts, tris, weight, iterations, volume=True):
    """Smooth the vertices by their weight: a shrinking step, then (with `volume`) a growing one, so nothing loses volume."""
    both, degree = adjacency(len(verts), tris)
    out = verts.copy()
    for _ in range(iterations):
        for factor in (0.5, -0.53) if volume else (0.5,):
            total = np.zeros_like(out)
            np.add.at(total, both[:, 0], out[both[:, 1]])
            out += factor * weight[:, None] * (total / degree[:, None] - out)
    return out


def round_joints(verts, tris, binding):
    """Smooth the vertices around the joints (and only those), so that the creases the union leaves become soft."""
    close = (binding["score"] <= SEAM_TOLERANCE) & (binding["second"] <= SEAM_TOLERANCE)
    # where the union cuts one part's surface along another's, the two rows of vertices can be a few millimetres apart, each
    # fitting only its own part: a vertex with an edge to another part's vertex is on the joint as well
    both, _ = adjacency(len(verts), tris)
    crossing = binding["part"][both[:, 0]] != binding["part"][both[:, 1]]
    on_edge = np.zeros(len(verts), dtype=bool)
    on_edge[both[crossing, 0]] = True
    seam = np.where(close | on_edge)[0]
    print(f"  {len(seam)} vertices lie on a joint between two parts ({int(close.sum())} by fit, {int(on_edge.sum())} by edge)")
    tree = mathutils_kdtree(verts[seam])
    dist = np.array([tree.find(tuple(v))[2] for v in verts])
    t = np.clip(dist / BAND_CM, 0.0, 1.0)
    weight = 1.0 - t * t * (3.0 - 2.0 * t)
    print(f"  {int((weight > 0).sum())} vertices are smoothed")
    return taubin(verts, tris, weight, SMOOTH_ITERATIONS), weight


def shoulder_weights(parts, verts):
    """1 round the top of each shoulder, fading out over SHOULDER_RADIUS cm: where the sculpt is a pointed slab."""
    weight = np.zeros(len(verts))
    for name in ("armL", "armR"):
        centre = np.array(parts[name]["pivot"]) + np.array([0.0, SHOULDER_LIFT, 0.0])
        t = np.clip(np.linalg.norm(verts - centre, axis=1) / SHOULDER_RADIUS, 0.0, 1.0)
        weight = np.maximum(weight, 1.0 - t * t * (3.0 - 2.0 * t))
    return weight


def mathutils_kdtree(points):
    from mathutils import kdtree

    tree = kdtree.KDTree(len(points))
    for i, p in enumerate(points):
        tree.insert(tuple(p), i)
    tree.balance()
    return tree


# ---------------------------------------------------------------------------------------------------------------
# glTF
# ---------------------------------------------------------------------------------------------------------------

def export_glb(verts, tris, binding, weight, path):
    mesh = bpy.data.meshes.new("skin")
    mesh.from_pydata([blender_xyz(v) for v in verts], [], tris.tolist())
    mesh.update()
    for name, values in (
        ("_PART", binding["part"]),
        ("_YIDX", binding["yidx"]),
        ("_THIDX", binding["thidx"]),
        ("_SCALE", binding["scale"]),
        ("_OFFSET", binding["offset"]),
        ("_BAND", weight),
    ):
        attribute = mesh.attributes.new(name=name, type="FLOAT", domain="POINT")
        attribute.data.foreach_set("value", values.astype(np.float32))
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new("mannequin", mesh)
    bpy.context.scene.collection.objects.link(obj)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    wanted = dict(
        filepath=path, export_format="GLB", use_selection=True, export_attributes=True, export_normals=False,
        export_materials="NONE", export_texcoords=False, export_apply=False, export_cameras=False, export_lights=False,
    )
    known = bpy.ops.export_scene.gltf.get_rna_type().properties.keys()
    for key in [k for k in wanted if k not in known]:
        print("glTF exporter has no option", key)
        del wanted[key]
    bpy.ops.export_scene.gltf(**wanted)
    return obj


def main():
    argv = sys.argv[sys.argv.index("--") + 1:]
    rings_path, out_path = argv[0], argv[1]
    preview = argv[2] if len(argv) > 2 else None
    data = json.load(open(rings_path))
    parts = {p["name"]: p for p in data["parts"]}

    bpy.ops.wm.read_factory_settings(use_empty=True)
    print("parts -> closed meshes")
    objs = [object_from_bmesh(name, loft_bmesh(parts[name])) for name in ("torso", "head", "legL", "legR", "armL", "armR")]
    for o in objs:
        report(o)
    print("union")
    body = union_all(objs)
    for o in objs[1:]:
        bpy.data.objects.remove(o)
    report(body)

    print("binding to the ring model")
    verts, tris = mesh_arrays(body)
    print(f"  {len(verts)} vertices, {len(tris)} triangles")
    first = bind(parts, verts)
    verts, weight = round_joints(verts, tris, first)
    # A shop mannequin has no detail: take off what is smaller than a few centimetres (the sculpt's ridges and lumps, the
    # banding of the face) and keep the rest. The smoothing does not shrink anything (see taubin); what it changes is
    # stored in the binding as the vertices' offsets from the rings, so the sliders still set the same girths.
    print(f"  smoothing the whole surface ({SURFACE_SMOOTHING} passes)")
    verts = taubin(verts, tris, np.ones(len(verts)), SURFACE_SMOOTHING)
    # the sculpt's shoulders are a flat slab with pointed ends: round them off like a shoulder
    print(f"  rounding the shoulders ({SHOULDER_PASSES} passes)")
    # plain Laplacian smoothing here, not Taubin's: it takes a convex corner back, where Taubin keeps anything that large
    verts = taubin(verts, tris, shoulder_weights(parts, verts), SHOULDER_PASSES, volume=False)
    binding = bind(parts, verts)
    rebuilt = reconstruct(parts, binding)
    error = np.linalg.norm(rebuilt - verts, axis=1)
    print(f"  worst error putting the vertices back from the binding: {error.max():.5f} cm")
    offsets = binding["offset"]
    inside = 1.0 - binding["scale"]
    print(f"  offsets from the ring surfaces: max {offsets.max():.3f} cm outside, up to {inside.max():.3f} of the radius inside;"
          f" {int((binding['score'] > 0.5).sum())} vertices more than 5 mm off any part's surface")
    for pi, name in enumerate(PART_NAMES):
        print(f"  {name}: {int((binding['part'] == pi).sum())} vertices")

    skin = export_glb(verts, tris, binding, weight, out_path)
    print("wrote", out_path, os.path.getsize(out_path), "bytes")
    if preview:
        os.makedirs(preview, exist_ok=True)
        body.hide_render = True
        render(skin, preview, {
            "front": (0, 0.85, 1.9), "side": (90, 0.85, 1.9),
            "hip_front": (25, 0.8, 0.7), "hip_side": (80, 0.8, 0.7),
            "shoulder": (35, 1.3, 0.7), "neck": (30, 1.5, 0.5),
        })


main()
