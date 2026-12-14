"""
Export the mannequin as a blend-shape character: one sculpted base body per sex plus the artist-made MakeHuman
targets that reshape it (weight, muscle, bust, belly, hips, limbs, lengths), the way a game's character creator works.

The demo (apps/demo-web/src/morphBody.ts) adds the targets on the CPU, solves their amounts so that every girth
slider is met exactly, subdivides the result once (Catmull-Clark) and draws it. Nothing of MPFB ships to the browser
except this file's output: the meshes derive from MakeHuman's CC0 base assets.

Run (Blender 5.x with the MPFB extension, no GUI, *without* --factory-startup so the extension loads):

    blender --background --python tools/blender/make_morph_body.py -- apps/demo-web/public/models [previewDir]

Writes female.morph.bin and male.morph.bin (same topology, so a body between the two is a blend of both).

What is done to the MakeHuman body, the same way to the base and to every target (each step is linear in the
vertex positions, so a target's delta is exact: delta = F(base + target) - F(base)):
  1. posed: arms lowered from MakeHuman's A-pose to hang relaxed at the sides (the rig's own skin weights);
  2. a shop mannequin's head and chest: the face's features, the ears and the nipples are smoothed away and the
     eye openings closed (a fixed Laplacian smoothing over a painted region, and a fan over each hole);
  3. converted to the demo's frame: centimetres, x lateral (the body's left is +x), y up, z to the front.

File layout (little-endian): "MRPH" magic, u32 version, u32 header length, the header as UTF-8 JSON, padding to 4
bytes, then the binary blocks the header lists (offset/length relative to the start of the binary area).
"""
import json
import math
import os
import struct
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

try:
    from bl_ext.blender_org.mpfb.services.humanservice import HumanService
    from bl_ext.blender_org.mpfb.services.targetservice import TargetService
    from bl_ext.blender_org.mpfb.services.locationservice import LocationService
    from bl_ext.blender_org.mpfb.entities.objectproperties import HumanObjectProperties
except ImportError:  # extension installed as a legacy add-on
    from mpfb.services.humanservice import HumanService
    from mpfb.services.targetservice import TargetService
    from mpfb.services.locationservice import LocationService
    from mpfb.entities.objectproperties import HumanObjectProperties

VERSION = 1

# ---------------------------------------------------------------------------------------------------------------
# the base bodies: young adults with MakeHuman's "ideal" proportions, a little toned
# ---------------------------------------------------------------------------------------------------------------

BASE = {
    "female": {"gender": 0.0, "age": 0.5, "muscle": 0.55, "weight": 0.45, "proportions": 1.0, "height": 0.5,
               "cupsize": 0.5, "firmness": 0.6},
    "male": {"gender": 1.0, "age": 0.5, "muscle": 0.6, "weight": 0.45, "proportions": 1.0, "height": 0.5,
             "cupsize": 0.5, "firmness": 0.5},
}
RACE = {"asian": 1 / 3, "caucasian": 1 / 3, "african": 1 / 3}

# Macro changes exported as targets (the delta from the base to the base with this one macro moved).
MACROS = {
    "weight+": ("weight", 1.0),
    "weight-": ("weight", 0.0),
    "muscle+": ("muscle", 1.0),
    "muscle-": ("muscle", 0.0),
    "cup+": ("cupsize", 1.0),
    "cup-": ("cupsize", 0.0),
    "firm+": ("firmness", 1.0),
    "firm-": ("firmness", 0.0),
}

# Plain targets exported (file under data/targets, without .target.gz). A pair name+/name- is one control.
TARGETS = {
    "bust+": "torso/measure-bust-circ-incr",
    "bust-": "torso/measure-bust-circ-decr",
    "underbust+": "torso/measure-underbust-circ-incr",
    "underbust-": "torso/measure-underbust-circ-decr",
    "waist+": "torso/measure-waist-circ-incr",
    "waist-": "torso/measure-waist-circ-decr",
    "hips+": "torso/measure-hips-circ-incr",
    "hips-": "torso/measure-hips-circ-decr",
    "shoulder+": "torso/measure-shoulder-dist-incr",
    "shoulder-": "torso/measure-shoulder-dist-decr",
    "back+": "torso/measure-napetowaist-dist-incr",
    "back-": "torso/measure-napetowaist-dist-decr",
    "upperarmLen+": "arms/measure-upperarm-length-incr",
    "upperarmLen-": "arms/measure-upperarm-length-decr",
    "lowerarmLen+": "arms/measure-lowerarm-length-incr",
    "lowerarmLen-": "arms/measure-lowerarm-length-decr",
    "upperarm+": "arms/measure-upperarm-circ-incr",
    "upperarm-": "arms/measure-upperarm-circ-decr",
    "upperlegLen+": "legs/measure-upperleg-height-incr",
    "upperlegLen-": "legs/measure-upperleg-height-decr",
    "lowerlegLen+": "legs/measure-lowerleg-height-incr",
    "lowerlegLen-": "legs/measure-lowerleg-height-decr",
    "thigh+": "legs/measure-thigh-circ-incr",
    "thigh-": "legs/measure-thigh-circ-decr",
    "calf+": "legs/measure-calf-circ-incr",
    "calf-": "legs/measure-calf-circ-decr",
    "neck+": "neck/measure-neck-circ-incr",
    "neck-": "neck/measure-neck-circ-decr",
    "neckLen+": "neck/measure-neck-height-incr",
    "neckLen-": "neck/measure-neck-height-decr",
    "belly+": "stomach/stomach-pregnant-incr",
    "belly-": "stomach/stomach-pregnant-decr",
    "buttocks+": "buttocks/buttocks-volume-incr",
    "buttocks-": "buttocks/buttocks-volume-decr",
    "breastLift+": "breast/breast-trans-up",
    "breastLift-": "breast/breast-trans-down",
    "hipWidth+": "hip/hip-scale-horiz-incr",
    "hipWidth-": "hip/hip-scale-horiz-decr",
    "vshape+": "torso/torso-vshape-incr",
    "vshape-": "torso/torso-vshape-decr",
}

