"""
Measure a body template from a MakeHuman/MPFB base mesh.

The demo builds its mannequin from cross-section profiles: at each height, the outline of the body around a centre
point, sampled at RADIAL angles. This script produces those profiles from a sculpted human base mesh (MPFB, whose
core assets are CC0), so the mannequin gets a real torso, hips, thighs and arms instead of ellipses. At run time the
demo only scales each ring (see apps/demo-web/src/bodyModel.ts); nothing here ships to the browser except the JSON.

Run (needs Blender 4.2+ with the MPFB extension installed, no GUI):

    blender --background --python tools/blender/make_body_template.py -- female apps/demo-web/src/bodies/female.json
    blender --background --python tools/blender/make_body_template.py -- male   apps/demo-web/src/bodies/male.json

Optional trailing argument: a folder to write preview renders into (front and side views of the mannequin rebuilt
from the measured profiles, for checking the measurement before anything else uses it).

Output coordinates are the demo's: centimetres, x lateral, y up, z towards the front. Rings are star-shaped outlines
(radius r[k] at angle 2*pi*k/RADIAL, x = cx + r cos, z = cz + r sin), one ring per centimetre of height.
Only the body's +x side is stored for legs and arms; the demo mirrors them.
"""
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

try:
    from bl_ext.blender_org.mpfb.services.humanservice import HumanService
    from bl_ext.blender_org.mpfb.services.targetservice import TargetService
except ImportError:  # extension installed as a legacy add-on
    from mpfb.services.humanservice import HumanService
    from mpfb.services.targetservice import TargetService

RADIAL = 64
STEP = 0.01  # metres between rings
CM = 100.0

# Blender: x lateral, y depth (the body faces -y), z up.  Demo: x lateral, y up, z front.
X = Vector((1.0, 0.0, 0.0))
FRONT = Vector((0.0, -1.0, 0.0))
UP = Vector((0.0, 0.0, 1.0))

PRESETS = {
    # gender 0 = female, 1 = male; the rest are MakeHuman macro sliders (0..1, 0.5 = average)
    "female": {"gender": 0.0, "muscle": 0.45, "weight": 0.42, "cupsize": 0.45},
    "male": {"gender": 1.0, "muscle": 0.55, "weight": 0.45},
}


# ---------------------------------------------------------------------------------------------------------------
# body
# ---------------------------------------------------------------------------------------------------------------

def make_body(preset):
    info = TargetService.get_default_macro_info_dict()
    info.update(preset)
    body = HumanService.create_human(
        mask_helpers=False, detailed_helpers=True, extra_vertex_groups=True, feet_on_ground=True, scale=0.1,
        macro_detail_dict=info,
    )
    rig = HumanService.add_builtin_rig(body, "default", import_weights=False)
    joints = {b.name: (rig.matrix_world @ b.head_local).copy() for b in rig.data.bones}
    tails = {b.name: (rig.matrix_world @ b.tail_local).copy() for b in rig.data.bones}
    bpy.data.objects.remove(rig, do_unlink=True)

    # keep only the "body" vertices (drops the helper geometry: skirt, hair cards, eyelashes, joint cubes ...)
    dg = bpy.context.evaluated_depsgraph_get()
    evaluated = body.evaluated_get(dg)
    mesh = evaluated.to_mesh()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    evaluated.to_mesh_clear()
    deform = bm.verts.layers.deform.verify()
    gi = body.vertex_groups["body"].index
    drop = [v for v in bm.verts if gi not in v[deform] or v[deform][gi] <= 0.0]
    bmesh.ops.delete(bm, geom=drop, context="VERTS")
    return bm, joints, tails


def shift_down(bm, joints, tails):
    z0 = min(v.co.z for v in bm.verts)
    for v in bm.verts:
        v.co.z -= z0
    for d in (joints, tails):
        for k in d:
            d[k].z -= z0
    return z0


def cut(bm, point, normal, keep_inner=True):
    """Cut the mesh with a plane and close the opening; keeps the side opposite to `normal` when keep_inner."""
    geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
    bmesh.ops.bisect_plane(
        bm, geom=geom, dist=1e-6, plane_co=point, plane_no=normal,
        clear_outer=keep_inner, clear_inner=not keep_inner,
    )
    boundary = [e for e in bm.edges if e.is_boundary and abs((e.verts[0].co - point).dot(normal)) < 1e-4
                and abs((e.verts[1].co - point).dot(normal)) < 1e-4]
    if boundary:
        bmesh.ops.triangle_fill(bm, edges=boundary, use_beauty=True)


