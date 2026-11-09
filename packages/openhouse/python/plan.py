"""A house compiled from a BuildingSpec (bpy-free).

Every value comes from house.json, written by @openarch3d/openhouse next to this file. These modules are
fixed source: nothing a user wrote is ever pasted into Python. Coordinates are plan metres:
+x east, +y north, z up.
"""
import json
import os

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "house.json"), encoding="utf-8") as _f:
    DATA = json.load(_f)

# room id -> (x0, x1, y0, y1, z_floor, z_ceiling), for archviz.lights.room_light
ROOMS = {room["id"]: tuple(room["box"]) for room in DATA["rooms"]}