# The arms hang this far out from vertical (degrees), the elbow bent this much forward.
ARM_HANG_DEG = 7.0
ELBOW_BEND_DEG = 9.0
# Ankles this far apart, centre to centre (MakeHuman stands with its feet wide apart).
LEG_GAP_CM = 17.0
# Finger flex at the three joints (degrees, about each bone's own x axis), and the spread taken out of each finger.
FINGER_CURL = {1: (8, 10, 6), 2: (10, 14, 10), 3: (12, 16, 12), 4: (14, 18, 12), 5: (16, 20, 14)}
FINGER_SPREAD = {2: 0, 3: 0, 4: 0, 5: 0}
THUMB_IN = 0.35  # share of the way from the thumb's rest direction to the index finger's

# Mannequin finish: the nipples and the groin are faired away (see fair()), as on a shop mannequin. The face is
# MakeHuman's own sculpt, with its eyeballs.
NIPPLE_RADIUS = 3.2  # cm round the tip of each nipple

CM = 100.0


# ---------------------------------------------------------------------------------------------------------------
# MakeHuman human, posed
# ---------------------------------------------------------------------------------------------------------------

def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)


def set_macros(body, macros):
    for key, value in macros.items():
        HumanObjectProperties.set_value(key, value, entity_reference=body)
    for key, value in RACE.items():
        HumanObjectProperties.set_value(key, value, entity_reference=body)
    TargetService.reapply_macro_details(body, remove_zero_weight_targets=False)


def make_human(sex):
    info = TargetService.get_default_macro_info_dict()
    info.update(BASE[sex])
    info["race"] = dict(RACE)
    body = HumanService.create_human(
        mask_helpers=False, detailed_helpers=True, extra_vertex_groups=True, feet_on_ground=True, scale=0.1,
        macro_detail_dict=info,
    )
    rig = HumanService.add_builtin_rig(body, "default", import_weights=True)
    return body, rig


def rotate_bone_world(rig, bone_name, rotation, pivot):
    """Rotate a pose bone (and so its children) by a world-space rotation about a world-space point."""
    pb = rig.pose.bones[bone_name]
    world = rig.matrix_world
    m = world.inverted() @ Matrix.Translation(pivot) @ rotation.to_matrix().to_4x4() @ Matrix.Translation(-pivot) @ world
    pb.matrix = m @ pb.matrix
    bpy.context.view_layer.update()


def bone_head(rig, name):
    return rig.matrix_world @ rig.pose.bones[name].head


def pose_arms(rig):
    """Lower the arms from the A-pose to hang at the sides, the elbows a little bent, palms towards the thighs."""
    for side, sx in (("L", 1.0), ("R", -1.0)):
        shoulder = bone_head(rig, f"upperarm01.{side}")
        elbow = bone_head(rig, f"lowerarm01.{side}")
        want = Vector((sx * math.sin(math.radians(ARM_HANG_DEG)), 0.0, -math.cos(math.radians(ARM_HANG_DEG))))
        q = (elbow - shoulder).normalized().rotation_difference(want)
        # a little of the swing at the shoulder blade too: the deltoid then rounds over instead of folding
        part = q.slerp(q.__class__(), 0.85)  # 15 % of the rotation
        rotate_bone_world(rig, f"shoulder01.{side}", part, bone_head(rig, f"shoulder01.{side}"))
        shoulder = bone_head(rig, f"upperarm01.{side}")
        elbow = bone_head(rig, f"lowerarm01.{side}")
        q = (elbow - shoulder).normalized().rotation_difference(want)
        rotate_bone_world(rig, f"upperarm01.{side}", q, shoulder)
        # the forearm: in line with the upper arm, then bent forward at the elbow
        elbow = bone_head(rig, f"lowerarm01.{side}")
        wrist = bone_head(rig, f"wrist.{side}")
        upper = (elbow - bone_head(rig, f"upperarm01.{side}")).normalized()
        axis = upper.cross(Vector((0, -1, 0))).normalized()  # front is -y in Blender; this turns `upper` frontwards
        fore = (Matrix.Rotation(math.radians(ELBOW_BEND_DEG), 3, axis) @ upper).normalized()
        q = (wrist - elbow).normalized().rotation_difference(fore)
        rotate_bone_world(rig, f"lowerarm01.{side}", q, elbow)


