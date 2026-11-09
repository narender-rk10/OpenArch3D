"""Configuration read by openhouse-3d's run.py (bpy-free). Everything is in house.json."""
from .plan import DATA, ROOMS  # noqa: F401  (run.py reads ROOMS from plan)
from .shots import SHOTS, BY_NAME, TITLES  # noqa: F401

NAME = __name__.split(".")[1]
TITLE = DATA["titles"]["main"]
BLEND = NAME + ".blend"
MODULES = ["shell", "interior", "site"]


def materials():
    """openhouse-3d's default library, plus one flat paint per wall colour in the spec."""
    from archviz import materials as _m
    M = _m.build_materials()
    for key, rgb in sorted(DATA["paints"].items()):
        M[key] = _m.new_mat("Paint_" + key[len("paint_"):], (rgb[0], rgb[1], rgb[2], 1), rough=0.8, spec=0.3)
    return M


SKY = {k: tuple(v) if isinstance(v, list) else v for k, v in DATA["sky"].items()}
CAMS = {name: (tuple(c["eye"]), tuple(c["target"]), c["lens"]) for name, c in DATA["cams"].items()}
EXT = list(DATA["ext"])
EXPOSURE = {}
DOF = {}
EXPOSURE_DEFAULT = {"int": 0.9}
GRASS = []
DOORS = None          # doors are modelled standing open
PROBE_WALLS = []
