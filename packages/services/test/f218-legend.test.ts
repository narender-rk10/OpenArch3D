import { describe, expect, it } from 'vitest';
import { servicesChoices, servicesLegend, type ServicesView } from '../src/three.js';
import { utilitiesChoices, utilitiesLegend, type UtilitiesView } from '../src/city/three.js';

const path3: [number, number, number][] = [
  [0, 0, 1],
  [2, 0, 1],
];
const home: ServicesView = {
  runs: [
    { system: 'cable', color: '#e0452b', size: '3x1.5', path3, levelId: 'l0', circuitId: 'c1' },
    { system: 'cable', color: '#2a7de1', size: '3x2.5', path3, levelId: 'l0', circuitId: 'c2' },
    { system: 'cold', color: '#2f6fd6', size: 'CPVC 20', path3, levelId: 'l0' },
    { system: 'drain', color: '#7a5a3a', size: 'uPVC 110', path3, levelId: 'l0' },
    { system: 'refrigerant', color: '#00acc1', size: 'Cu 6/12', path3, levelId: 'l0', group: 'hvac' },
  ],
  marks: [{ system: 'electrical', kind: 'board', at: [0, 0], z: 1.5, color: '#1f2933', levelId: 'l0', label: 'Distribution board' }],
  circuitNames: [
    { id: 'c1', name: 'Lights' },
    { id: 'c2', name: 'Sockets' },
  ],
};

describe('F-218: one service at a time, with a key to its colours', () => {
  it('lists each service the home has, once, in order', () => {
    expect(servicesChoices(home).map((c) => c.label)).toEqual(['Electrical', 'Plumbing', 'AC & ventilation']);
  });

  it('names each colour of the wiring by its circuit, and the board', () => {
    expect(servicesLegend(home, 'electrical')).toEqual([
      { color: '#e0452b', label: 'Circuit: Lights' },
      { color: '#2a7de1', label: 'Circuit: Sockets' },
      { color: '#1f2933', label: 'Distribution board' },
    ]);
  });

  it('numbers circuits that share a name', () => {
    const kitchen: ServicesView = { ...home, circuitNames: [{ id: 'c1', name: 'Power: Kitchen' }, { id: 'c2', name: 'Power: Kitchen' }] };
    expect(servicesLegend(kitchen, 'electrical').map((r) => r.label).slice(0, 2)).toEqual(['Circuit: Power: Kitchen 1', 'Circuit: Power: Kitchen 2']);
  });

  it('shows only the chosen service in the key', () => {
    expect(servicesLegend(home, 'plumbing').map((r) => r.label)).toEqual(['Cold water', 'Waste and drains']);
    expect(servicesLegend(home, 'hvac').map((r) => r.label)).toEqual(['AC & ventilation: refrigerant pipe']);
    expect(servicesLegend(home, 'none')).toEqual([]);
  });

  it('does the same for an area’s networks under the streets', () => {
    const area: UtilitiesView = {
      runs: [
        { network: 'water', role: 'trunk', color: '#1e88e5', dia: 300, path3 },
        { network: 'power', role: 'lt', color: '#fb8c00', dia: 0, path3 },
        { network: 'power', role: 'ht', color: '#e53935', dia: 0, path3 },
      ],
      marks: [],
    };
    expect(utilitiesChoices(area).map((c) => c.label)).toEqual(['Water supply', 'Power']);
    expect(utilitiesLegend(area, ['power'])).toEqual([
      { color: '#fb8c00', label: 'Power: low-voltage line' },
      { color: '#e53935', label: 'Power: high-voltage line' },
    ]);
  });
});