def pose_legs(rig):
    """Bring the feet in from MakeHuman's wide stance, so the ankles are LEG_GAP_CM apart (centre to centre)."""
    hip_l, hip_r = bone_head(rig, "upperleg01.L"), bone_head(rig, "upperleg01.R")
    for side, sx, hip in (("L", 1.0, hip_l), ("R", -1.0, hip_r)):
        ankle = bone_head(rig, f"foot.{side}")
        want_x = sx * LEG_GAP_CM / 2 / CM
        leg = ankle - hip
        target = Vector((want_x - hip.x, leg.y, leg.z)).normalized() * leg.length
        q = leg.normalized().rotation_difference(target.normalized())
        rotate_bone_world(rig, f"upperleg01.{side}", q, hip)
        # keep the sole flat on the ground: turn the foot back by the same amount
        rotate_bone_world(rig, f"foot.{side}", q.inverted(), bone_head(rig, f"foot.{side}"))


def pose_fingers(rig):
    """Relax the hand: fingers a little curled and closer together, the thumb in along the index finger."""
    for side in ("L", "R"):
        for finger, curls in FINGER_CURL.items():
            for seg, deg in zip((1, 2, 3), curls):
                name = f"finger{finger}-{seg}.{side}"
                pb = rig.pose.bones.get(name)
                if pb is None:
                    continue
                pb.rotation_mode = "XYZ"
                pb.rotation_euler.x += math.radians(deg)
        for finger, deg in FINGER_SPREAD.items():
            pb = rig.pose.bones.get(f"finger{finger}-1.{side}")
            if pb is None:
                continue
            pb.rotation_mode = "XYZ"
            pb.rotation_euler.z += math.radians(deg) * (1 if side == "L" else -1)
        bpy.context.view_layer.update()
        # the thumb: swung part of the way towards the index finger, so it lies along the hand
        base = bone_head(rig, f"finger1-1.{side}")
        tip = rig.matrix_world @ rig.pose.bones[f"finger1-3.{side}"].tail
        index = rig.matrix_world @ rig.pose.bones[f"finger2-3.{side}"].tail
        q = (tip - base).normalized().rotation_difference((index - base).normalized())
        rotate_bone_world(rig, f"finger1-1.{side}", q.slerp(q.__class__(), 1 - THUMB_IN), base)


def pose(rig):
    pose_arms(rig)
    pose_legs(rig)
    pose_fingers(rig)


# ---------------------------------------------------------------------------------------------------------------
# evaluation
# ---------------------------------------------------------------------------------------------------------------

def evaluated_coords(body):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(dg)
    mesh = ev.to_mesh()
    co = np.empty(len(mesh.vertices) * 3, dtype=np.float64)
    mesh.vertices.foreach_get("co", co)
    ev.to_mesh_clear()
    return co.reshape(-1, 3)


KEPT_GROUPS = ("body", "helper-l-eye", "helper-r-eye")


def body_vertex_ids(body):
    """The body's own vertices and the eyeballs' (MakeHuman's other helpers are clothes, hair cards, teeth...)."""
    groups = {body.vertex_groups[n].index for n in KEPT_GROUPS}
    keep = [v.index for v in body.data.vertices if any(g.group in groups and g.weight > 0 for g in v.groups)]
    return np.array(keep, dtype=np.int64)


def group_weights(body, names, ids):
    """Summed weight of the named vertex groups for each kept vertex."""
    index = {body.vertex_groups[n].index for n in names if n in body.vertex_groups}
    out = np.zeros(len(body.data.vertices))
    for v in body.data.vertices:
        for g in v.groups:
            if g.group in index:
                out[v.index] += g.weight
    return out[ids]


def to_demo(co):
    """Blender metres (x left, y back, z up) -> demo cm (x left, y up, z front)."""
    return np.stack([co[:, 0] * CM, co[:, 2] * CM, -co[:, 1] * CM], axis=1)


# ---------------------------------------------------------------------------------------------------------------
# topology of the kept body
# ---------------------------------------------------------------------------------------------------------------

def body_faces(body, ids):
    """The body's polygons (quads and a few triangles), re-indexed to the kept vertices."""
    remap = -np.ones(len(body.data.vertices), dtype=np.int64)
    remap[ids] = np.arange(len(ids))
    faces = []
    for p in body.data.polygons:
        vs = [remap[i] for i in p.vertices]
        if all(v >= 0 for v in vs):
            faces.append(vs)
    return faces


