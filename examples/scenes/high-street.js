// F-188 reference scene: what a written scene should look like. A tree-lined high street of
// mixed buildings, with a small square and fountain, cafe seating, parked cars, traffic and people.
function build({ THREE, kit }) {
  const scene = new THREE.Group();
  scene.add(kit.ground(260, 200, 'grass'));

  // The street runs east to west; a side street goes north from the square.
  const street = [[-120, 0], [120, 0]];
  scene.add(kit.road(street, { width: 9, lanes: 2, footpath: 4 }));
  scene.add(kit.road([[0, -9], [0, -90]], { width: 7, lanes: 2, footpath: 3 }));

  // The square: paving, a raised planter edge and a fountain at its middle.
  scene.add(kit.extrude([[-22, 9], [22, 9], [22, 40], [-22, 40]], 0.12, 'paving'));
  const basin = new THREE.LatheGeometry([new THREE.Vector2(0, 0), new THREE.Vector2(4.2, 0), new THREE.Vector2(4.4, 0.55), new THREE.Vector2(4.0, 0.6), new THREE.Vector2(3.9, 0.2), new THREE.Vector2(0, 0.2)], 48);
  scene.add(kit.mesh(basin, 'stone', { at: [0, 0.12, 25] }));
  const water = kit.cylinder(3.9, 3.9, 0.05, 'water', { at: [0, 0.45, 25], segments: 48 });
  scene.add(water);
  const spout = new THREE.LatheGeometry([new THREE.Vector2(0, 0), new THREE.Vector2(0.6, 0), new THREE.Vector2(0.35, 0.6), new THREE.Vector2(0.25, 1.6), new THREE.Vector2(0.9, 1.75), new THREE.Vector2(0.8, 1.85), new THREE.Vector2(0, 1.85)], 32);
  scene.add(kit.mesh(spout, 'stone', { at: [0, 0.32, 25] }));
  for (const [x, z] of [[-16, 14], [16, 14], [-16, 36], [16, 36]]) scene.add(kit.extrude([[x - 3, z - 1.2], [x + 3, z - 1.2], [x + 3, z + 1.2], [x - 3, z + 1.2]], 0.5, 'stone', { y: 0.12 }));
  scene.add(kit.trees([[-16, 14], [16, 14], [-16, 36], [16, 36]], { height: 7 }));

  // Buildings along both sides, set back behind the footpath, a little different from one another.
  const facades = ['brick', 'plaster', 'stone', 'glass', 'plaster', 'brick'];
  let x = -116;
  let i = 0;
  while (x < 112) {
    const width = 14 + Math.floor(kit.random() * 10);
    for (const side of [-1, 1]) {
      // The square opens the north side between -24 and 24, and the side street the south side.
      const open = side === 1 ? x + width > -24 && x < 24 : x + width > -6 && x < 6;
      if (open) continue;
      const near = side * 10.5;
      const deep = side * (10.5 + 14 + kit.random() * 6);
      const floors = 3 + Math.floor(kit.random() * 4);
      scene.add(kit.building({ footprint: side === 1 ? [[x, near], [x + width - 1, near], [x + width - 1, deep], [x, deep]] : [[x, deep], [x + width - 1, deep], [x + width - 1, near], [x, near]], floors, facade: facades[i % facades.length], roof: kit.random() < 0.2 ? 'gable' : 'flat', balconies: floors > 3 && kit.random() < 0.5, shops: true }));
      // Shop awnings over the footpath.
      scene.add(kit.box(width - 3, 0.12, 1.8, kit.material(['#7a2e2e', '#2f4f3f', '#2c3e5a', '#8a6a2a'][i % 4]), { at: [x + width / 2 - 0.5, 3.1, side * 9.6] }));
      i++;
    }
    x += width;
  }

  // Street trees and lamps along the footpaths.
  const trees = [];
  for (let t = -110; t <= 110; t += 16) for (const side of [-1, 1]) if (Math.abs(t) > 8) trees.push([t, side * 7.2]);
  scene.add(kit.trees(trees, { height: 8 }));
  for (let t = -104; t <= 104; t += 24) for (const side of [-1, 1]) scene.add(kit.lamp([t, side * 6.6], { height: 6 }));

  // Cafe tables in the square, with chairs round each.
  const table = new THREE.Group();
  table.add(kit.cylinder(0.04, 0.04, 0.72, 'steel'));
  table.add(kit.cylinder(0.4, 0.4, 0.03, 'marble', { at: [0, 0.72, 0] }));
  for (let c = 0; c < 3; c++) {
    const a = (c / 3) * Math.PI * 2;
    const chair = kit.box(0.42, 0.45, 0.42, 'dark-wood', { at: [Math.cos(a) * 0.7, 0, Math.sin(a) * 0.7], rotY: -a });
    table.add(chair);
    table.add(kit.box(0.42, 0.45, 0.04, 'dark-wood', { at: [Math.cos(a) * 0.9, 0.45, Math.sin(a) * 0.9], rotY: -a + Math.PI / 2 }));
  }
  for (let k = 0; k < 8; k++) {
    const copy = table.clone();
    copy.position.set(-18 + (k % 4) * 3.2, 0.12, 30 + Math.floor(k / 4) * 3.4);
    scene.add(copy);
  }

  // Parked cars along the south kerb, and traffic both ways.
  for (let p = -100; p < 100; p += 11) if (Math.abs(p) > 12 && kit.random() < 0.7) scene.add(kit.car([p, -3.4], 0, { kind: kit.random() < 0.3 ? 'suv' : 'car' }));
  const moving = [];
  for (let k = 0; k < 8; k++) {
    const way = k % 2 === 0 ? 1 : -1;
    const car = kit.car([-110 + k * 28, way * -1.2], way === 1 ? 0 : Math.PI, { kind: k === 3 ? 'bus' : k % 3 === 0 ? 'van' : 'car' });
    car.userData.solid = false;
    scene.add(car);
    moving.push({ car, way, speed: 7 + kit.random() * 4 });
  }

  // People strolling both footpaths and across the square.
  const people = [];
  for (let k = 0; k < 36; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const way = kit.random() < 0.5 ? 1 : -1;
    const person = kit.person([-110 + kit.random() * 220, side * (5.6 + kit.random() * 2.4)], way === 1 ? 0 : Math.PI);
    scene.add(person);
    people.push({ person, way, speed: 1.1 + kit.random() * 0.5 });
  }

  return {
    scene,
    spawn: [-30, 6, -Math.PI / 2 - 0.25],
    update(dt, t) {
      for (const m of moving) {
        m.car.position.x += m.way * m.speed * dt;
        if (m.car.position.x > 120) m.car.position.x = -120;
        if (m.car.position.x < -120) m.car.position.x = 120;
      }
      for (const p of people) {
        p.person.position.x += p.way * p.speed * dt;
        if (Math.abs(p.person.position.x) > 112) p.way = -p.way, p.person.rotation.y += Math.PI;
      }
      water.position.y = 0.45 + Math.sin(t * 2) * 0.01;
    },
  };
}
