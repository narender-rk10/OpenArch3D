"""The film (bpy-free), in archviz/filmkit.py's SHOT format, from house.json."""
from .plan import DATA

TITLES = dict(DATA["titles"])
SHOTS = [
    dict(
        name=s["name"],
        sec=s["sec"],
        wp=[(tuple(eye), tuple(target)) for eye, target in s["wp"]],
        lens=tuple(s["lens"]),
        fstop=s["fstop"],
        exp=s["exp"],
        caption=s["caption"],
        ease=tuple(s["ease"]),
    )
    for s in DATA["shots"]
]
BY_NAME = {s["name"]: s for s in SHOTS}