def boundary_loops(faces):
    """Closed loops of boundary edges (each edge used by one face), each as an ordered vertex list."""
    count = {}
    directed = {}
    for f in faces:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            key = (min(a, b), max(a, b))
            count[key] = count.get(key, 0) + 1
            directed[(a, b)] = True
    nxt = {}
    for (a, b), c in count.items():
        if c == 1:
            # boundary edge; orient it opposite to the face that uses it, so the fan we add faces outwards
            if (a, b) in directed:
                nxt[b] = a
            else:
                nxt[a] = b
    loops = []
    seen = set()
    for start in list(nxt):
        if start in seen:
            continue
        loop = [start]
        seen.add(start)
        v = nxt[start]
        while v != start and v not in seen:
            loop.append(v)
            seen.add(v)
            v = nxt.get(v)
            if v is None:
                break
        loops.append(loop)
    return loops


def render_preview(verts, faces, path, prefix, views):
    """Workbench renders of a demo-frame mesh (cm): views = {name: (azimuth deg, centre y cm, ortho scale cm)}."""
    mesh = bpy.data.meshes.new(prefix)
    co = [(v[0] / CM, -v[2] / CM, v[1] / CM) for v in verts]
    mesh.from_pydata(co, [], [list(map(int, f)) for f in faces])
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new(prefix, mesh)
    bpy.context.scene.collection.objects.link(obj)
    sub = obj.modifiers.new("sub", "SUBSURF")
    sub.levels = sub.render_levels = 1
    scene = bpy.context.scene
    hidden = [o for o in scene.objects if o is not obj and o.type == "MESH"]
    for o in hidden:
        o.hide_render = True
    for engine in ("BLENDER_WORKBENCH", "WORKBENCH"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            pass
    scene.render.resolution_x, scene.render.resolution_y = 640, 900
    scene.render.image_settings.file_format = "PNG"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "SINGLE"
    scene.display.shading.single_color = (0.86, 0.85, 0.83)
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    for name, (azimuth, centre, scale) in views.items():
        cam_data.ortho_scale = scale / CM
        a = math.radians(azimuth)
        cx, cy = centre if isinstance(centre, tuple) else (0.0, centre)
        centre = Vector((cx / CM, 0, cy / CM))
        cam.location = centre + Vector((math.sin(a) * 5, -math.cos(a) * 5, 0))
        cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(path, f"{prefix}-{name}.png")
        bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam, do_unlink=True)
    bpy.data.objects.remove(obj, do_unlink=True)
    for o in hidden:
        o.hide_render = False


# ---------------------------------------------------------------------------------------------------------------
# the mannequin finish: a linear smoothing over painted regions (the same operator for the base and every target)
# ---------------------------------------------------------------------------------------------------------------

FACE_BONES_PREFIX = ("jaw", "special", "oris", "tongue", "levator", "eye.", "orbicularis", "temporalis", "oculi",
                     "risorius")


def edges_of(faces, count):
    pairs = set()
    for f in faces:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            pairs.add((min(a, b), max(a, b)))
    e = np.array(sorted(pairs), dtype=np.int64)
    deg = np.bincount(e[:, 0], minlength=count) + np.bincount(e[:, 1], minlength=count)
    return e, deg.astype(np.float64)


def neighbour_mean(x, e, deg):
    acc = np.zeros_like(x)
    np.add.at(acc, e[:, 0], x[e[:, 1]])
    np.add.at(acc, e[:, 1], x[e[:, 0]])
    return acc / deg[:, None] if x.ndim == 2 else acc / deg


def blur_weight(w, e, deg, passes):
    for _ in range(passes):
        w = 0.5 * w + 0.5 * neighbour_mean(w, e, deg)
    return w


def smoothing_regions(body, ids, faces, co):
    """Where the mannequin finish applies, fixed on the base body: the groin (faired) and, round each nipple, a disc
    that is replaced by a smooth dome."""
    e, deg = edges_of(faces, len(ids))
    groin = blur_weight(np.clip(group_weights(body, ["genitals"], ids), 0, 1), e, deg, 4)
    groin = groin / max(groin.max(), 1e-9)
    t = np.clip((groin - 0.1) / 0.9 * 2.5, 0, 1)
    tip = group_weights(body, ["nippleTip"], ids) > 0
    domes = []
    for side in (1, -1):
        mine = tip & (np.sign(co[:, 0]) == side)
        d = np.linalg.norm(co - co[mine].mean(axis=0), axis=1)
        domes.append({
            "tip": np.where(mine)[0],
            "inner": np.where(d < NIPPLE_RADIUS)[0],
            "anchor": np.where((d >= NIPPLE_RADIUS) & (d < 1.6 * NIPPLE_RADIUS))[0],
            "blend": np.clip((NIPPLE_RADIUS - d[d < NIPPLE_RADIUS]) / (0.3 * NIPPLE_RADIUS), 0, 1),
        })
    return {"e": e, "deg": deg, "groin": {"free": groin > 0.1, "blend": t * t * (3 - 2 * t)}, "domes": domes}