# ---------------------------------------------------------------------------------------------------------------
# sampling
# ---------------------------------------------------------------------------------------------------------------

def polygon_centroid(pts):
    area = cx = cy = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        cross = x0 * y1 - x1 * y0
        area += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    if abs(area) < 1e-12:
        return sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    return cx / (3 * area), cy / (3 * area)


def sample_ring(bvh, origin, u, f, guess, rmax=0.4):
    """Outline of the body in the plane through `origin` spanned by unit vectors u, f, as radii around a centre.

    Returns (cu, cf, radii) with the centre expressed in the (u, f) basis relative to origin, or None when the
    rays do not find a closed outline.
    """
    cu, cf = guess
    radii = None
    for _ in range(6):
        radii = []
        for k in range(RADIAL):
            th = 2 * math.pi * k / RADIAL
            d = u * math.cos(th) + f * math.sin(th)
            hit = bvh.ray_cast(origin + u * cu + f * cf, d, rmax)
            radii.append(hit[3] if hit[0] is not None else None)
        missing = sum(1 for r in radii if r is None)
        if missing > RADIAL // 4:
            return None
        for k in range(RADIAL):  # fill small gaps from the neighbours
            if radii[k] is None:
                a = next(radii[(k - i) % RADIAL] for i in range(1, RADIAL) if radii[(k - i) % RADIAL] is not None)
                b = next(radii[(k + i) % RADIAL] for i in range(1, RADIAL) if radii[(k + i) % RADIAL] is not None)
                radii[k] = (a + b) / 2
        pts = [(cu + r * math.cos(2 * math.pi * k / RADIAL), cf + r * math.sin(2 * math.pi * k / RADIAL))
               for k, r in enumerate(radii)]
        nu, nf = polygon_centroid(pts)
        if math.hypot(nu - cu, nf - cf) < 2e-4:
            break
        cu, cf = nu, nf
    return cu, cf, radii


def perimeter(radii):
    pts = [(r * math.cos(2 * math.pi * k / RADIAL), r * math.sin(2 * math.pi * k / RADIAL)) for k, r in enumerate(radii)]
    return sum(math.dist(pts[i], pts[(i + 1) % RADIAL]) for i in range(RADIAL))


def count_hits(bvh, p, d=X):
    n = 0
    origin = p.copy()
    while n < 40:
        loc = bvh.ray_cast(origin, d, 5.0)[0]
        if loc is None:
            break
        n += 1
        origin = loc + d * 1e-5
    return n


def is_inside(bvh, p):
    return count_hits(bvh, p) % 2 == 1


def inside_centre(bvh, z, x0, span=0.35):
    """A point well inside the body at height z near x = x0, as a (u, f) guess: the middle of the inside run along y."""
    best = None
    for dx in (0.0, 0.03, -0.03, 0.06, -0.06, 0.1, -0.1):
        run = [y / 200 for y in range(-int(span * 200), int(span * 200) + 1) if is_inside(bvh, Vector((x0 + dx, y / 200, z)))]
        if run:
            mid = (min(run) + max(run)) / 2
            if best is None or len(run) > best[2]:
                best = (x0 + dx, -mid, len(run))
            break
    if best is None:
        raise RuntimeError(f"no inside point found at z={z:.3f}, x={x0:.3f}")
    return best[0], best[1]


def sample_robust(bvh, z, x0, prev, rmax=0.4):
    """Sample the ring at height z, starting from the previous ring's centre, else from a scanned inside point."""
    if prev is not None:
        res = sample_ring(bvh, Vector((0, 0, z)), X, FRONT, prev, rmax)
        if res is not None:
            return res
    return sample_ring(bvh, Vector((0, 0, z)), X, FRONT, inside_centre(bvh, z, x0), rmax)


def outline_gap(a, b):
    """Largest distance between corresponding outline points of two rings (each a (cu, cf, radii) tuple), metres."""
    worst = 0.0
    for k in range(RADIAL):
        th = 2 * math.pi * k / RADIAL
        pa = (a[0] + a[2][k] * math.cos(th), a[1] + a[2][k] * math.sin(th))
        pb = (b[0] + b[2][k] * math.cos(th), b[1] + b[2][k] * math.sin(th))
        worst = max(worst, math.dist(pa, pb))
    return worst


