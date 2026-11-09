"""Furniture as openhouse-3d models, and a soft light under every ceiling."""
from .plan import DATA, ROOMS
from archviz.mesh import MB
from archviz import parts
from archviz.lights import add_light, room_light


def _cabinet(M, i, f, body, top=None, name="Cabinet"):
    mb = MB()
    x, y, z, r, w, d, h = f["x"], f["y"], f["z"], f["rot"], f["w"], f["d"], f["h"]
    mb.rcbox(x, y, z + h / 2, w, d, h, r=0.01, mi=0, rot=r)
    mats = [M[body]]
    if top:
        mb.rcbox(x, y, z + h + 0.015, w + 0.02, d + 0.02, 0.03, r=0.005, mi=1, rot=r)
        mats.append(M[top])
    mb.build(f"{name}_{i}", mats, bevel=0.004)


def build(M):
    for i, f in enumerate(DATA["furniture"]):
        kind = f["kind"]
        x, y, z, r, w, d, h = f["x"], f["y"], f["z"], f["rot"], f["w"], f["d"], f["h"]
        mb = MB()
        if kind == "sofa":
            parts.sofa(mb, x, y, w, d, rot=r, z=z, mi_seat=0, mi_back=0, mi_base=1, pillows=2, mi_pillow=2)
            mb.build(f"Sofa_{i}", [M["fabric_grey"], M["walnut"], M["fabric_sand"]], smooth=True, bevel=0.02)
        elif kind == "bed":
            parts.bed(mb, x, y, rot=r, z=z, w=w, l=d, mi_frame=0, mi_linen=1, mi_pillow=1, mi_throw=2, seed=i)
            mb.build(f"Bed_{i}", [M["fabric_taupe"], M["linen_white"], M["throw"]], smooth=True, bevel=0.01)
        elif kind in ("table", "desk"):
            parts.table(mb, x, y, z, w, d, h=h, rot=r, mi_top=0, mi_leg=1)
            mb.build(f"Table_{i}", [M["oak"], M["black_metal"]], bevel=0.004)
        elif kind == "rug":
            mb.rcbox(x, y, z + 0.0075, w, d, 0.015, r=0.004, mi=0, rot=r)
            mb.build(f"Rug_{i}", [M["rug"]])
        elif kind == "pendant":
            top = z + h
            parts.pendant(mb, x, y, top, drop=0.45, r=0.16, mi_cord=0, mi_shade=1, style="dome")
            mb.build(f"Pendant_{i}", [M["black_metal"], M["white_gloss"]], smooth=True)
            add_light(f"L_Pendant_{i}", 'POINT', (x, y, top - 0.55), 35, size=0.08)
        elif kind == "wardrobe":
            _cabinet(M, i, f, "oak_pale", name="Wardrobe")
        elif kind == "counter":
            _cabinet(M, i, f, "white_gloss", top="marble", name="Counter")
        elif kind == "vanity":
            _cabinet(M, i, f, "walnut", top="marble", name="Vanity")
        elif kind == "shelf":
            _cabinet(M, i, f, "walnut", name="Shelf")
        elif kind == "wc":
            mb.rcbox(x, y, z + 0.2, w * 0.9, d * 0.8, 0.4, r=0.08, mi=0, rot=r)
            mb.build(f"WC_{i}", [M["ceramic"]], smooth=True)
        else:
            _cabinet(M, i, f, "oak", name="Item")
    for room in DATA["rooms"]:
        room_light(f"L_Room_{room['id']}", ROOMS[room["id"]], energy=room["light"])