def dome(x, d):
    """Replace the disc round a nipple by the quadratic height field that fits the breast around it."""
    ring = x[d["anchor"]]
    centre = x[d["tip"]].mean(axis=0)
    pts = np.concatenate([ring, x[d["inner"]]])
    _, _, vt = np.linalg.svd(pts - pts.mean(axis=0))
    n = vt[2] if np.dot(vt[2], centre - ring.mean(axis=0)) > 0 else -vt[2]
    u = vt[0]
    v = np.cross(n, u)

    def local(p):
        q = p - centre
        return q @ u, q @ v, q @ n

    au, av, ah = local(ring)
    basis = lambda a, b: np.stack([np.ones_like(a), a, b, a * a, a * b, b * b], axis=1)
    coef, *_ = np.linalg.lstsq(basis(au, av), ah, rcond=None)
    inner = x[d["inner"]]
    iu, iv, ih = local(inner)
    fit = basis(iu, iv) @ coef
    s = d["blend"] * d["blend"] * (3 - 2 * d["blend"])
    x = x.copy()
    x[d["inner"]] = inner + ((fit - ih) * s)[:, None] * n
    return x


def mannequin_finish(x, smooth):
    g = smooth["groin"]
    x = x + g["blend"][:, None] * (fair(x, smooth["e"], smooth["deg"], g["free"]) - x)
    for d in smooth["domes"]:
        x = dome(x, d)
    return x


def graph_laplacian(x, e, deg):
    """K x with K = D - A (uniform weights): symmetric, so K^2 is too and conjugate gradient applies."""
    acc = np.zeros_like(x)
    np.add.at(acc, e[:, 0], x[e[:, 1]])
    np.add.at(acc, e[:, 1], x[e[:, 0]])
    return deg[:, None] * x - acc


def fair(x, e, deg, free, iterations=800):
    """Biharmonic fairing: the free vertices move to minimise |K x|^2 with the others fixed (a smooth fill that
    continues the surrounding surface's curvature: the skull carries on over the face)."""
    x = x.copy()
    mask = free[:, None].astype(np.float64)

    def apply(v):  # (K^2 v) restricted to the free vertices, v zero outside them
        return graph_laplacian(graph_laplacian(v * mask, e, deg), e, deg) * mask

    b = -graph_laplacian(graph_laplacian(x * (1 - mask), e, deg), e, deg) * mask
    u = x * mask
    r = b - apply(u)
    p = r.copy()
    rs = np.sum(r * r, axis=0)
    for _ in range(iterations):
        ap = apply(p)
        alpha = rs / np.maximum(np.sum(p * ap, axis=0), 1e-30)
        u += alpha * p
        r -= alpha * ap
        rs_new = np.sum(r * r, axis=0)
        if np.all(rs_new < 1e-14):
            break
        p = r + (rs_new / np.maximum(rs, 1e-30)) * p
        rs = rs_new
    return np.where(free[:, None], u, x)


# ---------------------------------------------------------------------------------------------------------------
# body parts, arm weights, joints, landmarks (all fixed on the base body; the demo reads them off the live mesh)
# ---------------------------------------------------------------------------------------------------------------

PART = {"torso": 0, "head": 1, "armL": 2, "armR": 3, "legL": 4, "legR": 5}
ARM_BONES = ("upperarm", "lowerarm", "wrist", "finger", "metacarpal")
LEG_BONES = ("upperleg", "lowerleg", "foot", "toe")
HEAD_BONES = ("head", "jaw", "eye.", "special", "oris", "tongue", "levator", "orbicularis", "temporalis", "oculi",
              "risorius")


def bone_weights(body, ids):
    """(names, matrix): the weight of every deform bone's group on every kept vertex."""
    names = [g.name for g in body.vertex_groups]
    w = np.zeros((len(body.data.vertices), len(names)))
    for v in body.data.vertices:
        for g in v.groups:
            w[v.index, g.group] = g.weight
    return names, w[ids]


def body_parts(body, ids, co, eyes_mask, joints):
    names, w = bone_weights(body, ids)

    def total(prefixes, side=None):
        cols = [i for i, n in enumerate(names) if n.startswith(prefixes) and (side is None or n.endswith("." + side))
                and not n.startswith(("joint-", "helper-"))]
        return w[:, cols].sum(axis=1)

    arm_l, arm_r = total(ARM_BONES, "L"), total(ARM_BONES, "R")
    leg_l, leg_r = total(LEG_BONES, "L"), total(LEG_BONES, "R")
    head = total(HEAD_BONES) + total(("neck03",))
    part = np.full(len(ids), PART["torso"], dtype=np.uint8)
    # the deltoid cap above the armpit belongs to the torso's outline (the garment's shoulders go over it)
    armpit = joints["armpit"][1]
    part[(arm_l > 0.5) & (co[:, 1] < armpit + 1.0)] = PART["armL"]
    part[(arm_r > 0.5) & (co[:, 1] < armpit + 1.0)] = PART["armR"]
    part[(arm_l > 0.5) & (co[:, 0] > joints["shoulderL"][0] + 1.5)] = PART["armL"]
    part[(arm_r > 0.5) & (co[:, 0] < -joints["shoulderL"][0] - 1.5)] = PART["armR"]
    part[leg_l > 0.5] = PART["legL"]
    part[leg_r > 0.5] = PART["legR"]
    part[head > 0.5] = PART["head"]
    part[eyes_mask] = PART["head"]
    # how much of the arm turns when the arm is swung out at the shoulder (the rig's own weights, the deltoid half)
    shoulder_l = total(("shoulder01",), "L")
    shoulder_r = total(("shoulder01",), "R")
    swing = np.clip(np.maximum(arm_l + 0.5 * shoulder_l, arm_r + 0.5 * shoulder_r), 0, 1)
    return part, swing