def refine(rings, sample_at, max_gap=0.015, min_step=0.0025, passes=4):
    """Insert rings where the outline changes quickly with height (near-horizontal surfaces such as the shoulder tops).

    rings: sorted list of (z, (cu, cf, radii)).  sample_at(z, previous_result) -> result or None.
    """
    for _ in range(passes):
        out, changed = [], False
        for a, b in zip(rings, rings[1:]):
            out.append(a)
            if b[0] - a[0] > min_step and outline_gap(a[1], b[1]) > max_gap:
                mid = (a[0] + b[0]) / 2
                res = sample_at(mid, (a[1][0], a[1][1]))
                if res is not None:
                    out.append((mid, res))
                    changed = True
        out.append(rings[-1])
        rings = out
        if not changed:
            break
    return rings


def convex_hull(points):
    """Convex hull of 2D points (Andrew's monotone chain), counter-clockwise."""
    pts = sorted(set(points))
    if len(pts) <= 2:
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


def region_edges(bm, keep):
    """The mesh's edges with both ends satisfying keep(co), as (a, b) coordinate pairs."""
    return [(e.verts[0].co.copy(), e.verts[1].co.copy()) for e in bm.edges
            if keep(e.verts[0].co) and keep(e.verts[1].co)]


def plane_points(edges, origin, normal, s):
    """Where the edges cross the plane {p : (p - origin) . normal = s}: points exactly on the surface (not just vertices,
    which are too sparse on a head or a hand to outline a thin slice)."""
    pts = []
    for a, b in edges:
        da = (a - origin).dot(normal) - s
        db = (b - origin).dot(normal) - s
        if da * db < 0 or (da == 0 and db != 0):
            t = da / (da - db)
            pts.append(a + (b - a) * t)
    return pts


def hull_outline(points):
    """(cu, cf, radii) of the convex hull of 2D points: the outline of a shape whose parts (fingers, a chin and a neck)
    are not one star-shaped region, filled in. None when the points do not span an area."""
    hull = convex_hull(points)
    if len(hull) < 3:
        return None
    cu, cf = polygon_centroid(hull)
    radii = []
    for k in range(RADIAL):
        th = 2 * math.pi * k / RADIAL
        du, df = math.cos(th), math.sin(th)
        best = 0.0
        for i, a in enumerate(hull):
            b = hull[(i + 1) % len(hull)]
            eu, ef = b[0] - a[0], b[1] - a[1]
            denom = du * ef - df * eu
            if abs(denom) < 1e-12:
                continue
            au, af = a[0] - cu, a[1] - cf
            t = (au * ef - af * eu) / denom
            u = (au * df - af * du) / denom
            if t > best and -1e-9 <= u <= 1 + 1e-9:
                best = t
        if best <= 0:
            return None
        radii.append(best)
    return cu, cf, radii


def smooth_rings(rings, passes=2, angular=(1, 2, 3, 2, 1), median=0):
    """Smooth a list of (z, (cu, cf, radii)) rings: a median filter over neighbouring angles (drops thin bumps such
    as ears), a small kernel over angle, then [1 2 1] over height. The first and last ring keep their height."""
    out = []
    half = len(angular) // 2
    total = float(sum(angular))
    for z, (cu, cf, radii) in rings:
        r = list(radii)
        if median:
            h = median // 2
            r = [sorted(r[(k + d) % RADIAL] for d in range(-h, h + 1))[h] for k in range(RADIAL)]
        r = [sum(angular[d + half] * r[(k + d) % RADIAL] for d in range(-half, half + 1)) / total for k in range(RADIAL)]
        out.append([z, [cu, cf, r]])
    for _ in range(passes):
        nxt = [[z, [c[0], c[1], list(c[2])]] for z, c in out]
        for i in range(1, len(out) - 1):
            for k in range(RADIAL):
                nxt[i][1][2][k] = (out[i - 1][1][2][k] + 2 * out[i][1][2][k] + out[i + 1][1][2][k]) / 4
            nxt[i][1][0] = (out[i - 1][1][0] + 2 * out[i][1][0] + out[i + 1][1][0]) / 4
            nxt[i][1][1] = (out[i - 1][1][1] + 2 * out[i][1][1] + out[i + 1][1][1]) / 4
        out = nxt
    return [(z, (c[0], c[1], c[2])) for z, c in out]


def find_crotch(bvh, hip_z, y_centre):
    """Height at which the gap between the thighs closes: the highest z where a point on the midline is outside."""
    ys = [y_centre + dy / 100 for dy in range(-12, 13, 2)]
    inside_ys = [y for y in ys if is_inside(bvh, Vector((0.0, y, hip_z + 0.05)))]
    if not inside_ys:
        raise RuntimeError("could not locate the pelvis on the midline")
    lo, hi = min(inside_ys), max(inside_ys)
    margin = (hi - lo) * 0.2
    test_ys = [lo + margin + (hi - lo - 2 * margin) * i / 6 for i in range(7)]
    z = hip_z + 0.05
    while z > hip_z - 0.35:
        if any(not is_inside(bvh, Vector((0.0, y, z))) for y in test_ys):
            return z + 0.002
        z -= 0.002
    raise RuntimeError("could not find the crotch")


