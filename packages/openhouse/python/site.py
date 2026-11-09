"""Ground, a lawn around the house and a path to the front door."""
from .plan import DATA
from archviz.mesh import MB


def build(M):
    g = MB()
    g.box(-300, 300, -300, 300, -0.4, -0.03)
    g.build("Ground", [M["ground"]], coll="Site")
    x0, x1, y0, y1 = DATA["site"]["lawn"]
    lawn = MB()
    lawn.box(x0, x1, y0, y1, -0.05, -0.01)
    lawn.build("Lawn", [M["lawn"]], coll="Site")
    if DATA["site"]["paths"]:
        p = MB()
        for outline in DATA["site"]["paths"]:
            p.prism([tuple(v) for v in outline], -0.02, 0.0)
        p.build("Path", [M["pavers"]], coll="Site")