def demo_point(rig, name, tail=False):
    pb = rig.pose.bones[name]
    p = rig.matrix_world @ (pb.tail if tail else pb.head)
    return np.array([p.x * CM, p.z * CM, -p.y * CM])


def rig_joints(rig, co):
    j = {
        "shoulderL": demo_point(rig, "upperarm01.L"),
        "elbowL": demo_point(rig, "lowerarm01.L"),
        "wristL": demo_point(rig, "wrist.L"),
        "hipL": demo_point(rig, "upperleg01.L"),
        "kneeL": demo_point(rig, "lowerleg01.L"),
        "ankleL": demo_point(rig, "foot.L"),
        "neck": demo_point(rig, "neck01"),
        "head": demo_point(rig, "head"),
    }
    # the armpit: the highest point of the gap between the left arm and the torso, below the shoulder joint
    s = j["shoulderL"]
    j["armpit"] = np.array([s[0] - 2.0, s[1] - 7.5, s[2]])
    return j


def joint_anchor(co, part_mask, joint, axis, half=1.0):
    """A joint as the centroid of the ring of vertices round it plus a fixed offset (it follows the morphs)."""
    axis = axis / np.linalg.norm(axis)
    d = (co - joint) @ axis
    ring = np.where(part_mask & (np.abs(d) < half) & (np.linalg.norm(co - joint, axis=1) < 15))[0]
    if len(ring) < 6:
        ring = np.where(part_mask)[0][np.argsort(np.linalg.norm(co[part_mask] - joint, axis=1))[:24]]
    return {"ids": ring.tolist(), "offset": (joint - co[ring].mean(axis=0)).tolist()}


def slice_girth(co, faces, mask, y):
    """Convex-hull perimeter of the horizontal section at height y through the faces of the masked vertices."""
    pts = []
    for f in faces:
        if not all(mask[i] for i in f):
            continue
        for i in range(len(f)):
            a, b = co[f[i]], co[f[(i + 1) % len(f)]]
            if (a[1] - y) * (b[1] - y) < 0:
                t = (y - a[1]) / (b[1] - a[1])
                pts.append((a[0] + t * (b[0] - a[0]), a[2] + t * (b[2] - a[2])))
    if len(pts) < 3:
        return 0.0
    hull = convex_hull(pts)
    return sum(math.dist(hull[i], hull[(i + 1) % len(hull)]) for i in range(len(hull)))


def convex_hull(points):
    pts = sorted(set(points))
    if len(pts) < 3:
        return pts

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def ring_at(co, mask, y, half=0.6):
    return np.where(mask & (np.abs(co[:, 1] - y) < half))[0].tolist()