# ---------------------------------------------------------------------------------------------------------------
# template
# ---------------------------------------------------------------------------------------------------------------

def to_demo_ring(z, cu, cf, radii, extra=None):
    ring = {"y": round(z * CM, 2), "cx": round(cu * CM, 2), "cz": round(cf * CM, 2),
            "r": [round(r * CM, 2) for r in radii]}
    if extra:
        ring.update(extra)
    return ring


def snap(z):
    return round(z / STEP) * STEP


def build_template(name):
    preset = PRESETS[name]
    bm, joints, tails = make_body(preset)
    shift_down(bm, joints, tails)
    height = max(v.co.z for v in bm.verts)

    full = BVHTree.FromBMesh(bm)

    # ---- landmarks, from the rig's joints and from the sampled outline itself
    hip_joint = joints["upperleg01.L"]
    knee_z = joints["lowerleg01.L"].z
    ankle_z = joints["foot.L"].z
    shoulder_joint = joints["upperarm01.L"]
    wrist = joints["wrist.L"]
    neck_base_z = joints["neck01"].z
    neck_top_z = tails["neck03"].z
    chin_z = neck_top_z - 0.055
    neck_clean_top = chin_z - 0.02  # above this the outline contains the jaw, so the neck is measured only up to here
    chest_z0 = tails["breast.L"].z  # nipple level

    # ---- the body without arms and head: torso + legs
    torso_bm = bm.copy()
    x_cut = shoulder_joint.x + 0.012
    cut(torso_bm, Vector((x_cut, 0, 0)), Vector((1, 0, 0)), keep_inner=True)
    cut(torso_bm, Vector((-x_cut, 0, 0)), Vector((-1, 0, 0)), keep_inner=True)
    cut(torso_bm, Vector((0, 0, neck_clean_top + 0.01)), Vector((0, 0, 1)), keep_inner=True)
    tbvh = BVHTree.FromBMesh(torso_bm)

    # ---- legs (left leg, x > 0): from above the ankle upwards until the two thighs merge. That height is the
    # crotch: above it the outline is the whole pelvis, which shows as a sudden jump in size and centre.
    leg_bottom = snap(ankle_z + 0.012)

    def leg_x_guess(z):
        t = (z - hip_joint.z) / (ankle_z - hip_joint.z)
        return hip_joint.x + (joints["foot.L"].x - hip_joint.x) * t

    def merged(res, ref):
        return perimeter(res[2]) > 1.25 * perimeter(ref[2]) or res[0] < 0.5 * ref[0]

    leg_sampled, prev, i = [], None, 0
    while True:
        z = leg_bottom + i * STEP
        res = sample_robust(tbvh, z, leg_x_guess(z), prev, rmax=0.25)
        if z >= hip_joint.z or res is None or (leg_sampled and merged(res, leg_sampled[-1][1])):
            break
        leg_sampled.append((z, res))
        prev = (res[0], res[1])
        i += 1
    lo, hi = leg_sampled[-1][0], z
    for _ in range(8):  # locate the merge to a tenth of a millimetre-ish
        mid = (lo + hi) / 2
        res = sample_robust(tbvh, mid, leg_x_guess(mid), prev, rmax=0.25)
        if res is not None and not merged(res, leg_sampled[-1][1]):
            lo = mid
            last_res = res
        else:
            hi = mid
    crotch_z = (lo + hi) / 2
    if lo - leg_sampled[-1][0] > 5e-4:
        leg_sampled.append((lo, last_res))

    # ---- foot: the leg carries on to the sole, so the foot is part of the same loft. Slices of the foot are long
    # outlines (heel to toes) that shrink to the ankle as they rise. Each is the hull of the foot's vertices in a thin
    # slab, so the gaps between the toes are filled in, as on a shop mannequin.
    foot_edges = region_edges(bm, lambda co: co.x > 0.04 and co.z < leg_bottom + 0.01)
    foot_zs = [0.002, 0.008, 0.015, 0.023, 0.031, 0.039, 0.047, 0.055, 0.063, 0.071]
    foot_zs = [z for z in foot_zs if z < leg_bottom - 0.004]
    foot_rings = []
    for z in foot_zs:
        pts = [(p.x, -p.y) for p in plane_points(foot_edges, Vector((0, 0, z)), Vector((0, 0, 1)), 0.0)]
        res = hull_outline(pts) if len(pts) >= 3 else None
        if res is not None:
            foot_rings.append((z, res))
    foot_rings = smooth_rings(foot_rings, passes=1, angular=(1, 2, 1))
    leg_sampled = foot_rings + leg_sampled

    # ---- torso rings: from just above the crotch to the top of the clean neck
    z_torso = [snap(crotch_z + 0.01)]
    while z_torso[-1] + STEP <= neck_clean_top + 1e-6:
        z_torso.append(snap(z_torso[-1] + STEP))
    guess = None
    sampled = []
    for z in z_torso:
        res = sample_robust(tbvh, z, 0.0, guess)
        if res is None:
            print(f"  torso ring at z={z:.3f} failed")
            guess = None
            continue
        guess = (res[0], res[1])
        sampled.append((z, res))
    sampled = refine(sampled, lambda z, prev: sample_robust(tbvh, z, 0.0, prev))

    def girth_of(res):
        return perimeter(res[2])

    def extreme(lo, hi, fn):
        cands = [(z, girth_of(res)) for z, res in sampled if lo <= z <= hi]
        return (fn(cands, key=lambda c: c[1]))[0]

    waist_z = extreme(0.58 * height, 0.68 * height, min)
    # hip: the level of the buttocks' greatest rearward protrusion (the standard way to take the hip girth). The
    # largest outline just above the crotch is no use: there the two thighs still widen the pelvis.
    def rear_extent(res):
        cu, cf, radii = res
        return min(cf + radii[k] * math.sin(2 * math.pi * k / len(radii)) for k in range(44, 53))

    hip_z = min(((z, rear_extent(res)) for z, res in sampled if crotch_z + 0.03 <= z <= crotch_z + 0.16 * height),
                key=lambda c: c[1])[0]
    chest_z = chest_z0
    underbust_z = waist_z + 0.6 * (chest_z - waist_z)
    shoulder_z = shoulder_joint.z + 0.03

    def ensure_ring(z):
        """Make sure there is a ring exactly at height z (the controls scale a ring, so each control needs one)."""
        nonlocal sampled
        if any(abs(z - zz) < 5e-5 for zz, _ in sampled):
            return
        below = max((s for s in sampled if s[0] < z), key=lambda s: s[0])
        res = sample_robust(tbvh, z, 0.0, (below[1][0], below[1][1]))
        if res is None:
            raise RuntimeError(f"could not measure the ring at z={z:.3f}")
        sampled = sorted(sampled + [(z, res)], key=lambda s: s[0])

    for z in (hip_z, waist_z, chest_z, shoulder_z, neck_base_z):
        ensure_ring(round(z * CM, 2) / CM)
    hip_z, waist_z, chest_z, shoulder_z, neck_base_z = (round(z * CM, 2) / CM for z in (hip_z, waist_z, chest_z, shoulder_z, neck_base_z))

    # The arms were cut off with a plane, which left a flat wall where each shoulder was: the outline jumps sideways at
    # the armpit and then stays as wide for the whole height of the deltoid. Take that wall away: from the armpit up,
    # the sideways radii grow smoothly from the chest's width to the shoulder's (the arm's own cap covers the rest).
    def side_extent(res):
        cu, cf, radii = res
        return max(cu + radii[k] * math.cos(2 * math.pi * k / RADIAL) for k in range(RADIAL))

    wall = [i for i, (z, res) in enumerate(sampled)
            if chest_z + 0.02 <= z <= shoulder_z and side_extent(res) > x_cut - 0.004]
    if wall:
        i0, i1 = wall[0], wall[-1]
        below, above = sampled[i0 - 1], sampled[i1 + 1]  # outlines on either side of the wall, both genuine torso
        for i in range(i0, i1 + 1):
            z, (cu, cf, radii) = sampled[i]
            u = (z - below[0]) / (above[0] - below[0])
            s = u * u * (3 - 2 * u)
            r2 = list(radii)
            for k in range(RADIAL):
                w = max(0.0, abs(math.cos(2 * math.pi * k / RADIAL)) - 0.4) / 0.6  # 1 at the sides, 0 front and back
                grown = (1 - s) * below[1][2][k] + s * above[1][2][k]
                r2[k] = radii[k] * (1 - w) + grown * w
            sampled[i] = (z, (cu, cf, r2))

    # then round the corner where the neck's slope meets the shoulder by smoothing the sideways radii over height
    lo_z, hi_z = shoulder_z - 0.04, neck_base_z + 0.01
    around_shoulder = [i for i, (z, _) in enumerate(sampled) if lo_z <= z <= hi_z]
    for _ in range(10):
        smoothed = list(sampled)
        for i in around_shoulder[1:-1]:
            z, (cu, cf, radii) = sampled[i]
            below, above = sampled[i - 1][1][2], sampled[i + 1][1][2]
            r2 = list(radii)
            for k in range(RADIAL):
                w = max(0.0, abs(math.cos(2 * math.pi * k / RADIAL)) - 0.5) / 0.5  # 1 at the sides, 0 front and back
                if w > 0:
                    r2[k] = radii[k] + 0.5 * w * ((below[k] + above[k]) / 2 - radii[k])
            smoothed[i] = (z, (cu, cf, r2))
        sampled = smoothed

    # continue the neck up into the head with copies of its last clean ring (hidden inside the head)
    top = sampled[-1]
    z_ext = top[0]
    while z_ext + 0.02 < neck_top_z - 1e-6:
        z_ext += 0.02
        sampled.append((z_ext, top[1]))
    sampled.append((neck_top_z, top[1]))
    torso, torso_girth = [], {}
    for z, res in sampled:
        torso.append(to_demo_ring(z, *res))
        torso_girth[round(z, 4)] = girth_of(res)

    leg, leg_girth = [], {}
    for z, res in leg_sampled:
        leg.append(to_demo_ring(z, *res))
        leg_girth[round(z, 3)] = perimeter(res[2])
    calf_z = max(((z, g) for z, g in leg_girth.items() if knee_z - 0.22 <= z <= knee_z - 0.05), key=lambda c: c[1])[0]
    ankle_min_z = min(((z, g) for z, g in leg_girth.items() if ankle_z - 0.03 <= z <= ankle_z + 0.08), key=lambda c: c[1])[0]
    thigh_z = snap(crotch_z - 0.05)

    # ---- arm (left arm). The sculpt's arm is raised and bent at the elbow; the template is the arm straightened and
    # hanging down: each segment (shoulder joint -> elbow -> wrist) is measured perpendicular to its own axis, and the
    # rings are stacked along one straight line at distance t from the shoulder joint.
    elbow = joints["lowerarm01.L"]
    arm, arm_frames, offset = [], [], 0.0
    prev = (0.0, 0.0)
    for a, b in ((shoulder_joint, elbow), (elbow, wrist)):
        seg = b - a
        seg_len = seg.length
        axis = seg.normalized()
        up_a = -axis
        f_a = (FRONT - FRONT.dot(up_a) * up_a).normalized()
        u_a = up_a.cross(f_a).normalized()
        n = max(1, round(seg_len / STEP))
        for i in range(n):
            t = seg_len * i / n
            res = sample_ring(full, a + axis * t, u_a, f_a, prev, rmax=0.12)
            if res is None:
                continue
            prev = (res[0], res[1])
            arm.append({"t": round((offset + t) * CM, 2), "cx": round(res[0] * CM, 2), "cz": round(res[1] * CM, 2),
                        "r": [round(r * CM, 2) for r in res[2]]})
            arm_frames.append((a + axis * t, u_a, f_a))
        offset += seg_len
    arm_len = offset

    # ---- hand: the arm carries on past the wrist along the forearm's axis. Fingers are not one star-shaped region, so
    # each slice is the convex hull of the hand's vertices in a slab perpendicular to that axis (a mitten, the way a
    # shop mannequin's relaxed hand reads from a distance).
    # The sculpt's hand is not in line with its forearm, so the slices are taken perpendicular to the hand's own axis
    # (wrist to the middle fingertip) and stacked straight below the wrist: the hand is straightened with the arm.
    hand_origin = wrist
    hand_axis = (tails["finger3-3.L"] - wrist).normalized()
    up_h = -hand_axis
    f_h = (FRONT - FRONT.dot(up_h) * up_h).normalized()
    u_h = up_h.cross(f_h).normalized()
    hand_edges = region_edges(bm, lambda co: (co - wrist).dot(hand_axis) > -0.03 and co.x > 0.2)
    s0, hand_rings = 0.0, []
    while s0 < 0.30:
        pts = []
        for p in plane_points(hand_edges, hand_origin, hand_axis, s0):
            q = p - (hand_origin + hand_axis * s0)
            if q.length <= 0.14:
                pts.append((q.dot(u_h), q.dot(f_h)))
        res = hull_outline(pts) if len(pts) >= 3 else None
        if res is None:
            if s0 > 0.08:
                break
        else:
            hand_rings.append((s0, res))
        s0 += 0.005 if s0 < 0.15 else 0.003
    # the fingertips are slivers: stop where a slice is under a centimetre wide, and smooth what is left
    while len(hand_rings) > 4 and max(hand_rings[-1][1][2]) < 0.012:
        hand_rings.pop()
    hand_rings = smooth_rings(hand_rings, passes=1, angular=(1, 2, 1))
    for s0, res in hand_rings:
        arm.append({"t": round((arm_len + s0) * CM, 2), "cx": round(res[0] * CM, 2), "cz": round(res[1] * CM, 2),
                    "r": [round(r * CM, 2) for r in res[2]]})
        arm_frames.append((hand_origin + hand_axis * s0, u_h, f_h))

    # the arm proper starts where its outline stops being merged with the shoulder (rings near the joint)
    start = 0
    for i, ring in enumerate(arm[:10]):
        if max(ring["r"]) > 7.5:
            start = i + 1
    arm, arm_frames = arm[start:], arm_frames[start:]
    t_start = arm[0]["t"] if arm else 0.0

    # ---- head: an ellipsoid from the chin to the crown (the neck enters it from below)
    chin_z = neck_top_z - 0.055
    head_v = [v.co for v in bm.verts if v.co.z > chin_z and abs(v.co.x) < 0.12]
    top_z = max(v.z for v in head_v)
    face_v = [v for v in head_v if v.z > chin_z + 0.03]
    head = {
        "cy": round((top_z + chin_z) / 2 * CM, 2),
        "ry": round((top_z - chin_z) / 2 * CM, 2),
        "rx": round((max(v.x for v in face_v) - min(v.x for v in face_v)) / 2 * CM, 2),
        "rz": round((max(-v.y for v in face_v) - min(-v.y for v in face_v)) / 2 * CM, 2),
        "cz": round((max(-v.y for v in face_v) + min(-v.y for v in face_v)) / 2 * CM, 2),
    }

    # slices of the head from just above the chin to the crown, by rays from inside the head (the head on its own, cut
    # off at the chin). Then smoothed: a median over neighbouring angles rubs off the ears and the nostrils, which a
    # shop mannequin's smooth head does not have, and a small kernel over angle and height takes the sampling noise out.
    # Rays from inside the head find no closed outline at the mouth (the lips are slits), so each slice is the convex
    # hull of the vertices in a slab instead, which also fills in the eye sockets and the lips' hollows.
    head_edges = region_edges(bm, lambda co: co.z > chin_z - 0.01 and abs(co.x) < 0.15)
    zs, z = [], chin_z + 0.008
    while z < top_z - 0.03:
        zs.append(z)
        z += 0.004
    z = top_z - 0.03
    while z < top_z - 0.0015:
        zs.append(z)
        z += 0.002
    head_rings = []
    for z in zs:
        pts = [(p.x, -p.y) for p in plane_points(head_edges, Vector((0, 0, z)), Vector((0, 0, 1)), 0.0)]
        res = hull_outline(pts) if len(pts) >= 3 else None
        if res is not None:
            head_rings.append((z, res))
    head_rings = smooth_rings(head_rings, passes=3, angular=(1, 2, 3, 2, 1), median=7)
    head["rings"] = [{"y": round(z * CM, 2), "cx": round(res[0] * CM, 2), "cz": round(res[1] * CM, 2),
                      "r": [round(r * CM, 2) for r in res[2]]} for z, res in head_rings]

    def L(z):
        return round(z * CM, 2)

    shoulder_half = max(r["r"][0] + r["cx"] for r in torso if abs(r["y"] - shoulder_z * CM) < 0.6)
    data = {
        "version": 1,
        "sex": name,
        "source": "MPFB (MakeHuman) base mesh, CC0 core assets; measured by tools/blender/make_body_template.py",
        "radial": RADIAL,
        "height": L(height),
        "landmarks": {
            "ankle": L(ankle_min_z), "calf": L(calf_z), "knee": L(knee_z), "thigh": L(thigh_z), "crotch": L(crotch_z),
            "hip": L(hip_z), "waist": L(waist_z), "underbust": L(underbust_z), "chest": L(chest_z),
            "shoulder": L(shoulder_z), "neckBase": L(neck_base_z), "neckTop": L(neck_top_z),
        },
        "torso": {"rings": torso, "shoulderHalfWidth": round(shoulder_half, 2)},
        "leg": {"rings": leg, "footTop": L(leg_bottom)},
        "arm": {
            "pivot": {"x": round(shoulder_joint.x * CM, 2), "y": L(shoulder_joint.z), "z": round(-shoulder_joint.y * CM, 2)},
            "length": round(arm_len * CM, 2), "tStart": t_start, "handT": round(arm_len * CM, 2), "rings": arm,
        },
        "head": head,
    }
    report = {
        "height_cm": data["height"], "landmarks_cm": data["landmarks"],
        "girth_cm_at_landmarks": {
            "hip": round(torso_girth.get(round(hip_z, 4), 0) * CM, 1), "waist": round(torso_girth.get(round(waist_z, 4), 0) * CM, 1),
            "chest": round(torso_girth.get(round(chest_z, 4), 0) * CM, 1), "neckBase": round(torso_girth.get(round(neck_base_z, 4), 0) * CM, 1),
            "thigh": round(leg_girth.get(round(thigh_z, 3), 0) * CM, 1), "calf": round(leg_girth[round(calf_z, 3)] * CM, 1),
        },
        "rings": {"torso": len(torso), "leg": len(leg), "arm": len(arm)}, "arm_t_start_cm": t_start, "head": head,
    }
    return data, report, (shoulder_joint,)


