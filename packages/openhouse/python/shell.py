"""Walls, slabs, roof, floors, ceilings, glass, window frames and door leaves: extruded outlines from house.json."""
from .plan import DATA
from archviz.mesh import MB


def build(M):
    groups = {}
    for solid in DATA["solids"]:
        groups.setdefault((solid["group"], solid["mat"]), []).append(solid)
    for (group, mat), solids in sorted(groups.items()):
        mb = MB()
        for solid in solids:
            mb.prism([tuple(p) for p in solid["pts"]], solid["z0"], solid["z1"])
        mb.build(f"{group}_{mat}", [M[mat]])