def landmarks(co, faces, part, joints):
    """Vertex sets whose live positions give each measurement's height or end points (see morphBody.ts)."""
    torso = part == PART["torso"]
    lower = torso | (part == PART["legL"]) | (part == PART["legR"])
    leg = part == PART["legL"]
    out = {}
    # crotch: the lowest torso vertex near the middle
    mid = torso & (np.abs(co[:, 0]) < 1.5)
    crotch_y = co[mid, 1].min()
    out["crotch"] = ring_at(co, mid, crotch_y, 0.8)
    # bust: the nipple tips' height (the female and male tips are the same vertices)
    # (passed in by the caller as joints["bustIds"])
    out["bust"] = joints["bustIds"]
    bust_y = co[out["bust"], 1].mean()
    # waist: the narrowest torso section between the hip joint and the bust
    hip_joint_y = joints["hipL"][1]
    ys = np.arange(hip_joint_y + 6, bust_y - 8, 0.5)
    girths = [slice_girth(co, faces, torso, y) for y in ys]
    waist_y = ys[int(np.argmin(girths))]
    out["waist"] = ring_at(co, torso, waist_y)
    # hip: the fullest section of the hips and seat between the crotch and the waist
    ys = np.arange(crotch_y + 1, waist_y - 4, 0.5)
    girths = [slice_girth(co, faces, lower, y) for y in ys]
    hip_y = ys[int(np.argmax(girths))]
    out["hip"] = ring_at(co, lower, hip_y)
    # thigh: the fullest section of the left leg just below the crotch
    ys = np.arange(crotch_y - 12, crotch_y - 1, 0.5)
    girths = [slice_girth(co, faces, leg, y) for y in ys]
    thigh_y = ys[int(np.argmax(girths))]
    out["thigh"] = ring_at(co, leg, thigh_y)
    # knee, calf (the fullest below the knee), ankle
    knee_y = joints["kneeL"][1]
    out["knee"] = ring_at(co, leg, knee_y)
    ys = np.arange(joints["ankleL"][1] + 10, knee_y - 4, 0.5)
    girths = [slice_girth(co, faces, leg, y) for y in ys]
    out["calf"] = ring_at(co, leg, ys[int(np.argmax(girths))])
    out["ankle"] = ring_at(co, leg, joints["ankleL"][1])
    # neck: mid neck; neck base (C7, the back of the neck where it meets the shoulders)
    neck_top_y = joints["head"][1]
    neck_base_y = joints["neck"][1]
    neck_mid = (neck_top_y + neck_base_y) / 2
    neckish = torso | (part == PART["head"])
    out["neck"] = ring_at(co, neckish, neck_mid)
    back = torso & (np.abs(co[:, 0]) < 1.2) & (np.abs(co[:, 1] - neck_base_y) < 3)
    c7 = np.where(back)[0][np.argmin(co[back, 2])]
    out["neckBase"] = [int(c7)]
    # shoulder points (acromion): the outermost torso-outline vertex near the top of each shoulder
    for side, sx in (("L", 1), ("R", -1)):
        top = np.where((np.sign(co[:, 0]) == sx) & (co[:, 1] > joints["shoulderL"][1] + 1)
                       & (co[:, 1] < joints["shoulderL"][1] + 6) & (part != PART["head"]))[0]
        out[f"acromion{side}"] = [int(top[np.argmax(np.abs(co[top, 0]))])]
    # shoulder line: the top of the shoulders' outline (garment and zone colours)
    out["shoulder"] = out["acromionL"] + out["acromionR"]
    # head top and soles
    out["crown"] = np.where(co[:, 1] > co[:, 1].max() - 0.8)[0].tolist()
    out["sole"] = np.where(co[:, 1] < 0.6)[0].tolist()
    # upper arm: the fullest section of the upper arm, across its axis
    s, e = joints["shoulderL"], joints["elbowL"]
    axis = (e - s) / np.linalg.norm(e - s)
    arm = part == PART["armL"]
    best = None
    for f in np.arange(0.3, 0.75, 0.02):
        p = s + (e - s) * f
        d = (co - p) @ axis
        ring = np.where(arm & (np.abs(d) < 0.6))[0]
        if len(ring) < 6:
            continue
        q = co[ring] - p
        q = q - np.outer(q @ axis, axis)
        r = np.linalg.norm(q, axis=1).mean()
        if best is None or r > best[0]:
            best = (r, f)
    out["upperArmAt"] = [float(best[1])]
    for key, ids in out.items():
        assert key == "upperArmAt" or len(ids) > 0, f"landmark {key} has no vertices"
    info = {"crotchY": crotch_y, "bustY": bust_y, "waistY": waist_y, "hipY": hip_y, "thighY": thigh_y,
            "neckBaseY": float(co[c7, 1])}
    return {k: [int(i) for i in v] if k != "upperArmAt" else v for k, v in out.items()}, info


# ---------------------------------------------------------------------------------------------------------------
# targets and the file
# ---------------------------------------------------------------------------------------------------------------

def target_path(rel):
    return os.path.join(LocationService.get_mpfb_data("targets"), rel + ".target.gz")


def finished(body, ids, smooth):
    return mannequin_finish(to_demo(evaluated_coords(body)[ids]), smooth)


# MPFB's breast targets are the female ones whatever the gender, so the male body has none
FEMALE_ONLY = ("cup+", "cup-", "firm+", "firm-", "breastLift+", "breastLift-")


def export_targets(body, sex, ids, smooth, base):
    out = {}
    for name, (macro, value) in MACROS.items():
        if sex == "male" and name in FEMALE_ONLY:
            continue
        changed = dict(BASE[sex])
        changed[macro] = value
        set_macros(body, changed)
        out[name] = finished(body, ids, smooth) - base
        set_macros(body, BASE[sex])
    again = finished(body, ids, smooth)
    assert np.abs(again - base).max() < 1e-3, "the macros did not come back to the base"
    for name, rel in TARGETS.items():
        if sex == "male" and name in FEMALE_ONLY:
            continue
        key = TargetService.load_target(body, target_path(rel), weight=1.0, name="x-" + name.replace("+", "p").replace("-", "m"))
        out[name] = finished(body, ids, smooth) - base
        key.value = 0.0
    return out