# ---------------------------------------------------------------------------------------------------------------
# preview: rebuild the mannequin from the measured rings and render it
# ---------------------------------------------------------------------------------------------------------------

def loft(name, rings, point):
    me = bpy.data.meshes.new(name)
    verts, faces = [], []
    for ring in rings:
        for k in range(RADIAL):
            verts.append(point(ring, k))
    for i in range(len(rings) - 1):
        for k in range(RADIAL):
            k2 = (k + 1) % RADIAL
            faces.append((i * RADIAL + k, i * RADIAL + k2, (i + 1) * RADIAL + k2, (i + 1) * RADIAL + k))
    me.from_pydata(verts, [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def render_preview(data, ctx, out_dir, name):
    (shoulder_joint,) = ctx
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)

    def ang(k):
        return 2 * math.pi * k / RADIAL

    def torso_pt(ring, k):
        return Vector(((ring["cx"] + ring["r"][k] * math.cos(ang(k))) / CM,
                       -(ring["cz"] + ring["r"][k] * math.sin(ang(k))) / CM, ring["y"] / CM))

    loft("torso", data["torso"]["rings"], torso_pt)
    for sign in (1, -1):
        def leg_pt(ring, k, s=sign):
            return Vector((s * (ring["cx"] + ring["r"][k] * math.cos(ang(k))) / CM,
                           -(ring["cz"] + ring["r"][k] * math.sin(ang(k))) / CM, ring["y"] / CM))

        def arm_pt(ring, k, s=sign):
            # the arm as the demo builds it: straight down from the pivot, swung outwards by 10 degrees
            lx = (ring["cx"] + ring["r"][k] * math.cos(ang(k))) / CM
            lz = (ring["cz"] + ring["r"][k] * math.sin(ang(k))) / CM
            ly = -ring["t"] / CM
            a = math.radians(10)
            x = lx * math.cos(a) - ly * math.sin(a)
            y = lx * math.sin(a) + ly * math.cos(a)
            return Vector((s * (shoulder_joint.x + x), -(-shoulder_joint.y + lz), shoulder_joint.z + y))

        loft("leg", data["leg"]["rings"], leg_pt)
        loft("arm", data["arm"]["rings"], arm_pt)
    loft("head", data["head"]["rings"], torso_pt)

    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x, scene.render.resolution_y = 600, 900
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "SINGLE"
    scene.display.shading.single_color = (0.85, 0.8, 0.74)
    scene.world = scene.world or bpy.data.worlds.new("w")
    scene.world.color = (0.93, 0.93, 0.93)
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 2.0
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    for view, (loc, rot) in {
        "front": ((0, -6, 0.9), (math.radians(90), 0, 0)),
        "side": ((6, 0, 0.9), (math.radians(90), 0, math.radians(90))),
    }.items():
        cam.location, cam.rotation_euler = loc, rot
        scene.render.filepath = os.path.join(out_dir, f"{name}_{view}.png")
        bpy.ops.render.render(write_still=True)


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    name, out_json = args[0], args[1]
    preview_dir = args[2] if len(args) > 2 else None
    data, report, ctx = build_template(name)
    os.makedirs(os.path.dirname(os.path.abspath(out_json)), exist_ok=True)
    with open(out_json, "w", encoding="utf-8") as fh:
        json.dump(data, fh, separators=(",", ":"))
    print("REPORT " + json.dumps(report))
    print(f"WROTE {out_json} ({os.path.getsize(out_json) / 1024:.0f} KB)")
    if preview_dir:
        os.makedirs(preview_dir, exist_ok=True)
        render_preview(data, ctx, preview_dir, name)
        print(f"PREVIEW {preview_dir}")


main()