def pack(header, blocks):
    """MRPH file: magic, version, header length, header JSON, padding, binary blocks (each 4-byte aligned)."""
    binary = bytearray()
    table = {}
    for name, arr in blocks.items():
        raw = arr.tobytes()
        table[name] = {"offset": len(binary), "length": len(raw), "type": str(arr.dtype)}
        binary += raw
        binary += b"\0" * ((4 - len(binary) % 4) % 4)
    header = dict(header, blocks=table)
    text = json.dumps(header, separators=(",", ":")).encode("utf-8")
    text += b" " * ((4 - (len(text) + 12) % 4) % 4)
    return b"MRPH" + struct.pack("<II", VERSION, len(text)) + text + bytes(binary)


def build(sex, preview=None):
    clear_scene()
    body, rig = make_human(sex)
    pose(rig)
    ids = body_vertex_ids(body)
    faces = body_faces(body, ids)
    raw = to_demo(evaluated_coords(body)[ids])
    smooth = smoothing_regions(body, ids, faces, raw)
    base = mannequin_finish(raw, smooth)

    eyes = group_weights(body, ["helper-l-eye", "helper-r-eye"], ids) > 0
    joints = rig_joints(rig, base)
    joints["bustIds"] = np.where(group_weights(body, ["nippleTip"], ids) > 0)[0].tolist()
    part, swing = body_parts(body, ids, base, eyes, joints)
    marks, info = landmarks(base, faces, part, joints)
    arm_l = part == PART["armL"]
    leg_l = part == PART["legL"]
    upper_axis = joints["elbowL"] - joints["shoulderL"]
    fore_axis = joints["wristL"] - joints["elbowL"]
    anchors = {
        "shoulderL": joint_anchor(base, arm_l | (part == PART["torso"]), joints["shoulderL"], upper_axis, 1.2),
        "elbowL": joint_anchor(base, arm_l, joints["elbowL"], upper_axis),
        "wristL": joint_anchor(base, arm_l, joints["wristL"], fore_axis),
        "hipL": joint_anchor(base, leg_l | (part == PART["torso"]), joints["hipL"], np.array([0, 1.0, 0]), 1.2),
        "kneeL": joint_anchor(base, leg_l, joints["kneeL"], np.array([0, 1.0, 0])),
        "ankleL": joint_anchor(base, leg_l, joints["ankleL"], np.array([0, 1.0, 0])),
    }

    targets = export_targets(body, sex, ids, smooth, base)
    blocks = {
        "base": base.astype(np.float32).ravel(),
        "faceSizes": np.array([len(f) for f in faces], dtype=np.uint8),
        "faceIndices": np.array([i for f in faces for i in f], dtype=np.uint16),
        "part": part,
        "swing": np.round(swing * 255).astype(np.uint8),
    }
    meta = []
    for name, delta in targets.items():
        mag = np.linalg.norm(delta, axis=1)
        keep = np.where(mag > 0.004)[0]  # cm: below this a vertex does not move
        if len(keep) == 0:
            print(f"  {name}: no effect, skipped")
            continue
        scale = float(np.abs(delta[keep]).max()) / 32767
        blocks[f"t:{name}:i"] = keep.astype(np.uint16)
        blocks[f"t:{name}:d"] = np.round(delta[keep] / scale).astype(np.int16).ravel()
        meta.append({"name": name, "count": int(len(keep)), "scale": scale})
        print(f"  {name}: {len(keep)} vertices, max {np.abs(delta).max():.2f} cm")
    header = {
        "sex": sex,
        "vertexCount": int(len(ids)),
        "faceCount": len(faces),
        "parts": PART,
        "targets": meta,
        "landmarks": marks,
        "anchors": anchors,
        "joints": {k: v.tolist() for k, v in joints.items() if k != "bustIds"},
        "info": info,
        "height": float(base[:, 1].max() - base[:, 1].min()),
    }
    if preview:
        top = base[:, 1].max()
        views = {"front": (0, top / 2, 200), "side": (90, top / 2, 200)}
        render_preview(base, faces, preview, f"{sex}-base", views)
        for name in ("weight+", "weight-", "muscle+", "cup+", "waist+", "hips+", "belly+", "buttocks+"):
            if name in targets:
                render_preview(base + targets[name], faces, preview, f"{sex}-{name}", {"front": (0, top / 2, 200), "side": (90, top / 2, 200)})
    return pack(header, blocks), header


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    out_dir = args[0]
    preview = args[1] if len(args) > 1 else None
    if preview:
        os.makedirs(preview, exist_ok=True)
    os.makedirs(out_dir, exist_ok=True)
    for sex in ("female", "male"):
        data, header = build(sex, preview)
        path = os.path.join(out_dir, f"{sex}.morph.bin")
        with open(path, "wb") as fh:
            fh.write(data)
        print(f"WROTE {path} ({len(data) / 1024:.0f} KB) height {header['height']:.1f} cm, info {header['info']}")


if __name__ == "__main__" and "--" in sys.argv and len(sys.argv[sys.argv.index("--") + 1:]) >= 1 \
        and not sys.argv[sys.argv.index("--") + 1] == "x":
    main()
